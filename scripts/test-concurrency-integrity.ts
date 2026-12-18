/**
 * Concurrency & data-integrity regression tests (real PostgreSQL).
 * Usage: npm run test:concurrency
 *
 *  - last stock unit: concurrent paid orders cannot oversell or go negative
 *  - concurrent refunds restock exactly once
 *  - concurrent duplicate webhook deliveries create one message
 *  - concurrent approval execution runs the executor once
 *  - tenant context after a rolled-back transaction never leaks to the next user
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool, withTenantTransaction } from "../src/db.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4 });
const stamp = randomUUID();
let passed = 0;
const orgIds: string[] = [];
const userIds: string[] = [];

function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

try {
  await app.ready();
  const reg = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Conc ${stamp}`, fullName: "Conc Owner", email: `conc-${stamp}@conc.test`, password: "TestPassword123!" } });
  assert.equal(reg.statusCode, 201, reg.body);
  const body = reg.json();
  const orgId = body.memberships[0].organizationId as string;
  const userId = body.user.id as string;
  orgIds.push(orgId);
  userIds.push(userId);
  const headers = { authorization: `Bearer ${body.accessToken}`, "x-org-id": orgId };

  // --- last stock unit, two concurrent paid orders ---
  const inv = await app.inject({ method: "POST", url: "/api/v1/inventory", headers, payload: { name: `Last unit ${stamp}`, sku: `LU-${stamp}`, unitPriceCents: 500, stockQuantity: 1, trackStock: true, status: "active" } });
  assert.equal(inv.statusCode, 201, inv.body);
  const itemId = inv.json().item.id as string;
  const orderPayload = { status: "paid", currency: "USD", adjustInventory: true, items: [{ inventoryItemId: itemId, quantity: 1, unitPriceCents: 500 }] };
  const [o1, o2] = await Promise.all([
    app.inject({ method: "POST", url: "/api/v1/orders", headers, payload: orderPayload }),
    app.inject({ method: "POST", url: "/api/v1/orders", headers, payload: orderPayload }),
  ]);
  const successes = [o1, o2].filter((r) => r.statusCode === 201);
  check(successes.length === 1, "Concurrent paid orders cannot both consume the last stock unit");
  const stock = await admin.query("SELECT stock_quantity FROM inventory_items WHERE id = $1", [itemId]);
  check(Number(stock.rows[0].stock_quantity) === 0, "Stock never goes negative (exactly 0 after the successful order)");
  const paidOrders = await admin.query("SELECT count(*)::int AS n FROM orders WHERE organization_id = $1 AND status = 'paid'", [orgId]);
  check(paidOrders.rows[0].n === 1, "Exactly one paid order exists (the failed attempt rolled back completely)");

  // --- concurrent refunds restock once ---
  const paidOrderId = successes[0]!.json().order.id as string;
  const refunds = await Promise.all([
    app.inject({ method: "PATCH", url: `/api/v1/orders/${paidOrderId}`, headers, payload: { status: "refunded" } }),
    app.inject({ method: "PATCH", url: `/api/v1/orders/${paidOrderId}`, headers, payload: { status: "refunded" } }),
  ]);
  check(refunds.some((r) => r.statusCode === 200), "At least one concurrent refund succeeds");
  const restocked = await admin.query("SELECT stock_quantity FROM inventory_items WHERE id = $1", [itemId]);
  check(Number(restocked.rows[0].stock_quantity) === 1, "Concurrent refunds restock exactly once (stock back to 1, not 2)");

  // --- duplicate webhook deliveries: one message row ---
  const conv = await withTenantTransaction(orgId, userId, async (client) => {
    const contact = await client.query(`INSERT INTO contacts (organization_id, wa_id, name) VALUES ($1,$2,'Dup Contact') RETURNING id`, [orgId, `1555${Date.now() % 1000000}`]);
    const c = await client.query(`INSERT INTO conversations (organization_id, contact_id, channel, status) VALUES ($1,$2,'whatsapp','open') RETURNING id`, [orgId, contact.rows[0].id]);
    return c.rows[0].id as string;
  });
  const providerMessageId = `dup-${stamp}`;
  const inserts = await Promise.all([1, 2, 3].map(() => withTenantTransaction(orgId, null, async (client) =>
    client.query(`INSERT INTO messages (organization_id, conversation_id, direction, sender, provider_message_id, type, body, status)
                  VALUES ($1,$2,'inbound','contact',$3,'text','hello','received')
                  ON CONFLICT (organization_id, provider_message_id) DO NOTHING RETURNING id`, [orgId, conv, providerMessageId]))));
  const inserted = inserts.filter((r) => r.rowCount === 1).length;
  check(inserted === 1, "Concurrent duplicate webhook deliveries create exactly one message");

  // --- concurrent approval execution claims once ---
  const approval = await withTenantTransaction(orgId, userId, async (client) =>
    (await client.query(`INSERT INTO approval_requests (organization_id, action_type, risk_level, title, status, requested_by_source)
                         VALUES ($1,'content.publish','high','Concurrency approval','approved','user') RETURNING id`, [orgId])).rows[0].id as string);
  const claims = await Promise.all([1, 2, 3].map(() => withTenantTransaction(orgId, null, async (client) =>
    client.query(`UPDATE approval_requests SET status='executing' WHERE id=$1 AND status='approved' RETURNING id`, [approval]))));
  check(claims.filter((r) => r.rowCount === 1).length === 1, "Only one executor can claim an approved request (no double execution)");

  // --- tenant context after rollback ---
  const org2 = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Conc2 ${stamp}`, fullName: "Conc2", email: `conc2-${stamp}@conc.test`, password: "TestPassword123!" } });
  const org2Id = org2.json().memberships[0].organizationId as string;
  orgIds.push(org2Id);
  userIds.push(org2.json().user.id);
  await admin.query("INSERT INTO customers (organization_id, name) VALUES ($1, 'Org2 customer')", [org2Id]);
  await assert.rejects(withTenantTransaction(orgId, userId, async (client) => {
    await client.query("SELECT count(*) FROM customers");
    throw new Error("forced rollback");
  }), /forced rollback/);
  const afterRollback = await withTenantTransaction(org2Id, null, (client) => client.query("SELECT name FROM customers"));
  check(afterRollback.rows.every((r) => r.name === "Org2 customer"), "After a rolled-back tenant transaction, the next tenant sees only its own rows");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [orgIds, userIds]);
  await admin.query("DELETE FROM customers WHERE organization_id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]).catch(async () => undefined);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close();
  await pool.end();
  await admin.end();
}
