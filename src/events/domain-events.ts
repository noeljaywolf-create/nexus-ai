import type pg from "pg";
import { pool, withTenantTransaction } from "../db.js";
import { notFound } from "../errors.js";
import { recordAudit } from "../modules/audit/audit.service.js";

/**
 * Durable domain events (transactional outbox, Postgres only).
 *
 * emitDomainEvent() runs INSIDE the business transaction, so an event exists
 * exactly when its business change committed. Consumers are registered in
 * process; the worker claims deliveries through the controlled SECURITY
 * DEFINER function and marks them idempotently (PK event_id+consumer), with
 * attempts, backoff and dead-lettering. Replay copies an event (never mutates
 * history) with replayed_from_id, and consumers dedupe on the new event id.
 */

export const DOMAIN_EVENT_TYPES = [
  "conversation.received", "conversation.assigned", "conversation.resolved",
  "lead.created", "lead.qualified",
  "order.created", "order.converted", "order.refunded",
  "campaign.created", "campaign.approved", "campaign.published", "campaign.performance_updated",
  "website.analytics_updated", "website.integration_failed",
  "integration.connected", "integration.disconnected",
  "automation.executed", "approval.required", "approval.completed",
  "system.health_warning",
] as const;
export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export interface EmitDomainEventInput {
  organizationId: string;
  eventType: DomainEventType;
  aggregateType: string;
  aggregateId?: string | null;
  payload?: Record<string, unknown>;
  correlationId?: string | null;
  actorUserId?: string | null;
}

/** Emit inside the caller's tenant transaction (atomic with the business change). */
export async function emitDomainEvent(client: pg.PoolClient, input: EmitDomainEventInput): Promise<string> {
  const { rows } = await client.query(
    `INSERT INTO domain_events (organization_id, event_type, aggregate_type, aggregate_id, payload, correlation_id, actor_user_id)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING id`,
    [input.organizationId, input.eventType, input.aggregateType, input.aggregateId ?? null, JSON.stringify(input.payload ?? {}), input.correlationId ?? null, input.actorUserId ?? null],
  );
  return rows[0].id as string;
}

export interface DomainEventRow {
  id: string; eventType: string; eventVersion: number; aggregateType: string; aggregateId: string | null;
  payload: Record<string, unknown>; correlationId: string | null; actorUserId: string | null;
  replayedFromId: string | null; occurredAt: string;
}

function mapEvent(r: Record<string, unknown>): DomainEventRow {
  return {
    id: r.id as string, eventType: r.event_type as string, eventVersion: Number(r.event_version ?? 1),
    aggregateType: r.aggregate_type as string, aggregateId: (r.aggregate_id as string | null) ?? null,
    payload: (r.payload as Record<string, unknown>) ?? {}, correlationId: (r.correlation_id as string | null) ?? null,
    actorUserId: (r.actor_user_id as string | null) ?? null, replayedFromId: (r.replayed_from_id as string | null) ?? null,
    occurredAt: (r.occurred_at as Date).toISOString(),
  };
}

export async function listDomainEvents(organizationId: string, userId: string | null, filter: { eventType?: string | undefined; limit?: number | undefined }) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    let where = "";
    if (filter.eventType) { params.push(filter.eventType); where = `WHERE event_type = $${params.length}`; }
    params.push(Math.min(Math.max(filter.limit ?? 50, 1), 200));
    const { rows } = await client.query(`SELECT * FROM domain_events ${where} ORDER BY occurred_at DESC LIMIT $${params.length}`, params);
    return { events: rows.map(mapEvent) };
  });
}

