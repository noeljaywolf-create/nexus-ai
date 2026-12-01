import assert from "node:assert/strict";
import { pool } from "../src/db.js";
import { listOrders, getOrder } from "../src/modules/orders/orders.service.js";
import { getAttentionQueue } from "../src/modules/operations/attention.service.js";
import { getExceptionQueue } from "../src/modules/operations/exceptions.service.js";

const org = "00000000-0000-4000-8000-000000000001";
const user = "00000000-0000-4000-8000-000000000002";
const owned = "00000000-0000-4000-8000-000000000003";
const other = "00000000-0000-4000-8000-000000000004";
const standalone = "00000000-0000-4000-8000-000000000005";
const order = (id: string, conversationId: string | null) => ({
  id, conversation_id: conversationId, metadata: {}, status: "paid", subtotal_cents: 10, total_cents: 10,
  currency: "USD", created_at: new Date(), updated_at: new Date(),
});

async function runAs(role: string) {
  const seen: Array<{ sql: string; params: unknown[] }> = [];
  const orders = [order(owned, owned), order(other, other), order(standalone, null)];
  const fake = {
    async query(sql: string, params: unknown[] = []) {
      seen.push({ sql, params });
      if (sql.includes("FROM memberships")) return { rows: [{ role }] };
      if (sql.includes("FROM orders o")) {
        const filtered = role === "agent" ? orders.filter(o => o.conversation_id !== other) : orders;
        const requestedId = sql.includes("o.id = $1") ? params[0] : undefined;
        const requestedConversation = sql.match(/o\.conversation_id = \$(\d+)/);
        const visible = filtered.filter(o => (!requestedId || o.id === requestedId)
          && (!requestedConversation || o.conversation_id === params[Number(requestedConversation[1]) - 1]));
        return { rows: sql.includes("count(*)") ? [{ total: visible.length }] : visible };
      }
      if (sql.includes("FROM order_items")) return { rows: [] };
      if (sql.includes("FROM ai_configs")) return { rows: [] };
      if (sql.includes("FROM conversations c") || sql.includes("FROM campaign_leads l") || sql.includes("FROM campaigns c")) return { rows: [] };
      return { rows: [] };
    },
    release() {},
  };
  const original = pool.connect;
  pool.connect = async () => fake as any;
  try {
    const listed = await listOrders(org, user, { limit: 20, offset: 0 });
    assert.equal(listed.total, role === "agent" ? 2 : 3);
    assert.deepEqual(listed.orders.map(o => o.id), role === "agent" ? [owned, standalone] : [owned, other, standalone]);
    assert.equal((await getOrder(org, user, standalone)).id, standalone);
    if (role === "agent") await assert.rejects(getOrder(org, user, other), (error: any) => error.statusCode === 404);
    else assert.equal((await getOrder(org, user, other)).id, other);
    const guessed = await listOrders(org, user, { conversationId: other, limit: 20, offset: 0 });
    assert.equal(guessed.total, role === "agent" ? 0 : 1);
    await getAttentionQueue(org, user, { limit: 30 });
    await getExceptionQueue(org, user, { limit: 30 });
    const operations = seen.filter(x => !x.sql.includes("FROM orders o") && !x.sql.includes("FROM campaigns c")
      && (x.sql.includes("FROM conversations c") || x.sql.includes("FROM campaign_leads l")));
    assert.ok(operations.length >= 5);
    assert.ok(operations.every(x => x.params.includes(role === "agent" ? user : null)), JSON.stringify(operations.filter(x => !x.params.includes(role === "agent" ? user : null))));
    assert.ok(operations.every(x => /assigned_user_id/.test(x.sql)));
    assert.ok(seen.filter(x => x.sql.includes("FROM orders o")).every(x =>
      role !== "agent" || x.sql.includes("c.assigned_user_id")));
  } finally {
    pool.connect = original;
  }
}

for (const role of ["agent", "manager", "admin", "owner", "viewer"]) await runAs(role);
console.log("Assigned orders and operations checks passed");
