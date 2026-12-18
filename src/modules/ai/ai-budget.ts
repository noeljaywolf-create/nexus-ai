import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { env } from "../../config/env.js";

/**
 * Atomic AI budget reservations.
 *
 * Enforcement model: before a paid LLM call, reserve an estimated token
 * amount inside a short tenant transaction that takes a row lock on the
 * organization row. Concurrent reservations for the same org therefore
 * serialize, and `settled usage + active reservations` is computed against
 * the monthly budget under that lock — two simultaneous requests cannot both
 * pass against the same remaining budget (the previous check-then-act race).
 * After the call, settle inside the caller's recording transaction: actual
 * provider tokens replace the estimate, and the usage event is written in the
 * same transaction (no double charging: settlement is a one-way transition
 * from reserved/expired, repeated settle is a no-op). Abandoned reservations
 * expire after RESERVATION_TTL_MS and are lazily swept on the next reserve.
 */

export const RESERVATION_TTL_MS = 10 * 60_000;
/** Default planning estimate when a call site cannot size its prompt. */
export const DEFAULT_RESERVATION_TOKENS = 4096;

export type ReserveResult =
  | { ok: true; reservationId: string | null }
  | { ok: false; reason: "budget_exceeded" };

export async function reserveAiBudget(
  organizationId: string,
  userId: string | null,
  input: { capability: string; provider: string; model?: string | null; estimatedTokens?: number; idempotencyKey?: string },
): Promise<ReserveResult> {
  const budget = env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH;
  if (!budget || budget <= 0) return { ok: true, reservationId: null };
  const estimated = Math.max(1, Math.floor(input.estimatedTokens ?? DEFAULT_RESERVATION_TOKENS));
  return withTenantTransaction(organizationId, userId, async (client) => {
    // Serialize reservations per organization.
    await client.query(`SELECT id FROM organizations WHERE id = $1 FOR UPDATE`, [organizationId]);
    // Lazy expiry of abandoned reservations.
    await client.query(
      `UPDATE ai_budget_reservations SET status='expired' WHERE organization_id=$1 AND status='reserved' AND expires_at <= now()`,
      [organizationId],
    );
    if (input.idempotencyKey) {
      const existing = await client.query(
        `SELECT id, status FROM ai_budget_reservations WHERE organization_id=$1 AND idempotency_key=$2 LIMIT 1`,
        [organizationId, input.idempotencyKey],
      );
      if (existing.rows[0]) {
        // Idempotent retry of the same logical call: reuse its reservation
        // while still active; a settled/released one needs no new budget.
        return { ok: true as const, reservationId: existing.rows[0].status === "reserved" ? (existing.rows[0].id as string) : null };
      }
    }
    const used = await client.query(
      `SELECT
         (SELECT COALESCE(SUM(total_tokens),0)::bigint FROM ai_usage_events
           WHERE organization_id=$1 AND created_at >= date_trunc('month', now())) AS settled_tokens,
         (SELECT COALESCE(SUM(reserved_tokens),0)::bigint FROM ai_budget_reservations
           WHERE organization_id=$1 AND status='reserved' AND expires_at > now()) AS reserved_tokens`,
      [organizationId],
    );
    const committed = Number(used.rows[0]?.settled_tokens ?? 0) + Number(used.rows[0]?.reserved_tokens ?? 0);
    if (committed + estimated > budget) return { ok: false as const, reason: "budget_exceeded" as const };
    const inserted = await client.query(
      `INSERT INTO ai_budget_reservations (organization_id, user_id, capability, provider, model, reserved_tokens, idempotency_key, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now() + ($8 || ' milliseconds')::interval) RETURNING id`,
      [organizationId, userId, input.capability, input.provider, input.model ?? null, estimated, input.idempotencyKey ?? null, String(RESERVATION_TTL_MS)],
    );
    return { ok: true as const, reservationId: inserted.rows[0].id as string };
  });
}

export interface SettleInput {
  organizationId: string;
  userId?: string | null | undefined;
  capability: string;
  provider: string;
  model?: string | null | undefined;
  usage?: { promptTokens?: number | undefined; completionTokens?: number | undefined; totalTokens?: number | undefined } | undefined;
  latencyMs?: number | null;
  source: string;
  forceRecord?: boolean;
}

/**
 * Settle a reservation inside the caller's transaction and record the usage
 * event there (same shape as ai.service.recordAiUsage; written directly to
 * avoid a circular import). Returns true when this call performed the
 * transition. With no provider-reported usage the reservation is released
 * (estimate freed, nothing charged) unless `forceRecord` demands an event row.
 */
