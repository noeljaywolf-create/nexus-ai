import assert from "node:assert/strict";

// No real connection can be created: replace Pool.connect before importing services.
process.env.DATABASE_URL = "postgresql://unused:unused@127.0.0.1:1/nexus_test_unit";
process.env.APP_DATABASE_URL = process.env.DATABASE_URL;
process.env.JWT_SECRET = "isolated-core-journey-test-secret-32-characters";
process.env.WHATSAPP_SEND_MODE = "log";
process.env.EMAIL_SEND_MODE = "log";
globalThis.fetch = async () => { throw new Error("External calls forbidden in unit tests"); };
const { pool } = await import("../src/db.js");
const queries: string[] = [];
let current: Record<string, any> = {};
let related: Record<string, any> | undefined;
const client = {
  release() {},
  async query(sql: string, values: any[] = []) {
    queries.push(sql);
    if (sql.includes("SELECT * FROM orders WHERE id")) return { rows: [current] };
    if (sql.includes("SELECT inventory_item_id")) return { rows: [{ inventory_item_id: "item", quantity: 2 }] };
    if (sql.includes("UPDATE inventory_items")) return { rows: [{ id: "item", stock_quantity: 8 }] };
    if (sql.includes("UPDATE orders SET")) return { rows: [{ ...current, status: values[1] }] };
    if (sql.includes("SELECT contact_id, campaign_id FROM conversations")) return { rows: related ? [related] : [] };
    if (sql.includes("FROM orders WHERE organization_id")) return { rows: related ? [related] : [] };
    // Domain-event outbox insert: the service expects the new event id back.
    if (sql.includes("INSERT INTO domain_events")) return { rows: [{ id: "event-1" }] };
    return { rows: [] };
  },
};
pool.connect = (async () => client) as any;
const { createOrder, updateOrder } = await import("../src/modules/orders/orders.service.js");
const { createOrderSchema } = await import("../src/modules/orders/orders.schemas.js");
const org = "00000000-0000-4000-8000-000000000001";
const contact = "00000000-0000-4000-8000-000000000002";
const conversation = "00000000-0000-4000-8000-000000000003";
const row = (status: string, adjustInventory = true) => ({ id: "order", status, metadata: { _coreJourney: { adjustInventory } }, total_cents: 200, created_at: new Date(), updated_at: new Date() });
try {
  current = row("paid");
  await assert.rejects(updateOrder(org, null, "order", { status: "pending" }), /must be cancelled or refunded/);
  current = row("paid", false); queries.length = 0;
  await updateOrder(org, null, "order", { status: "refunded" });
  assert.ok(!queries.some(q => q.includes("UPDATE inventory_items")), "Unadjusted orders never restock");
  current = row("paid"); queries.length = 0;
  await updateOrder(org, null, "order", { status: "fulfilled" });
  assert.ok(!queries.some(q => q.includes("UPDATE inventory_items") || q.includes("INSERT INTO tracking_events")), "Paid to fulfilled does not double count");
  await assert.rejects(updateOrder(org, null, "order", { adjustInventory: false }), /policy cannot change/);
  await assert.rejects(updateOrder(org, null, "order", { metadata: { _coreJourney: {} } }), /Reserved/);
  related = { contact_id: contact, campaign_id: null };
  await assert.rejects(createOrder(org, null, createOrderSchema.parse({ conversationId: conversation, contactId: org, items: [{ name: "Service", unitPriceCents: 10 }] })), /relationships do not match/);
  related = undefined;
  await assert.rejects(createOrder(org, null, createOrderSchema.parse({ items: [{ name: "Too large", quantity: 100000, unitPriceCents: 2000000000 }] })), /total exceeds/);
  await assert.rejects(createOrder(org, null, createOrderSchema.parse({ items: [{ name: "Service", unitPriceCents: 10 }] }), "x".repeat(201)), /Invalid idempotency/);
  current = row("paid"); current.metadata._coreJourney.inventoryDebits = []; queries.length = 0;
  await updateOrder(org, null, "order", { status: "refunded" });
  assert.ok(!queries.some(q => q.includes("UPDATE inventory_items")), "Originally untracked items never create stock on refund");
  console.log("PASS: 9 isolated core journey regression checks (no database or providers)");
} finally { await pool.end(); }
