import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";
import { drainOutboundQueue } from "../src/modules/whatsapp/outbound.service.js";
import { processFollowupsForOrg } from "../src/modules/whatsapp/followup.service.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log", "Tests must never send real messages");
assert.equal(env.EMAIL_SEND_MODE, "log", "Tests must never send real emails");

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const orgs: Array<{ orgId: string; userId: string; headers: Record<string, string>; token: string }> = [];

function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

async function makeOrg(label: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      organizationName: `Ops ${label} ${stamp}`,
      fullName: `Ops ${label}`,
      email: `ops-${label}-${stamp}@ops.test`,
      password: "TestPassword123!",
    },
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  const org = {
    orgId: body.memberships[0].organizationId as string,
    userId: body.user.id as string,
    token: body.accessToken as string,
    headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId as string },
  };
  orgs.push(org);
  return org;
}

async function mcp(token: string, body: Record<string, unknown>) {
  const res = await app.inject({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}` }, payload: body });
  return res.json();
}

try {
  await app.ready();
  const a = await makeOrg("a");
  const b = await makeOrg("b");

  // --- Orders & revenue attribution ---
  const camp = await app.inject({ method: "POST", url: "/api/v1/campaigns", headers: a.headers, payload: { name: "Order Camp", status: "active", externalRef: `ord-${stamp}` } });
  assert.equal(camp.statusCode, 201, camp.body);
  const campaignId = camp.json().campaign.id as string;
  const inv = await app.inject({ method: "POST", url: "/api/v1/inventory", headers: a.headers, payload: { name: "Widget", sku: `SKU-${stamp}`, unitPriceCents: 2500, stockQuantity: 10, trackStock: true } });
  assert.equal(inv.statusCode, 201, inv.body);
  const itemId = inv.json().item.id as string;

  const createOrder = await app.inject({ method: "POST", url: "/api/v1/orders", headers: a.headers, payload: {
    campaignId, status: "paid", currency: "USD", externalId: `ext-${stamp}`,
    items: [{ inventoryItemId: itemId, quantity: 2 }], adjustInventory: true,
  } });
  assert.equal(createOrder.statusCode, 201, createOrder.body);
  const order = createOrder.json().order;
  check(order.totalCents === 5000 && order.items.length === 1, "Paid order computes totals from inventory item");
  const invAfter = await app.inject({ method: "GET", url: `/api/v1/inventory/${itemId}`, headers: a.headers });
  check(invAfter.json().item.stockQuantity === 8, "Paid order decrements tracked inventory");
  const stats = await app.inject({ method: "GET", url: `/api/v1/campaigns/${campaignId}/stats`, headers: a.headers });
  check(stats.json().stats.roi.revenueCents === 5000, "Paid order attributes conversion revenue to campaign ROI");

  const cancel = await app.inject({ method: "PATCH", url: `/api/v1/orders/${order.id}`, headers: a.headers, payload: { status: "cancelled" } });
  assert.equal(cancel.statusCode, 200, cancel.body);
  const invRestock = await app.inject({ method: "GET", url: `/api/v1/inventory/${itemId}`, headers: a.headers });
  check(invRestock.json().item.stockQuantity === 10, "Cancelling revenue order restocks adjusted inventory");

  const dup = await app.inject({ method: "POST", url: "/api/v1/orders", headers: a.headers, payload: { status: "draft", externalId: `ext-${stamp}`, items: [{ name: "X", quantity: 1, unitPriceCents: 100 }] } });
  check(dup.statusCode === 409, "Duplicate order externalId is rejected");
  const list = await app.inject({ method: "GET", url: "/api/v1/orders", headers: a.headers });
  check(list.statusCode === 200 && list.json().orders.length >= 1, "Orders can be listed");
  const bList = await app.inject({ method: "GET", url: "/api/v1/orders", headers: b.headers });
  check(bList.statusCode === 200 && bList.json().orders.length === 0, "Orders are tenant-isolated");

  // --- Attention queue ---
  const contact = await admin.query(`INSERT INTO contacts (organization_id, name, phone, wa_id, consent_status) VALUES ($1,'Ada','+15550002222','15550002222','opted_in') RETURNING id`, [a.orgId]);
  const contactId = contact.rows[0].id as string;
  const conv = await admin.query(`INSERT INTO conversations (organization_id, contact_id, channel, status, automation_paused, last_message_at, updated_at) VALUES ($1,$2,'whatsapp','handoff',true,now(),now()) RETURNING id`, [a.orgId, contactId]);
  const convId = conv.rows[0].id as string;
  const attention = await app.inject({ method: "GET", url: "/api/v1/operations/attention?limit=20", headers: a.headers });
  assert.equal(attention.statusCode, 200, attention.body);
  const items = attention.json().attention.items as Array<{ type: string; entityId: string }>;
  check(Array.isArray(items) && attention.json().attention.summary.total >= 1, "Attention queue returns prioritized items and summary");
  check(items.some((i) => i.type === "conversation_handoff" && i.entityId === convId), "Attention queue surfaces paused handoff conversations");

  // --- Agent assist ---
  await admin.query(`INSERT INTO messages (organization_id, conversation_id, direction, sender, type, body, status) VALUES ($1,$2,'inbound','contact','text','I want pricing and stock availability','received')`, [a.orgId, convId]);
  const assist = await app.inject({ method: "GET", url: `/api/v1/conversations/${convId}/assist`, headers: a.headers });
  assert.equal(assist.statusCode, 200, assist.body);
  const body = assist.json().assist;
  check(typeof body.summary === "string" && body.summary.length > 0, "Assist returns summary");
  check(typeof body.intent === "string" && typeof body.nextBestAction === "string", "Assist returns intent and next best action");
  check(Array.isArray(body.suggestedReplies) && body.suggestedReplies.length >= 1, "Assist returns suggested replies");
  const bAssist = await app.inject({ method: "GET", url: `/api/v1/conversations/${convId}/assist`, headers: b.headers });
  check(bAssist.statusCode === 404, "Assist is tenant-isolated");

  // --- MCP tools for new features ---
  const keyRes = await app.inject({ method: "POST", url: "/api/v1/api-keys", headers: a.headers, payload: { name: "ops-mcp", scopes: ["campaigns:read","conversations:read","inventory:read","inventory:manage"] } });
  assert.equal(keyRes.statusCode, 201, keyRes.body);
  const keyToken = keyRes.json().token as string;
  const tools = await mcp(keyToken, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  const names = (tools.result.tools as Array<{ name: string }>).map((t) => t.name);
  check(names.includes("get_attention_queue") && names.includes("get_conversation_assist") && names.includes("list_orders") && names.includes("create_order"), "MCP exposes attention, assist, and order tools");

  const mcpAssist = await mcp(keyToken, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "get_conversation_assist", arguments: { conversationId: convId } } });
  const mcpAssistPayload = JSON.parse(mcpAssist.result.content[0].text);
  check(mcpAssist.result.isError === false && typeof mcpAssistPayload.assist.intent === "string", "MCP get_conversation_assist works");

  const mcpAttention = await mcp(keyToken, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "get_attention_queue", arguments: { limit: 10 } } });
  const mcpAttentionPayload = JSON.parse(mcpAttention.result.content[0].text);
  check(mcpAttention.result.isError === false && Array.isArray(mcpAttentionPayload.items), "MCP get_attention_queue works");

  const mcpOrders = await mcp(keyToken, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_orders", arguments: {} } });
  const mcpOrdersPayload = JSON.parse(mcpOrders.result.content[0].text);
  check(mcpOrders.result.isError === false && mcpOrdersPayload.total >= 1, "MCP list_orders works");

  // --- Follow-up automation ---
  const fu = await makeOrg("fu");
  const fuCfg = await app.inject({ method: "PUT", url: "/api/v1/ai/config", headers: fu.headers, payload: { followupEnabled: true, followupDelayMinutes: 5, followupMaxAttempts: 2, followupText: "Checking in — need help?" } });
  assert.equal(fuCfg.statusCode, 200, fuCfg.body);
  const fuAcct = await app.inject({ method: "POST", url: "/api/v1/whatsapp/accounts", headers: fu.headers, payload: { phoneNumberId: `fuacct-${stamp}`, displayPhone: "+1555", accessToken: "test-token" } });
  assert.equal(fuAcct.statusCode, 201, fuAcct.body);
  const fuContact = await admin.query(`INSERT INTO contacts (organization_id, name, phone, wa_id, consent_status) VALUES ($1,'Lead','+15550004444','15550004444','unknown') RETURNING id`, [fu.orgId]);
  const fuConv = await admin.query(
    `INSERT INTO conversations (organization_id, contact_id, whatsapp_account_id, channel, status, last_message_at, last_inbound_at, updated_at)
     VALUES ($1,$2,$3,'whatsapp','open', now() - interval '2 days', now() - interval '1 hour', now() - interval '2 days') RETURNING id`,
    [fu.orgId, fuContact.rows[0].id, fuAcct.json().account.id],
  );
  await admin.query(`INSERT INTO messages (organization_id, conversation_id, direction, sender, type, body, status, created_at) VALUES ($1,$2,'inbound','contact','text','hello','received', now() - interval '2 days')`, [fu.orgId, fuConv.rows[0].id]);
  const fuQueued = await processFollowupsForOrg(fu.orgId, 10);
  check(fuQueued === 1, "Follow-up automation queues an eligible stale/unanswered conversation");
  await drainOutboundQueue(10);
  const fuMsgs = await admin.query(`SELECT sender, body, status, metadata FROM messages WHERE conversation_id=$1 ORDER BY created_at`, [fuConv.rows[0].id]);
  check(fuMsgs.rows.some((m: any) => m.sender === "system" && m.status === "sent" && String(m.body).includes("Checking in")), "Queued follow-up is sent in open window (log mode) with audit/queue flow");

  const assistUrl = `/api/v1/conversations/${fuConv.rows[0].id}/assist`;
  const staffAssist = await app.inject({ method: "GET", url: assistUrl, headers: fu.headers });
  assert.equal(staffAssist.statusCode, 200, staffAssist.body);
  const snapshot = staffAssist.json().assist;
  assert.ok(snapshot.snapshotId);
  const send = () => app.inject({
    method: "POST", url: `${assistUrl}/reply`, headers: { ...fu.headers, "idempotency-key": `assist-${stamp}` },
    payload: { snapshotId: snapshot.snapshotId, suggestionIndex: 0, text: snapshot.suggestedReplies[0] + " Please let me know." },
  });
  const queued = await send();
  assert.equal(queued.statusCode, 201, queued.body);
  const messageId = queued.json().message.id;
  const replay = await send();
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().message.id, messageId);
  const stored = await admin.query("SELECT payload->>'usedMessageId' AS message_id FROM conversation_assist_snapshots WHERE id = $1", [snapshot.snapshotId]);
  check(stored.rows[0]?.message_id === messageId, "An idempotent Assist reply records its snapshot link under the app role");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  const ids = orgs.map((o) => o.orgId);
  const users = orgs.map((o) => o.userId);
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [ids, users]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [ids]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
  await app.close();
  await pool.end();
  await admin.end();
}