export async function settleAiReservation(
  client: pg.PoolClient,
  reservationId: string | null,
  input: SettleInput,
): Promise<boolean> {
  let transitioned = true;
  if (reservationId) {
    const actual = input.usage?.totalTokens ?? null;
    const { rows } = await client.query(
      `UPDATE ai_budget_reservations
       SET status=$2, actual_tokens=$3, settled_at=now()
       WHERE id=$1 AND organization_id=$4 AND status IN ('reserved','expired') RETURNING id`,
      [reservationId, actual != null || input.forceRecord ? "settled" : "released", actual, input.organizationId],
    );
    transitioned = Boolean(rows[0]);
    if (!transitioned) return false; // already settled/released — never double charge
  }
  if (input.usage || input.forceRecord) {
    await client.query(
      `INSERT INTO ai_usage_events (organization_id, user_id, capability, provider, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [input.organizationId, input.userId ?? null, input.capability, input.provider, input.model ?? null,
       input.usage?.promptTokens ?? null, input.usage?.completionTokens ?? null, input.usage?.totalTokens ?? null,
       input.latencyMs ?? null, input.source],
    );
  }
  return transitioned;
}

/** Release a reservation without charging (failed/aborted before any usage). */
export async function releaseAiReservation(
  client: pg.PoolClient,
  organizationId: string,
  reservationId: string | null,
): Promise<void> {
  if (!reservationId) return;
  await client.query(
    `UPDATE ai_budget_reservations SET status='released', settled_at=now()
     WHERE id=$1 AND organization_id=$2 AND status IN ('reserved','expired')`,
    [reservationId, organizationId],
  );
}

export interface AiBudgetSnapshot {
  budgetTokensPerMonth: number;
  settledTokensThisMonth: number;
  reservedTokensActive: number;
  remainingTokens: number | null;
  activeReservations: number;
}

/**
 * Tenant-visible budget state: settled usage + active reservations vs cap.
 * Pass an existing tenant client to avoid opening a nested transaction
 * (each nested tx would borrow another pool connection).
 */
export async function getAiBudgetSnapshot(organizationId: string, userId: string | null, existingClient?: pg.PoolClient): Promise<AiBudgetSnapshot> {
  const budget = env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH;
  const run = async (client: pg.PoolClient) => {
    await client.query(
      `UPDATE ai_budget_reservations SET status='expired' WHERE organization_id=$1 AND status='reserved' AND expires_at <= now()`,
      [organizationId],
    );
    const { rows } = await client.query(
      `SELECT
         (SELECT COALESCE(SUM(total_tokens),0)::bigint FROM ai_usage_events
           WHERE organization_id=$1 AND created_at >= date_trunc('month', now())) AS settled,
         (SELECT COALESCE(SUM(reserved_tokens),0)::bigint FROM ai_budget_reservations
           WHERE organization_id=$1 AND status='reserved' AND expires_at > now()) AS reserved,
         (SELECT count(*)::int FROM ai_budget_reservations
           WHERE organization_id=$1 AND status='reserved' AND expires_at > now()) AS active_count`,
      [organizationId],
    );
    const settled = Number(rows[0]?.settled ?? 0);
    const reserved = Number(rows[0]?.reserved ?? 0);
    return {
      budgetTokensPerMonth: budget,
      settledTokensThisMonth: settled,
      reservedTokensActive: reserved,
      remainingTokens: budget > 0 ? Math.max(0, budget - settled - reserved) : null,
      activeReservations: Number(rows[0]?.active_count ?? 0),
    };
  };
  if (existingClient) return run(existingClient);
  return withTenantTransaction(organizationId, userId, run);
}

/**
 * Media metering: one row per media operation, deduplicated by provider media
 * id where available so duplicate webhook deliveries cannot double count.
 * Failed operations must not call this (no false usage records).
 */
export async function recordMediaUsage(
  client: pg.PoolClient,
  input: {
    organizationId: string;
    userId?: string | null;
    kind: string;
    bytes?: number | null;
    units?: number;
    source: string;
    dedupeKey?: string | null;
  },
): Promise<boolean> {
  const { rows } = await client.query(
    `INSERT INTO media_usage_events (organization_id, user_id, kind, bytes, units, source, dedupe_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (organization_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [input.organizationId, input.userId ?? null, input.kind, input.bytes ?? null, Math.max(1, input.units ?? 1), input.source, input.dedupeKey ?? null],
  );
  return rows.length > 0;
}

/** True when this workspace reached its monthly media-event cap (0 = unlimited). */
export async function mediaMonthlyLimitReached(client: pg.PoolClient, organizationId: string): Promise<boolean> {
  const max = env.AI_MEDIA_MAX_EVENTS_PER_ORG_PER_MONTH;
  if (!max || max <= 0) return false;
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM media_usage_events WHERE organization_id=$1 AND created_at >= date_trunc('month', now())`,
    [organizationId],
  );
  return Number(rows[0]?.n ?? 0) >= max;
}

export interface MediaUsageSummary {
  eventsThisMonth: number;
  totalBytesThisMonth: number;
  byKind: Array<{ kind: string; events: number; bytes: number }>;
}

export async function getMediaUsageSummary(organizationId: string, userId: string | null, existingClient?: pg.PoolClient): Promise<MediaUsageSummary> {
  const run = async (client: pg.PoolClient) => {
    const totals = await client.query(
      `SELECT count(*)::int AS events, COALESCE(SUM(bytes),0)::bigint AS bytes
       FROM media_usage_events WHERE organization_id=$1 AND created_at >= date_trunc('month', now())`,
      [organizationId],
    );
    const byKind = await client.query(
      `SELECT kind, count(*)::int AS events, COALESCE(SUM(bytes),0)::bigint AS bytes
       FROM media_usage_events WHERE organization_id=$1 AND created_at >= date_trunc('month', now())
       GROUP BY kind ORDER BY events DESC`,
      [organizationId],
    );
    return {
      eventsThisMonth: Number(totals.rows[0]?.events ?? 0),
      totalBytesThisMonth: Number(totals.rows[0]?.bytes ?? 0),
      byKind: byKind.rows.map((r) => ({ kind: r.kind as string, events: Number(r.events), bytes: Number(r.bytes) })),
    };
  };
  if (existingClient) return run(existingClient);
  return withTenantTransaction(organizationId, userId, run);
}
