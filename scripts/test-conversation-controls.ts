import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";
import { processWebhookPayload } from "../src/modules/whatsapp/whatsapp.inbound.js";
import { drainOutboundQueue } from "../src/modules/whatsapp/outbound.service.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID().slice(0, 8);
let passed = 0;
const check = (cond: unknown, label: string) => { assert.ok(cond, label); passed++; console.log(`  PASS  ${label}`); };

async function inbound(phone: string, from: string, id: string, text: string) {
  await processWebhookPayload({ entry: [{ changes: [{ value: {
    metadata: { phone_number_id: phone },
    messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }],
  } }] }] });
}

try {
  await app.ready();
  const reg = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: {
    organizationName: `Controls ${stamp}`, fullName: "Agent", email: `controls-${stamp}@test.local`, password: "TestPassword123!",
  } });
  assert.equal(reg.statusCode, 201, reg.body);
  const token = reg.json().accessToken as string;
  const orgId = reg.json().memberships[0].organizationId as string;
  const headers = { authorization: `Bearer ${token}`, "x-org-id": orgId };
  const phone = `phone-${stamp}`;
  const acct = await app.inject({ method: "POST", url: "/api/v1/whatsapp/accounts", headers,
    payload: { phoneNumberId: phone, accessToken: "secret-token" } });
  assert.equal(acct.statusCode, 201, acct.body);

  // STOP/contact-wide opt-out and no auto opt-in
  await inbound(phone, "15550001111", `in-stop-${stamp}`, "STOP");
  const conv = await admin.query("SELECT id, contact_id, automation_paused, status FROM conversations WHERE organization_id=$1", [orgId]);
  const conversationId = conv.rows[0].id as string;
  const contactId = conv.rows[0].contact_id as string;
  const contact = await admin.query("SELECT consent_status, opt_out FROM contacts WHERE id=$1", [contactId]);
  check(contact.rows[0].consent_status === "opted_out" && contact.rows[0].opt_out === true, "STOP opts contact out contact-wide");
  await inbound(phone, "15550001111", `in-after-${stamp}`, "hello again");
  const contactAfter = await admin.query("SELECT consent_status FROM contacts WHERE id=$1", [contactId]);
  check(contactAfter.rows[0].consent_status === "opted_out", "Later messages do not auto opt-in the contact");
  const replyBlocked = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/reply`, headers, payload: { text: "hi" } });
  check(replyBlocked.statusCode === 403, "Opted-out contact cannot receive agent replies");

  // Consent restore requires evidence and enables templates
  const badRestore = await app.inject({ method: "PATCH", url: `/api/v1/contacts/${contactId}/consent`, headers, payload: { status: "opted_in", reason: "user asked" } });
  check(badRestore.statusCode === 400, "Restoring consent requires evidence");
  const restored = await app.inject({ method: "PATCH", url: `/api/v1/contacts/${contactId}/consent`, headers,
    payload: { status: "opted_in", reason: "written approval", evidence: "email thread #1" } });
  check(restored.statusCode === 200 && restored.json().consent.status === "opted_in", "Consent can be restored with evidence");

  // Durable handoff and explicit AI resume
  const handoff = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/handoff`, headers, payload: { reason: "human" } });
  check(handoff.statusCode === 200 && handoff.json().conversation.automationPaused === true && handoff.json().conversation.status === "handoff", "Handoff durably pauses automation");
  await inbound(phone, "15550001111", `in-handoff-${stamp}`, "need help");
  await drainOutboundQueue();
  const aiDuringHandoff = await admin.query("SELECT count(*)::int AS n FROM messages WHERE conversation_id=$1 AND sender='ai' AND provider_message_id IS NULL AND created_at > now() - interval '1 minute'", [conversationId]);
  // AI may draft? but should not queue/sent; easier check: no queued/sent outbound ai job created after handoff inbound
  const aiQueued = await admin.query(`SELECT count(*)::int AS n FROM outbound_jobs j JOIN messages m ON m.id=j.message_id
    WHERE m.conversation_id=$1 AND m.sender='ai' AND j.status IN ('pending','retry','claimed','sending','sent','unknown') AND m.metadata->>'intent' IS NOT NULL AND m.created_at > now() - interval '1 minute'`, [conversationId]);
  check(aiQueued.rows[0].n === 0, "AI does not auto-send while automation is paused");
  const resumed = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/resume`, headers, payload: { reason: "back to bot" } });
  check(resumed.statusCode === 200 && resumed.json().conversation.automationPaused === false && resumed.json().conversation.status === "open", "Explicit resume re-enables automation");

  // Idempotent outbound requests
  const body = { text: "same message" };
  const r1 = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/reply`, headers: { ...headers, "idempotency-key": "idem-1" }, payload: body });
  const r2 = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/reply`, headers: { ...headers, "idempotency-key": "idem-1" }, payload: body });
  check(r1.statusCode === 201 && r2.statusCode === 200 && r1.json().message.id === r2.json().message.id, "Same idempotency key replays the same outbound message");
  const r3 = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/reply`, headers: { ...headers, "idempotency-key": "idem-1" }, payload: { text: "different" } });
  check(r3.statusCode === 409, "Idempotency key cannot be reused for a different request");

  // Cursor pagination for recent messages (newest first)
  const page1 = await app.inject({ method: "GET", url: `/api/v1/conversations/${conversationId}?limit=2`, headers });
  assert.equal(page1.statusCode, 200, page1.body);
  const detail1 = page1.json().conversation;
  check(Array.isArray(detail1.messages) && detail1.messages.length <= 2 && typeof detail1.nextCursor === "string" || detail1.nextCursor === null, "Conversation detail returns paged messages and cursor");
  if (detail1.nextCursor) {
    const page2 = await app.inject({ method: "GET", url: `/api/v1/conversations/${conversationId}?limit=2&cursor=${encodeURIComponent(detail1.nextCursor)}`, headers });
    assert.equal(page2.statusCode, 200, page2.body);
    const detail2 = page2.json().conversation;
    const ids1 = new Set(detail1.messages.map((m: any) => m.id));
    check(detail2.messages.every((m: any) => !ids1.has(m.id)), "Cursor page returns older messages without duplicates");
  }

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  await app.close();
  await pool.end();
  await admin.end();
}
