/**
 * Domain-event architecture regression tests (DB-backed, no providers).
 * Usage: npm run test:events
 *
 *  - transactional outbox: an event exists iff its business tx committed
 *  - real business emission (order.created) through the API
 *  - tenant isolation of the event stream
 *  - governed replay (owner-only) copies, never mutates, history
 *  - consumer delivery is idempotent (no double processing)
 *  - failing consumers retry and dead-letter after 5 attempts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool, withTenantTransaction } from "../src/db.js";
import { drainDomainEvents, ensureDeliveriesForConsumer, registerEventConsumer } from "../src/events/domain-events.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const orgIds: string[] = [];
const userIds: string[] = [];

function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

async function makeOrg(label: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Events ${label} ${stamp}`, fullName: `Events ${label}`, email: `events-${label}-${stamp}@events.test`, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  const org = { orgId: body.memberships[0].organizationId as string, userId: body.user.id as string, headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId as string } };
  orgIds.push(org.orgId);
  userIds.push(org.userId);
  return org;
}

try {
  await app.ready();
  const a = await makeOrg("a");
  const b = await makeOrg("b");

  // --- transactionality: rolled-back tx leaves no event ---
  const marker = randomUUID();
  await assert.rejects(withTenantTransaction(a.orgId, a.userId, async (client) => {
    const { emitDomainEvent } = await import("../src/events/domain-events.js");
    await emitDomainEvent(client, { organizationId: a.orgId, eventType: "system.health_warning", aggregateType: "test", payload: { marker } });
    throw new Error("rollback on purpose");
  }), /rollback on purpose/);
  const leaked = await admin.query("SELECT count(*)::int AS n FROM domain_events WHERE payload->>'marker' = $1", [marker]);
  check(leaked.rows[0].n === 0, "Event emitted in a rolled-back transaction does not exist (transactional outbox)");

  // --- real business emission: create an order through the API ---
  const inv = await app.inject({ method: "POST", url: "/api/v1/inventory", headers: a.headers, payload: { name: `Widget ${stamp}`, sku: `W-${stamp}`, priceCents: 1500, stockQuantity: 10, trackStock: true, status: "active" } });
  assert.equal(inv.statusCode, 201, inv.body);
  const order = await app.inject({ method: "POST", url: "/api/v1/orders", headers: a.headers, payload: { status: "pending", currency: "USD", items: [{ inventoryItemId: inv.json().item.id, quantity: 1, unitPriceCents: 1500 }] } });
  assert.equal(order.statusCode, 201, order.body);

  const eventsA = await app.inject({ method: "GET", url: "/api/v1/events?eventType=order.created", headers: a.headers });
  assert.equal(eventsA.statusCode, 200, eventsA.body);
  const orderEvent = eventsA.json().events.find((e: { payload: { totalCents?: number } }) => e.payload.totalCents === 1500);
  check(Boolean(orderEvent), "Creating an order emits order.created in the same transaction");
  check(orderEvent?.eventVersion === 1 && orderEvent?.aggregateType === "order", "Events carry a version and aggregate identity");

  const eventsB = await app.inject({ method: "GET", url: "/api/v1/events?eventType=order.created", headers: b.headers });
  check(eventsB.json().events.length === 0, "Another tenant cannot see this organization's events");

  // --- governed replay (owner-only) ---
  const replay = await app.inject({ method: "POST", url: `/api/v1/events/${orderEvent.id}/replay`, headers: a.headers });
  assert.equal(replay.statusCode, 200, replay.body);
  check(replay.json().event.replayedFromId === orderEvent.id && replay.json().event.eventType === "order.created", "Owner replay copies the event and links the original");
  const original = await app.inject({ method: "GET", url: "/api/v1/events?eventType=order.created", headers: a.headers });
  check(original.json().events.length === 2, "Replay appends; history is immutable (original still present)");

  // --- consumer delivery: idempotent, no double processing ---
  let handled = 0;
  // Unique consumer per run: the worker backfill is org-wide, so a fixed name
  // would inherit deliveries (and counts) from other runs/workspaces.
  const consumer = `test-consumer-${stamp.slice(0, 8)}`;
  registerEventConsumer(consumer, async () => { handled++; });
  await ensureDeliveriesForConsumer(consumer, 1);
  let firstProcessed = 0;
  for (let i = 0; i < 20; i++) {
    const r = await drainDomainEvents(consumer, 50);
    firstProcessed += r.processed;
    if (r.processed === 0) break;
  }
  const handledAfterFirst = handled;
  const second = await drainDomainEvents(consumer, 50);
  check(firstProcessed > 0, "Registered consumer receives durable deliveries");
  check(second.processed === 0 && handled === handledAfterFirst, "Draining again does not reprocess deliveries (idempotent completion)");

  // --- failure: retry bookkeeping then dead-letter at max attempts ---
  const failing = `failing-consumer-${stamp.slice(0, 8)}`;
  registerEventConsumer(failing, async () => { throw new Error("simulated consumer failure"); });
  await ensureDeliveriesForConsumer(failing, 1);
  await drainDomainEvents(failing, 1);
  const retryRow = await admin.query(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status='retry' AND attempts = 1 AND last_error LIKE '%simulated%')::int AS retried
     FROM domain_event_deliveries WHERE consumer=$1`, [failing],
  );
  check(retryRow.rows[0].retried === 1 && retryRow.rows[0].total >= 1, "Failed consumer is retried with recorded error");
  await admin.query(`UPDATE domain_event_deliveries SET attempts = 5, status = 'processing', leased_until = now() - interval '1 minute' WHERE consumer = $1`, [failing]);
  for (let i = 0; i < 5; i++) await drainDomainEvents(failing, 10);
  const deadRow = await admin.query(`SELECT count(*) FILTER (WHERE status='dead')::int AS dead, count(*)::int AS total FROM domain_event_deliveries WHERE consumer=$1`, [failing]);
  check(deadRow.rows[0].dead === deadRow.rows[0].total, "Deliveries are dead-lettered after max attempts (durable failure, not loss)");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  await admin.query("DELETE FROM domain_event_deliveries WHERE organization_id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM domain_events WHERE organization_id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [orgIds, userIds]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close();
  await pool.end();
  await admin.end();
}