/** Owner/admin replay: copies the event; history is immutable. */
export async function replayDomainEvent(organizationId: string, userId: string, eventId: string): Promise<DomainEventRow> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const source = (await client.query(`SELECT * FROM domain_events WHERE id = $1`, [eventId])).rows[0];
    if (!source) throw notFound("Event not found");
    const { rows } = await client.query(
      `INSERT INTO domain_events (organization_id, event_type, event_version, aggregate_type, aggregate_id, payload, correlation_id, actor_user_id, replayed_from_id)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9) RETURNING *`,
      [organizationId, source.event_type, source.event_version, source.aggregate_type, source.aggregate_id, JSON.stringify(source.payload ?? {}), source.correlation_id, userId, eventId],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "domain_event.replayed", resourceType: "domain_event", resourceId: rows[0].id as string, metadata: { replayedFrom: eventId, eventType: source.event_type as string } }, client);
    return mapEvent(rows[0]);
  });
}

/* ------------------------------------------------------------------ */
/* Consumer framework                                                  */
/* ------------------------------------------------------------------ */

export interface ClaimedDelivery {
  eventId: string; organizationId: string; eventType: string; eventVersion: number;
  aggregateType: string; aggregateId: string | null; payload: Record<string, unknown>; attempts: number;
}
export type EventConsumerHandler = (delivery: ClaimedDelivery, client: pg.PoolClient) => Promise<void>;
const consumers = new Map<string, EventConsumerHandler>();

export function registerEventConsumer(name: string, handler: EventConsumerHandler): void {
  if (!/^[a-z0-9_.-]{1,64}$/.test(name)) throw new Error("Invalid consumer name");
  consumers.set(name, handler);
}
export function registeredConsumers(): string[] { return [...consumers.keys()]; }

/**
 * Create pending deliveries for a consumer over a bounded recent window
 * (default 7 days) through the controlled definer function, since the worker
 * has no tenant context. Idempotent: existing deliveries are untouched.
 */
export async function ensureDeliveriesForConsumer(name: string, days = 7): Promise<number> {
  const { rows } = await pool.query(`SELECT domain_event_backfill($1, $2) AS created`, [name, Math.min(Math.max(days, 0), 90)]);
  return Number(rows[0]?.created ?? 0);
}

/** Claim and run one consumer's deliveries; retries with exponential backoff, dead-letters at 5 attempts. */
export async function drainDomainEvents(consumer: string, max = 5): Promise<{ processed: number; failed: number }> {
  const handler = consumers.get(consumer);
  if (!handler) return { processed: 0, failed: 0 };
  const { rows } = await pool.query(
    `SELECT event_id, org_id, event_type, event_version, aggregate_type, aggregate_id, payload, attempts
     FROM domain_event_claim($1, $2)`, [consumer, max],
  );
  let processed = 0;
  let failed = 0;
  for (const row of rows) {
    const delivery: ClaimedDelivery = {
      eventId: row.event_id as string, organizationId: row.org_id as string, eventType: row.event_type as string,
      eventVersion: Number(row.event_version), aggregateType: row.aggregate_type as string,
      aggregateId: (row.aggregate_id as string | null) ?? null, payload: row.payload as Record<string, unknown>,
      attempts: Number(row.attempts),
    };
    try {
      await withTenantTransaction(delivery.organizationId, null, async (client) => {
        await handler(delivery, client);
        // Idempotent completion: only the processing row for this consumer moves.
        await client.query(
          `UPDATE domain_event_deliveries SET status='processed', processed_at=now(), leased_until=NULL, last_error=NULL
           WHERE event_id=$1 AND consumer=$2 AND status='processing'`,
          [delivery.eventId, consumer],
        );
      });
      processed++;
    } catch (error) {
      failed++;
      const message = (error instanceof Error ? error.message : "Consumer failed").slice(0, 500);
      const dead = delivery.attempts >= 5;
      await withTenantTransaction(delivery.organizationId, null, async (client) => {
        await client.query(
          `UPDATE domain_event_deliveries
           SET status=$3, last_error=$4, leased_until=NULL,
               next_attempt_at = now() + make_interval(secs => LEAST(3600, power(2, attempts) * 5))
           WHERE event_id=$1 AND consumer=$2 AND status='processing'`,
          [delivery.eventId, consumer, dead ? "dead" : "retry", message],
        );
      }).catch(() => undefined);
    }
  }
  return { processed, failed };
}
