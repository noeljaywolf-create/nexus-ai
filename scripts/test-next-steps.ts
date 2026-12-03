import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";
import { authenticateApiKey } from "../src/modules/api-keys/api-keys.service.js";
import { drainOutboundQueue } from "../src/modules/whatsapp/outbound.service.js";
import { claimWebhookJobs, drainWebhookQueue, enqueueWebhook, hashPayload } from "../src/modules/webhooks/webhook-queue.service.js";
import { resolveStoredMediaPath, validateMediaDownloadUrl } from "../src/modules/whatsapp/whatsapp.media.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log", "Tests must never send real messages");
assert.ok(env.WHATSAPP_APP_SECRET, "Webhook secret is required");
const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
const orgs: { orgId: string; userId: string; headers: Record<string, string> }[] = [];
const hashes: string[] = [];
let filePath: string | undefined;
let passed = 0;
function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}
async function makeOrg(label: string) {
  const response = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: {
    organizationName: `Next ${label} ${stamp}`, fullName: `Next ${label}`,
    email: `next-${label}-${stamp}@next.test`, password: "TestPassword123!",
  } });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  const org = { orgId: body.memberships[0].organizationId as string, userId: body.user.id as string,
    headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId as string } };
  orgs.push(org);
  return org;
}
try {
  await app.ready();
  const a = await makeOrg("a");
  const b = await makeOrg("b");
  async function post(url: string, payload: Record<string, unknown>, headers = a.headers) {
    return app.inject({ method: "POST", url: `/api/v1${url}`, headers, payload });
  }
  const account1 = (await post("/whatsapp/accounts", { phoneNumberId: `first-${stamp}`, accessToken: "test-token-1" })).json().account;
  const account2 = (await post("/whatsapp/accounts", { phoneNumberId: `second-${stamp}`, accessToken: "test-token-2" })).json().account;
  assert.ok(account1?.id && account2?.id);
  await app.inject({ method: "PUT", url: "/api/v1/ai/config", headers: a.headers,
     payload: { enabled: true, autoReply: false, provider: "fallback" } });

  async function inbound(phone: string, id: string, timestamp = Math.floor(Date.now() / 1000), media = false) {
    const message = { id, from: "15550123456", timestamp: String(timestamp),
      ...(media ? { type: "image", image: { id: `media-${stamp}`, mime_type: "image/png", caption: "Please show pricing" } }
        : { type: "text", text: { body: "Please show pricing" } }) };
    const body = { object: "whatsapp_business_account", entry: [{ changes: [{ value: {
      metadata: { phone_number_id: phone }, messages: [message],
    } }] }] };
    const raw = JSON.stringify(body);
    const hash = hashPayload(raw);
    hashes.push(hash);
    const response = await app.inject({ method: "POST", url: "/webhooks/whatsapp",
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", env.WHATSAPP_APP_SECRET!).update(raw).digest("hex")}` },
      payload: raw });
    assert.equal(response.statusCode, 200, response.body);
    return { response, raw, hash };
  }
  const first = await inbound(`second-${stamp}`, `in-${stamp}`, undefined, true);
  const before = await admin.query("SELECT count(*)::int AS n FROM conversations WHERE organization_id = $1", [a.orgId]);
  check(before.rows[0].n === 0, "Webhook acknowledges durable enqueue before processing");
  await inbound(`second-${stamp}`, `in-${stamp}`, undefined, true);
  const queued = await admin.query("SELECT count(*)::int AS n FROM webhook_events WHERE payload_hash = $1", [first.hash]);
  check(queued.rows[0].n === 1, "Identical webhook payload is queued once");
  await drainWebhookQueue();
  await drainOutboundQueue();
  const threads = await admin.query("SELECT * FROM conversations WHERE organization_id = $1", [a.orgId]);
  const thread = threads.rows[0];
  check(thread.whatsapp_account_id === account2.id, "Conversation routes to receiving account, not first account");
  const agent = await post(`/conversations/${thread.id}/reply`, { text: "Hello" });
  check(agent.statusCode === 201 && agent.json().message.metadata.phoneNumberId === `second-${stamp}`,
    "Agent reply uses the receiving business number");
  const detail = await app.inject({ method: "GET", url: `/api/v1/conversations/${thread.id}`, headers: a.headers });
  const inboundMessage = detail.json().conversation.messages.find((m: { sender: string }) => m.sender === "contact");
  check(inboundMessage.media.length === 1 && !inboundMessage.media[0].downloadAvailable && inboundMessage.body === "Please show pricing",
    "Inbound media exposes caption and metadata without network downloads in log mode");
  const ai = detail.json().conversation.messages.find((m: { sender: string }) => m.sender === "ai");
   check(ai?.status === "draft", "Fallback AI reply remains a draft, never auto-sent");
  const attachmentId = inboundMessage.media[0].id;
  const unavailable = await app.inject({ method: "GET", url: `/api/v1/conversations/${thread.id}/media/${attachmentId}`, headers: a.headers });
  check(unavailable.statusCode === 404, "Metadata-only media has no downloadable file");
  const escaped = (() => { try { resolveStoredMediaPath("../escape"); return false; } catch { return true; } })();
  check(escaped, "Media paths cannot escape the storage root");
  assert.throws(() => validateMediaDownloadUrl("https://fbcdn.net.evil.example/a"));
  assert.throws(() => validateMediaDownloadUrl("http://lookaside.fbsbx.com/a"));
  assert.throws(() => validateMediaDownloadUrl("https://127.0.0.1/a"));
  check(validateMediaDownloadUrl("https://lookaside.fbsbx.com/a").protocol === "https:",
    "Media download URLs restrict bearer tokens to approved Meta HTTPS hosts");

  const relativePath = `${a.orgId}/test-${stamp}.txt`;
  filePath = resolveStoredMediaPath(relativePath);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, "fixture bytes");
  await admin.query("UPDATE message_media SET storage_path = $1, mime_type = 'text/plain' WHERE id = $2", [relativePath, attachmentId]);
  const download = await app.inject({ method: "GET", url: `/api/v1/conversations/${thread.id}/media/${attachmentId}`, headers: a.headers });
  check(download.statusCode === 200 && download.body === "fixture bytes" && download.headers["content-disposition"] === "attachment",
    "Authorized media download serves bytes as an attachment");
  const forbiddenDownload = await app.inject({ method: "GET", url: `/api/v1/conversations/${thread.id}/media/${attachmentId}`, headers: b.headers });
  check(forbiddenDownload.statusCode === 404, "Other tenants cannot download media");
  const sentMedia = await post(`/conversations/${thread.id}/media`, { type: "document", link: "https://example.com/guide.pdf", caption: "Guide", filename: "guide.pdf" });
  check(sentMedia.statusCode === 201 && sentMedia.json().message.media[0].type === "document", "Outbound media and caption are recorded");
  check((await post(`/conversations/${thread.id}/media`, { type: "image", link: "http://example.com/a.png" })).statusCode === 400,
    "Outbound media requires HTTPS");

  await inbound(`first-${stamp}`, `other-${stamp}`);
  await drainWebhookQueue();
  const perNumber = await admin.query("SELECT count(*)::int AS n FROM conversations WHERE organization_id = $1", [a.orgId]);
  check(perNumber.rows[0].n === 2, "Same contact has independent threads for different business numbers");
  await admin.query("UPDATE whatsapp_accounts SET status = 'disabled' WHERE id = $1", [account2.id]);
  check((await post(`/conversations/${thread.id}/reply`, { text: "Do not reroute" })).statusCode === 400,
    "Inactive linked account fails closed instead of switching numbers");
  await admin.query("UPDATE whatsapp_accounts SET status = 'active' WHERE id = $1", [account2.id]);
  await admin.query("UPDATE conversations SET last_inbound_at = now() - interval '25 hours' WHERE id = $1", [thread.id]);
  const closed = await post(`/conversations/${thread.id}/reply`, { text: "Too late" });
  check(closed.statusCode === 400 && closed.json().code === "WHATSAPP_WINDOW_CLOSED", "Free-form text is blocked outside the service window");
  check((await post(`/conversations/${thread.id}/media`, { type: "image", link: "https://example.com/a.png" })).statusCode === 400,
    "Media is also blocked outside the service window");
  const contactId = (await admin.query("SELECT contact_id FROM conversations WHERE id = $1", [thread.id])).rows[0].contact_id as string;
  await admin.query(
    `INSERT INTO contact_consent_events (organization_id, contact_id, status, source, reason, evidence)
     VALUES ($1, $2, 'opted_in', 'manual', 'test opt-in', 'fixture evidence')`,
    [a.orgId, contactId],
  );
  await admin.query("UPDATE contacts SET consent_status = 'opted_in', opt_out = false WHERE id = $1", [contactId]);
  const template = await post(`/conversations/${thread.id}/template`, { name: "hello_world", languageCode: "en_US" });
  check(template.statusCode === 201 && template.json().message.type === "template", "Templates are allowed outside the service window for opted-in contacts");
  // A changed payload containing the same message must not reopen the window.
  await inbound(`second-${stamp}`, `in-${stamp}`);
  await drainWebhookQueue();
  check((await post(`/conversations/${thread.id}/reply`, { text: "Replay" })).statusCode === 400,
    "Replayed message in a different payload does not reopen the window");
  // A delayed delivery must retain Meta's old timestamp and must not auto-send.
  const oldTimestamp = Math.floor(Date.now() / 1000) - 26 * 3600;
  await inbound(`second-${stamp}`, `old-${stamp}`, oldTimestamp);
  await drainWebhookQueue();
  const oldAi = await admin.query("SELECT status FROM messages WHERE conversation_id = $1 AND sender = 'ai' ORDER BY created_at DESC LIMIT 1", [thread.id]);
  check(oldAi.rows[0]?.status !== "sent", "Delayed inbound does not trigger an out-of-window AI send");

  const keyResponse = await post("/api-keys", { name: "Lifecycle", scopes: ["campaigns:read"], expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal(keyResponse.statusCode, 201, keyResponse.body);
  const key = keyResponse.json();
  check(Boolean(key.apiKey.expiresAt) && Boolean(await authenticateApiKey(key.token)), "Future-dated API key authenticates and reports expiry");
  check((await post("/api-keys", { name: "Past", scopes: ["campaigns:read"], expiresAt: "2020-01-01T00:00:00Z" })).statusCode === 400,
    "API key creation rejects past expiry");
  const bKeys = await app.inject({ method: "GET", url: "/api/v1/api-keys", headers: b.headers });
  check(bKeys.json().apiKeys.length === 0, "API key listing is explicitly tenant-scoped");
  check((await post(`/api-keys/${key.apiKey.id}/rotate`, {}, b.headers)).statusCode === 404,
    "Other tenant cannot rotate a key");
  check((await app.inject({ method: "DELETE", url: `/api/v1/api-keys/${key.apiKey.id}`, headers: b.headers })).statusCode === 404,
    "Other tenant cannot revoke a key");
  const rotatedResponse = await post(`/api-keys/${key.apiKey.id}/rotate`, {});
  const rotated = rotatedResponse.json();
  check(rotatedResponse.statusCode === 201 && rotated.apiKey.expiresAt === key.apiKey.expiresAt && rotated.token !== key.token,
    "Rotation returns a fresh token and preserves expiry/scopes");
  check(await authenticateApiKey(key.token) === null && Boolean(await authenticateApiKey(rotated.token)),
    "Rotation immediately invalidates the old token");
  const concurrent = await Promise.all([post(`/api-keys/${rotated.apiKey.id}/rotate`, {}), post(`/api-keys/${rotated.apiKey.id}/rotate`, {})]);
  check(concurrent.filter((r) => r.statusCode === 201).length === 1 && concurrent.filter((r) => r.statusCode === 404).length === 1,
    "Concurrent rotations have exactly one winner");
  const active = concurrent.find((r) => r.statusCode === 201)!.json();
  await admin.query("UPDATE api_keys SET expires_at = now() - interval '1 second' WHERE id = $1", [active.apiKey.id]);
  check(await authenticateApiKey(active.token) === null, "Expired token is rejected by authentication");

  const mcpKey = (await post("/api-keys", { name: "MCP", scopes: ["campaigns:read"] })).json();
  const otherKey = (await post("/api-keys", { name: "Other", scopes: ["campaigns:read"] }, b.headers)).json();
  async function rpc(method: string, extra: Record<string, string> = {}, token = mcpKey.token, notification = false) {
    return app.inject({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${token}`, ...extra },
      payload: { jsonrpc: "2.0", ...(notification ? {} : { id: 1 }), method, params: { protocolVersion: "unsupported" } } });
  }
  const init = await rpc("initialize");
  const session = init.headers["mcp-session-id"] as string;
  check(Boolean(session) && init.json().id === 1 && init.json().result.protocolVersion === "2025-06-18", "MCP initialize creates a session and negotiates supported protocol");
  const sse = await rpc("ping", { "mcp-session-id": session, accept: "application/json, text/event-stream" });
  check(sse.statusCode === 200 && String(sse.headers["content-type"]).startsWith("text/event-stream") &&
    JSON.parse(sse.body.split("data: ")[1]!.trim()).result, "MCP returns correctly framed SSE responses");
  check((await rpc("ping", { "mcp-session-id": session }, otherKey.token)).statusCode === 404, "MCP sessions cannot be reused by another key/tenant");
  check((await rpc("ping", { "mcp-session-id": "unknown" })).statusCode === 404, "MCP rejects unknown sessions");
  check((await rpc("ping", { origin: "https://attacker.invalid" })).statusCode === 403,
    "MCP rejects untrusted browser origins");
  check((await rpc("notifications/initialized", { "mcp-session-id": session }, mcpKey.token, true)).statusCode === 202,
    "MCP notifications return an empty accepted response");
  check((await rpc("tools/list")).statusCode === 200, "MCP preserves stateless clients without a session header");
  const removed = await app.inject({ method: "DELETE", url: "/mcp", headers: { authorization: `Bearer ${mcpKey.token}`, "mcp-session-id": session } });
  check(removed.statusCode === 204 && (await rpc("ping", { "mcp-session-id": session })).statusCode === 404, "MCP DELETE invalidates the session");

  const retryHash = hashPayload(`retry-${stamp}`);
  hashes.push(retryHash);
  const job = await enqueueWebhook("unsupported-test", retryHash, {});
  await drainWebhookQueue();
  let state = (await admin.query("SELECT * FROM webhook_events WHERE id = $1", [job.id])).rows[0];
  check(state.status === "failed" && state.attempts === 1 && state.next_attempt_at > new Date(), "Queue failures schedule a retry with backoff");
  await admin.query("UPDATE webhook_events SET next_attempt_at = now(), attempts = max_attempts - 1 WHERE id = $1", [job.id]);
  await drainWebhookQueue();
  state = (await admin.query("SELECT * FROM webhook_events WHERE id = $1", [job.id])).rows[0];
  check(state.status === "dead", "Queue stops retrying at the attempt limit");
  const crashHash = hashPayload(`crash-${stamp}`);
  hashes.push(crashHash);
  const crashed = await enqueueWebhook("whatsapp", crashHash, {});
  const claims = await Promise.all([claimWebhookJobs(1), claimWebhookJobs(1)]);
  check(claims.flat().filter((j) => j.id === crashed.id).length === 1, "Concurrent queue claims never claim the same active job");
  await admin.query("UPDATE webhook_events SET leased_until = now() - interval '1 second' WHERE id = $1", [crashed.id]);
  await drainWebhookQueue();
  state = (await admin.query("SELECT * FROM webhook_events WHERE id = $1", [crashed.id])).rows[0];
  check(state.status === "processed" && state.attempts === 2 && state.lease_token === null,
    "Expired worker lease is reclaimed after a simulated crash");
  await admin.query("UPDATE webhook_events SET status = 'processing', attempts = max_attempts, leased_until = now() - interval '1 second' WHERE id = $1", [crashed.id]);
  await drainWebhookQueue();
  state = (await admin.query("SELECT status FROM webhook_events WHERE id = $1", [crashed.id])).rows[0];
  check(state.status === "dead", "Crashed jobs at the attempt limit are dead-lettered");
  console.log(`\n${passed} passed, 0 failed`);
} finally {
  if (filePath) await unlink(filePath).catch(() => undefined);
  await admin.query("DELETE FROM webhook_events WHERE payload_hash = ANY($1::text[])", [hashes]);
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
