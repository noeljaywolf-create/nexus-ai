import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";

// Deliberately do not load dotenv/application until explicit disposable targets pass.
// Both URLs must be supplied by the caller, never inherited from project .env.
function guard() {
  const urls = ["DATABASE_URL", "APP_DATABASE_URL"].map(key => {
    assert.ok(process.env[key], `${key} must be explicitly supplied`);
    const url = new URL(process.env[key]!);
    assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
    assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(url.hostname), "Only loopback disposable PostgreSQL is permitted");
    assert.equal(url.search, "", "Connection parameters must not override the guarded target");
    assert.equal(url.hash, "");
    assert.match(url.pathname, /^\/(?:(?:nexus_)?test_[a-z0-9_]+|nexus_core_test)$/i, "Database must be a named disposable test target");
    assert.equal(process.env.CORE_JOURNEY_DISPOSABLE_DB, url.pathname.slice(1), "Explicit disposable database confirmation required");
    return url;
  });
  assert.equal(urls[0].host, urls[1].host, "Both connections must target the same disposable server");
  assert.equal(urls[0].pathname, urls[1].pathname);
  assert.notEqual(urls[0].username, urls[1].username, "Use a separate restricted application role");
  assert.equal(process.env.NODE_ENV, "test");
  assert.equal(process.env.WHATSAPP_SEND_MODE, "log");
  assert.equal(process.env.EMAIL_SEND_MODE, "log");
}
guard();
process.env.WHATSAPP_APP_SECRET = "disposable-core-journey-webhook-secret";
const originalFetch = globalThis.fetch;
let base = "";
let externalCalls = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (base && url.origin === base) return originalFetch(input, init);
  externalCalls++;
  throw new Error("External provider calls are mocked/blocked by core journey E2E");
};
const { default: pg } = await import("pg");
const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/db.js");
const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
async function inbound(text: string) {
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: `journey-${stamp}` }, messages: [{ from: "15550001111", id: `${text}-${stamp}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });
  const response = await fetch(`${base}/webhooks/whatsapp`, { method: "POST", headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", process.env.WHATSAPP_APP_SECRET!).update(raw).digest("hex")}` }, body: raw });
  assert.equal(response.status, 200, await response.text());
  const { processWebhookQueueBatch } = await import("../src/modules/webhooks/webhook-queue.service.js");
  const result = await processWebhookQueueBatch(10);
  assert.equal(result.processed, 1); assert.equal(result.retried, 0); assert.equal(result.dead, 0);
}
let checks = 0;
async function request(method: string, path: string, headers: Record<string, string> = {}, payload?: unknown, expected = 200) {
  const response = await fetch(`${base}/api/v1${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
  const body = await response.json() as any;
  assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(body)}`);
  checks++;
  return body;
}
async function register(label: string) {
  const result = await request("POST", "/auth/register", {}, { organizationName: `Journey ${label} ${stamp}`, fullName: "Staff", email: `${label}-${stamp}@journey.test`, password: "TestPassword123!" }, 201);
  return { id: result.memberships[0].organizationId as string, userId: result.user.id as string, headers: { authorization: `Bearer ${result.accessToken}`, "x-org-id": result.memberships[0].organizationId } };
}
try {
  const role = await pool.query(`SELECT r.rolsuper,r.rolbypassrls,c.relrowsecurity,c.relforcerowsecurity,
    current_user=pg_get_userbyid(c.relowner) AS owns_conversations
    FROM pg_roles r CROSS JOIN pg_class c WHERE r.rolname=current_user AND c.oid='conversations'::regclass`);
  assert.equal(role.rows[0]?.rolsuper, false);
  assert.equal(role.rows[0]?.rolbypassrls, false);
  assert.equal(role.rows[0]?.owns_conversations, false);
  assert.equal(role.rows[0]?.relrowsecurity, true);
  assert.equal(role.rows[0]?.relforcerowsecurity, true);
  // Port zero keeps the real development app on 3001/3002 untouched.
  base = await app.listen({ host: "127.0.0.1", port: 0 });
  const a = await register("a");
  const b = await register("b");
  const campaign = (await request("POST", "/campaigns", a.headers, { name: "Staff journey", status: "active" }, 201)).campaign;
  const inventory = (await request("POST", "/inventory", a.headers, { name: "Retail item", unitPriceCents: 2500, stockQuantity: 10, trackStock: true }, 201)).item;
  const account = (await request("POST", "/whatsapp/accounts", a.headers, { phoneNumberId: `journey-${stamp}`, accessToken: "test-placeholder" }, 201)).account;
  const contact = (await admin.query("INSERT INTO contacts (organization_id,name,phone,wa_id,consent_status) VALUES ($1,'Customer','+15550001111','15550001111','opted_in') RETURNING id", [a.id])).rows[0];
  const conversation = (await admin.query("INSERT INTO conversations (organization_id,contact_id,campaign_id,channel,status,last_inbound_at) VALUES ($1,$2,$3,'whatsapp','open',now()) RETURNING id", [a.id, contact.id, campaign.id])).rows[0];
  await admin.query("UPDATE conversations SET whatsapp_account_id=$2 WHERE id=$1", [conversation.id, account.id]);
  const path = `/conversations/${conversation.id}`;
  const handoff = await request("POST", `${path}/handoff`, a.headers, { reason: "Staff review requested" });
  assert.equal(handoff.conversation.automationPaused, true);
  await inbound("Please help me with this order");
  const stillPaused = (await request("GET", path, a.headers)).conversation;
  assert.equal(stillPaused.automationPaused, true); assert.equal(stillPaused.status, "handoff");
  await request("PATCH", path, a.headers, { notes: "Customer requested two units", assignedUserId: a.userId });
  await request("PATCH", path, a.headers, { assignedUserId: b.userId }, 400);
  const payload = { conversationId: conversation.id, items: [{ inventoryItemId: inventory.id, quantity: 2 }] };
  const headers = { ...a.headers, "idempotency-key": `journey-${stamp}` };
  const order = (await request("POST", "/orders", headers, payload, 201)).order;
  const repeated = (await request("POST", "/orders", headers, payload, 201)).order;
  assert.equal(repeated.id, order.id);
  assert.equal(order.contactId, contact.id); assert.equal(order.campaignId, campaign.id); assert.equal(order.conversationId, conversation.id);
  await request("POST", "/orders", headers, { ...payload, notes: "different" }, 409);
  assert.equal((await request("GET", `${path}/orders`, a.headers)).orders.length, 1);
  await request("GET", `/orders/${order.id}`, b.headers, undefined, 404);
  await request("POST", "/orders", b.headers, payload, 404);
  await request("POST", "/orders", a.headers, { ...payload, contactId: b.userId }, 400);
  await request("POST", "/orders", b.headers, { items: [{ inventoryItemId: inventory.id }] }, 404);
  async function state(stock: number, revenue: number) {
    assert.equal((await request("GET", `/inventory/${inventory.id}`, a.headers)).item.stockQuantity, stock);
    assert.equal((await request("GET", `/campaigns/${campaign.id}/stats`, a.headers)).stats.roi.revenueCents, revenue);
  }
  await request("POST", "/orders", a.headers, { conversationId: conversation.id, status: "paid", items: [{ inventoryItemId: inventory.id, quantity: 100 }] }, 400);
  await state(10, 0);
  for (const status of ["paid", "paid", "fulfilled"]) {
    await request("PATCH", `/orders/${order.id}`, a.headers, { status }); await state(8, 5000);
  }
  await request("PATCH", `/orders/${order.id}`, a.headers, { status: "pending" }, 400);
  for (const status of ["refunded", "refunded", "cancelled"]) {
    await request("PATCH", `/orders/${order.id}`, a.headers, { status }); await state(10, 0);
  }
  await request("PATCH", `/orders/${order.id}`, a.headers, { status: "paid" }); await state(8, 5000);
  const unadjusted = (await request("POST", "/orders", a.headers, { ...payload, status: "paid", adjustInventory: false }, 201)).order;
  await request("PATCH", `/orders/${unadjusted.id}`, a.headers, { status: "refunded" }); await state(8, 5000);
  await request("PATCH", `/orders/${unadjusted.id}`, a.headers, { adjustInventory: true }, 400);
  const untracked = (await request("POST", "/inventory", a.headers, { name: "Untracked service", unitPriceCents: 500, stockQuantity: 0, trackStock: false }, 201)).item;
  const serviceOrder = (await request("POST", "/orders", a.headers, { status: "paid", items: [{ inventoryItemId: untracked.id }] }, 201)).order;
  await request("PATCH", `/inventory/${untracked.id}`, a.headers, { trackStock: true });
  await request("PATCH", `/orders/${serviceOrder.id}`, a.headers, { status: "refunded" });
  assert.equal((await request("GET", `/inventory/${untracked.id}`, a.headers)).item.stockQuantity, 0, "Refund must not manufacture stock when tracking was enabled later");
  for (const name of ["Service request (not a booking)", "General work request"]) {
    await request("POST", "/orders", a.headers, { conversationId: conversation.id, items: [{ name, unitPriceCents: 1000 }] }, 201);
  }
  await request("POST", `${path}/close`, a.headers, {});
  const closed = (await request("GET", path, a.headers)).conversation;
  assert.equal(closed.automationPaused, true);
  const resumed = await request("POST", `${path}/resume`, a.headers, {});
  assert.equal(resumed.conversation.automationPaused, false);
  // Signed real HTTP webhook plus the durable inbound queue, with providers blocked.
  await inbound("STOP");
  await request("POST", `${path}/reply`, a.headers, { text: "Must not send" }, 403);
  await request("POST", `${path}/resume`, a.headers, {}, 403);
  await admin.query("UPDATE memberships SET role='viewer' WHERE organization_id=$1 AND user_id=$2", [a.id, a.userId]);
  await request("POST", "/orders", a.headers, payload, 403);
  await request("PATCH", `/orders/${order.id}`, a.headers, { status: "refunded" }, 403);
  await request("POST", `${path}/handoff`, a.headers, {}, 403);
  assert.equal(Number((await admin.query("SELECT count(*) AS n FROM outbound_jobs WHERE organization_id=$1", [a.id])).rows[0].n), 0, "Staff order actions never enqueue customer messages");
  assert.equal(externalCalls, 0, "No provider/model calls attempted");
  console.log(`PASS: ${checks} HTTP/API assertions against disposable PostgreSQL; no live sends`);
} finally {
  // Keep fixtures for diagnosis; caller disposes the entire confirmed test database.
  await app.close(); await pool.end(); await admin.end(); globalThis.fetch = originalFetch;
}
