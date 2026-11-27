import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, withTenantTransaction } from "../src/db.js";
import { replyToConversation } from "../src/modules/whatsapp/conversations.service.js";
import { processWebhookPayload } from "../src/modules/whatsapp/whatsapp.inbound.js";
import { claimOutboundJob, drainOutboundQueue, enqueueOutbound, processOutboundJob, recordDeliveryReceipt, type DeliveryReceipt } from "../src/modules/whatsapp/outbound.service.js";
import { drainWebhookQueue, hashPayload } from "../src/modules/webhooks/webhook-queue.service.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log", "Start in safe log mode");
const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const originalFetch = globalThis.fetch;
const stamp = randomUUID();
let orgId: string | undefined;
let userId: string | undefined;
let passed = 0;
const hashes: string[] = [];
const check = (condition: unknown, label: string): void => {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
};
try {
  await app.ready();
  const registered = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: {
    organizationName: `Outbound ${stamp}`, fullName: "Outbound Agent", email: `outbound-${stamp}@outbound.test`, password: "TestPassword123!",
  } });
  assert.equal(registered.statusCode, 201, registered.body);
  orgId = registered.json().memberships[0].organizationId as string;
  userId = registered.json().user.id as string;
  const organizationId = orgId;
  const headers = { authorization: `Bearer ${registered.json().accessToken}`, "x-org-id": organizationId };
  const phone = `outbound-${stamp}`;
  const accountResponse = await app.inject({ method: "POST", url: "/api/v1/whatsapp/accounts", headers,
    payload: { phoneNumberId: phone, accessToken: "outbound-test-secret" } });
  const accountId = accountResponse.json().account.id as string;
  // This fixture tests one manually queued message. Disable default AI replies
  // so the inbound setup message cannot add an unrelated second outbound job.
  const aiSetup = await app.inject({ method: "PUT", url: "/api/v1/ai/config", headers,
    payload: { enabled: false, autoReply: false, provider: "fallback" } });
  assert.equal(aiSetup.statusCode, 200, aiSetup.body);
  await processWebhookPayload({ entry: [{ changes: [{ value: {
    metadata: { phone_number_id: phone }, messages: [{ id: `in-${stamp}`, from: "15550007777",
      type: "text", text: { body: "Hello" }, timestamp: String(Math.floor(Date.now() / 1000)) }],
  } }] }] });
  const conversationId = (await admin.query("SELECT id FROM conversations WHERE organization_id = $1", [organizationId])).rows[0].id as string;
  let sends = 0;
  globalThis.fetch = async () => { sends++; throw new Error("Unexpected network call"); };
  const queue = async () => (await replyToConversation(organizationId, userId!, conversationId, "Hello from outbox")).message;
  const state = async (messageId: string) => (await admin.query(
    `SELECT j.*, m.status AS message_status FROM outbound_jobs j JOIN messages m ON m.id = j.message_id WHERE j.message_id = $1`, [messageId],
  )).rows[0];
  const receipt = async (input: DeliveryReceipt, account = accountId) =>
    withTenantTransaction(organizationId, null, (client) => recordDeliveryReceipt(client, organizationId, account, input));

  const response = await app.inject({ method: "POST", url: `/api/v1/conversations/${conversationId}/reply`, headers, payload: { text: "Queue me" } });
  const messageId = response.json().message.id as string;
  check(response.statusCode === 201 && response.json().message.status === "queued" && sends === 0,
    "Reply API commits a queued message without sending inline");
  const tenantRows = await withTenantTransaction(randomUUID(), null, (client) => client.query("SELECT id FROM outbound_jobs"));
  check(tenantRows.rowCount === 0, "Outbound jobs are isolated by tenant RLS");
  const noContext = await pool.query("SELECT id FROM outbound_jobs");
  check(noContext.rowCount === 0, "Outbound jobs are invisible without tenant context");
  let rolledBackId = "";
  await assert.rejects(withTenantTransaction(organizationId, userId!, async (client) => {
    const row = await client.query(
      `INSERT INTO messages (organization_id, conversation_id, direction, sender, body, status)
       VALUES ($1, $2, 'outbound', 'agent', 'Rollback', 'queued') RETURNING id`, [organizationId, conversationId],
    );
    rolledBackId = row.rows[0].id as string;
    await enqueueOutbound(client, { organizationId, messageId: rolledBackId, accountId,
      recipient: "15550007777", payload: { kind: "text", text: "Rollback" } });
    throw new Error("rollback fixture");
  }), /rollback fixture/);
  check((await admin.query("SELECT id FROM messages WHERE id = $1", [rolledBackId])).rowCount === 0 &&
    (await admin.query("SELECT id FROM outbound_jobs WHERE message_id = $1", [rolledBackId])).rowCount === 0 && sends === 0,
  "Transaction rollback removes both message and outbound intent without a send");
  const claims = await Promise.all([claimOutboundJob(organizationId), claimOutboundJob(organizationId)]);
  check(claims.filter(Boolean).length === 1, "Concurrent workers claim a pending outbound only once");
  await processOutboundJob(claims.find(Boolean)!);
  check((await state(messageId)).message_status === "sent" && sends === 0,
    "Log-mode worker marks acceptance without network access");

  // All live-mode calls below are intercepted; never touch the actual network.
  const testAppId = "123456";
  env.WHATSAPP_APP_ID = testAppId;
  await admin.query("UPDATE whatsapp_accounts SET verified_at = now(), verified_app_id = $1 WHERE id = $2", [testAppId, accountId]);
  env.WHATSAPP_SEND_MODE = "live";
  const accepted = () => new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }), { status: 200 });
  globalThis.fetch = async (_url, init) => {
    sends++;
    const payload = JSON.parse(String(init?.body));
    assert.ok(payload.biz_opaque_callback_data, "Opaque callback carries the durable message ID");
    // This runs while the sender awaits HTTP, proving its DB transaction is closed.
    const status = await state(payload.biz_opaque_callback_data as string);
    assert.equal(status.status, "sending");
    return accepted();
  };
  const sent = await queue();
  await drainOutboundQueue();
  check((await state(sent.id)).status === "sent" && sends === 1,
    "Worker commits the sending boundary before HTTP and records Meta acceptance after it");
  await drainOutboundQueue();
  check(sends === 1, "Draining again does not resend an accepted message");

  const rateLimited = await queue();
  globalThis.fetch = async () => { sends++; return new Response("rate limited", { status: 429 }); };
  await drainOutboundQueue();
  let current = await state(rateLimited.id);
  check(current.status === "retry" && current.attempts === 1 && current.message_status === "queued" && current.next_attempt_at > new Date(),
    "Explicit 429 rejection schedules bounded backoff without claiming delivery");
  await admin.query("UPDATE outbound_jobs SET next_attempt_at = now() WHERE message_id = $1", [rateLimited.id]);
  globalThis.fetch = async () => { sends++; return new Response("bad token", { status: 401 }); };
  await drainOutboundQueue();
  check((await state(rateLimited.id)).status === "failed", "Permanent Graph rejection stops retries");
  const exhausted = await queue();
  await admin.query("UPDATE outbound_jobs SET max_attempts = 1 WHERE message_id = $1", [exhausted.id]);
  globalThis.fetch = async () => { sends++; return new Response("rate limited", { status: 429 }); };
  await drainOutboundQueue();
  check((await state(exhausted.id)).status === "failed", "Rate-limit retry budget is bounded");

  const timeout = await queue();
  globalThis.fetch = async () => { sends++; throw new TypeError("connection reset after write"); };
  await drainOutboundQueue();
  const sendsAfterTimeout = sends;
  await drainOutboundQueue();
  check((await state(timeout.id)).status === "unknown" && (await state(timeout.id)).message_status === "unknown" && sends === sendsAfterTimeout,
    "Ambiguous network failures become unknown and are never automatically resent");
  env.WHATSAPP_SEND_MODE = "log";
  const secondAccount = await app.inject({ method: "POST", url: "/api/v1/whatsapp/accounts", headers,
    payload: { phoneNumberId: `other-${stamp}`, accessToken: "other-account-test-secret" } });
  env.WHATSAPP_SEND_MODE = "live";
  await receipt({ id: `wrong-account-${stamp}`, status: "delivered", biz_opaque_callback_data: timeout.id }, secondAccount.json().account.id as string);
  await receipt({ id: `wrong-recipient-${stamp}`, status: "delivered", recipient_id: "19999999999", biz_opaque_callback_data: timeout.id });
  check((await state(timeout.id)).status === "unknown", "Receipts cannot cross pinned accounts or recipient identities");
  const serverError = await queue();
  globalThis.fetch = async () => { sends++; return new Response("upstream error", { status: 503 }); };
  await drainOutboundQueue();
  check((await state(serverError.id)).status === "unknown", "Graph 5xx responses are conservatively treated as ambiguous");
  const unreadable = await queue();
  globalThis.fetch = async () => { sends++; return new Response("not JSON", { status: 200 }); };
  await drainOutboundQueue();
  check((await state(unreadable.id)).status === "unknown", "Unreadable acceptance responses are not retried blindly");

  const crashedBeforeSend = await queue();
  const beforeClaim = await claimOutboundJob(organizationId);
  assert.equal(beforeClaim!.message_id, crashedBeforeSend.id);
  await admin.query("UPDATE outbound_jobs SET leased_until = now() - interval '1 second' WHERE message_id = $1", [crashedBeforeSend.id]);
  const reclaimed = await claimOutboundJob(organizationId);
  check(reclaimed?.message_id === crashedBeforeSend.id && reclaimed.lease_token !== beforeClaim!.lease_token,
    "Crash before the sending boundary is safely reclaimed with a new lease");
  const sendsBeforeStale = sends;
  await processOutboundJob(beforeClaim!);
  check(sends === sendsBeforeStale, "A stale claimed worker cannot start a network send");
  globalThis.fetch = async () => { sends++; return accepted(); };
  await processOutboundJob(reclaimed!);

  const crashedDuringSend = await queue();
  await claimOutboundJob(organizationId);
  await admin.query(
    `UPDATE outbound_jobs SET status = 'sending', attempts = 1, leased_until = now() - interval '1 second' WHERE message_id = $1`, [crashedDuringSend.id],
  );
  const sendsBeforeRecovery = sends;
  await drainOutboundQueue();
  check((await state(crashedDuringSend.id)).status === "unknown" && sends === sendsBeforeRecovery,
    "Crash after the sending boundary is quarantined rather than resent");
  await receipt({ id: `recovered-${stamp}`, status: "delivered", timestamp: "100", recipient_id: "15550007777", biz_opaque_callback_data: crashedDuringSend.id });
  check((await state(crashedDuringSend.id)).status === "sent" && (await state(crashedDuringSend.id)).message_status === "delivered",
    "A correlated delivery receipt resolves an unknown send");
  const providerId = `recovered-${stamp}`;
  await receipt({ id: providerId, status: "read", timestamp: "103" });
  await receipt({ id: providerId, status: "sent", timestamp: "101" });
  await receipt({ id: providerId, status: "failed", timestamp: "102", errors: [{ code: 131000, title: "Delivery error" }] });
  await receipt({ id: providerId, status: "read", timestamp: "103" });
  check((await state(crashedDuringSend.id)).message_status === "read", "Out-of-order sent/failed receipts never regress read state");
  const receipts = await admin.query("SELECT * FROM whatsapp_delivery_receipts WHERE provider_message_id = $1", [providerId]);
  check(receipts.rows.length === 4 && receipts.rows.some((r) => r.delivery_status === "failed" && r.errors[0]?.code === 131000),
    "Receipts are deduplicated and provider failure details remain available");
  const isolatedReceipts = await withTenantTransaction(randomUUID(), null, (client) => client.query("SELECT id FROM whatsapp_delivery_receipts"));
  check(isolatedReceipts.rowCount === 0, "Delivery receipts are tenant-isolated");

  const early = await queue();
  globalThis.fetch = async (_url, init) => {
    sends++;
    const callback = JSON.parse(String(init?.body)).biz_opaque_callback_data as string;
    await receipt({ id: `early-${stamp}`, status: "read", biz_opaque_callback_data: callback });
    return new Response(JSON.stringify({ messages: [{ id: `early-${stamp}` }] }), { status: 200 });
  };
  await drainOutboundQueue();
  check((await state(early.id)).message_status === "read", "Receipt arriving before HTTP acknowledgment wins without regression");
  const acknowledgedTimeout = await queue();
  globalThis.fetch = async (_url, init) => {
    sends++;
    const callback = JSON.parse(String(init?.body)).biz_opaque_callback_data as string;
    await receipt({ id: `receipt-before-timeout-${stamp}`, status: "delivered", biz_opaque_callback_data: callback });
    throw new TypeError("response lost after receipt");
  };
  await drainOutboundQueue();
  check((await state(acknowledgedTimeout.id)).message_status === "delivered" && (await state(acknowledgedTimeout.id)).status === "sent",
    "A transport timeout cannot overwrite acceptance already confirmed by a receipt");
  const unmatched = await queue();
  globalThis.fetch = async () => {
    sends++;
    await receipt({ id: `unmatched-${stamp}`, status: "delivered" });
    return new Response(JSON.stringify({ messages: [{ id: `unmatched-${stamp}` }] }), { status: 200 });
  };
  await drainOutboundQueue();
  check((await state(unmatched.id)).message_status === "delivered", "Early receipt without callback is retained and reconciled after acceptance");

  const window = await queue();
  await admin.query("UPDATE conversations SET last_inbound_at = now() - interval '25 hours' WHERE id = $1", [conversationId]);
  const beforeWindow = sends;
  await drainOutboundQueue();
  check((await state(window.id)).last_error === "WHATSAPP_WINDOW_CLOSED" && sends === beforeWindow,
    "Worker rechecks the service window before sending delayed jobs");

  const contactId = (await admin.query("SELECT contact_id FROM conversations WHERE id = $1", [conversationId])).rows[0].contact_id as string;
  await admin.query(`INSERT INTO contact_consent_events (organization_id, contact_id, status, source, reason, evidence)
    VALUES ($1,$2,'opted_in','manual','test','evidence')`, [organizationId, contactId]);
  await admin.query("UPDATE contacts SET consent_status='opted_in', opt_out=false WHERE id=$1", [contactId]);
  const template = (await replyToConversation(organizationId, userId!, conversationId, "[template:hello_world]", {
    kind: "template", input: { name: "hello_world", languageCode: "en_US" },
  })).message;
  let dispatchedType = "";
  globalThis.fetch = async (_url, init) => {
    sends++;
    const payload = JSON.parse(String(init?.body));
    dispatchedType = payload.type as string;
    assert.equal(payload.template.name, "hello_world");
    assert.equal(payload.biz_opaque_callback_data, template.id);
    return accepted();
  };
  await drainOutboundQueue();
  check((await state(template.id)).status === "sent" && dispatchedType === "template",
    "Approved template dispatch remains allowed after the free-form window closes");
  await admin.query("UPDATE conversations SET last_inbound_at = now() WHERE id = $1", [conversationId]);
  const media = (await replyToConversation(organizationId, userId!, conversationId, "Guide", {
    kind: "media", input: { type: "document", link: "https://example.com/a.pdf", caption: "Guide", filename: "a.pdf" },
  })).message;
  globalThis.fetch = async (_url, init) => {
    sends++;
    const payload = JSON.parse(String(init?.body));
    dispatchedType = payload.type as string;
    assert.equal(payload.document.caption, "Guide");
    assert.equal(payload.document.filename, "a.pdf");
    assert.equal(payload.biz_opaque_callback_data, media.id);
    return accepted();
  };
  await drainOutboundQueue();
  check((await state(media.id)).status === "sent" && dispatchedType === "document",
    "Media dispatch preserves attachment details and opaque correlation ID");
  const disabled = await queue();
  await admin.query("UPDATE whatsapp_accounts SET status = 'disabled' WHERE id = $1", [accountId]);
  const beforeDisabled = sends;
  await drainOutboundQueue();
  check((await state(disabled.id)).status === "failed" && sends === beforeDisabled,
    "Worker rechecks that the pinned account is still active before dispatch");
  await admin.query("UPDATE whatsapp_accounts SET status = 'active' WHERE id = $1", [accountId]);
  const optedOut = await queue();
  await admin.query("UPDATE contacts SET opt_out = true, consent_status = 'opted_out' WHERE organization_id = $1", [organizationId]);
  await drainOutboundQueue();
  check((await state(optedOut.id)).status === "failed" && sends === beforeDisabled,
    "A newly opted-out recipient is not contacted by a queued job");
  await admin.query("UPDATE contacts SET opt_out = false, consent_status = 'opted_in' WHERE organization_id = $1", [organizationId]);

  // Verify the real signed webhook queue reaches the new receipt handler.
  const raw = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: phone },
    statuses: [{ id: providerId, status: "sent", timestamp: "104" }],
  } }] }] });
  hashes.push(hashPayload(raw));
  const webhook = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: raw, headers: {
    "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", env.WHATSAPP_APP_SECRET!).update(raw).digest("hex")}`,
  } });
  await drainWebhookQueue();
  check(webhook.statusCode === 200 && (await state(crashedDuringSend.id)).message_status === "read" &&
    (await admin.query("SELECT id FROM whatsapp_delivery_receipts WHERE provider_message_id = $1 AND provider_timestamp = '104'", [providerId])).rowCount === 1,
    "Signed status webhooks persist receipts through the durable inbound queue");
  console.log(`\n${passed} passed, 0 failed`);
} finally {
  globalThis.fetch = originalFetch;
  env.WHATSAPP_SEND_MODE = "log";
  await admin.query("DELETE FROM webhook_events WHERE payload_hash = ANY($1::text[])", [hashes]);
  if (orgId) {
    await admin.query("DELETE FROM audit_events WHERE organization_id = $1 OR actor_user_id = $2", [orgId, userId]);
    await admin.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
    await admin.query("DELETE FROM memberships WHERE user_id = $1", [userId]);
    await admin.query("DELETE FROM organizations WHERE id = $1", [orgId]);
    await admin.query("DELETE FROM users WHERE id = $1", [userId]);
  }
  await app.close();
  await pool.end();
  await admin.end();
}
