import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool, withTenantTransaction } from "../src/db.js";
import { env } from "../src/config/env.js";
import { hashPayload } from "../src/modules/webhooks/webhook-queue.service.js";
import { verifyWhatsAppAccount } from "../src/modules/whatsapp/whatsapp.verification.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log", "Tests must never enable live sending");
assert.equal(env.EMAIL_SEND_MODE, "log");
const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const originalFetch = globalThis.fetch;
const created: Array<{ userId: string; orgId: string }> = [];
const secret = "a".repeat(32);
let graphCalls = 0;
let failToken = false;
let queuedHash: string | undefined;
globalThis.fetch = (async (url: any, options: any) => {
  const u = new URL(String(url));
  assert.equal(u.origin, "https://graph.facebook.com");
  assert.ok(!options.method || options.method === "GET", "Verification must only make read-only calls");
  graphCalls++;
  if (u.pathname.endsWith("/debug_token")) return new Response(JSON.stringify({ data: {
    is_valid: !failToken, app_id: "123456789", expires_at: Math.floor(Date.now() / 1000) + 3600,
    scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
  } }), { status: 200 });
  if (u.pathname.endsWith("/phone_numbers")) return new Response(JSON.stringify({ data: [{ id: "987654321", display_phone_number: "+15550000000" }] }));
  assert.ok(u.pathname.endsWith("/987654321"));
  return new Response(JSON.stringify({ id: "987654321", display_phone_number: "+15550000000" }));
}) as typeof fetch;

try {
  await assert.rejects(verifyWhatsAppAccount({ phoneNumberId: "987654321", accessToken: "mock-token-never-send" },
    { force: true, appId: null, appSecret: secret }), /Meta App ID is missing/);
  assert.equal(graphCalls, 0, "Missing App ID must fail locally before contacting Meta");
  await app.ready();
  const register = async () => {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: {
      email: `wa-${randomUUID()}@setup.test`, fullName: "WA Setup Test", password: "TestPassword123!", organizationName: "WA Setup Test",
    } });
    assert.equal(res.statusCode, 201, res.body);
    const data = res.json();
    const orgId = data.memberships[0].organizationId;
    created.push({ userId: data.user.id, orgId });
    return { orgId, headers: { authorization: `Bearer ${data.accessToken}`, "x-org-id": orgId } };
  };
  const a = await register();
  const b = await register();
  const call = (method: "GET" | "POST" | "PUT", path: string, payload?: any, headers = a.headers) => app.inject({ method, url: `/api/v1${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/whatsapp/setup" })).statusCode, 401);
  const invalid = await call("PUT", "/whatsapp/setup", { appId: "123456789", appSecret: "bad-secret" });
  assert.equal(invalid.statusCode, 400);
  const saved = await call("PUT", "/whatsapp/setup", { appId: "123456789", appSecret: secret });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.ok(!saved.body.includes(secret), "App Secret never returned");
  const setup = saved.json().setup;
  assert.equal(setup.hasAppSecret, true);
  assert.ok(setup.verifyToken.length >= 32);
  const row = await admin.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1", [a.orgId]);
  assert.notEqual(row.rows[0].app_secret_encrypted, secret);
  assert.notEqual(row.rows[0].verify_token_encrypted, setup.verifyToken);
  const isolated = await withTenantTransaction(b.orgId, null, async c => c.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1", [a.orgId]));
  assert.equal(isolated.rowCount, 0, "Setup protected by tenant RLS");
  const connected = await call("POST", "/whatsapp/accounts", { phoneNumberId: "987654321", accessToken: "mock-token-never-send" });
  assert.equal(connected.statusCode, 201, connected.body);
  assert.equal(connected.json().account.verified, false, "Log save never claims Meta verification");
  assert.equal(graphCalls, 0);
  assert.equal((await call('PUT', '/whatsapp/controls', {sendMode:'live',receiveEnabled:true})).statusCode, 400, 'Live requires a verified account');
  const id = connected.json().account.id;
  assert.equal((await call("POST", `/whatsapp/accounts/${id}/verify`, {}, b.headers)).statusCode, 404);
  const verified = await call("POST", `/whatsapp/accounts/${id}/verify`, {});
  assert.equal(verified.statusCode, 200, verified.body);
  assert.equal(verified.json().account.verified, true, "Explicit verification works in log mode without WABA");
  assert.equal(graphCalls, 2);
  const enabled = await call('PUT', '/whatsapp/controls', {sendMode:'live',receiveEnabled:true});
  assert.equal(enabled.statusCode, 200, enabled.body);
  assert.equal((await call('GET', '/whatsapp/health')).json().sendMode, 'live', 'Health uses workspace mode');
  assert.equal((await call('GET', '/whatsapp/controls', undefined, b.headers)).json().controls.sendMode, 'log', 'Other workspace stays simulated');
  const isolatedControls = await withTenantTransaction(b.orgId, null, c => c.query('SELECT * FROM whatsapp_controls WHERE organization_id=$1',[a.orgId]));
  assert.equal(isolatedControls.rowCount, 0);
  assert.equal((await call('PUT', '/whatsapp/controls', {sendMode:'log',receiveEnabled:true})).statusCode, 200);
  const health = await call("GET", "/whatsapp/health");
  assert.equal(health.json().sendMode, "log");
  assert.equal(health.json().accounts.verified, 1);
  assert.ok(!health.body.includes(secret));
  const withWaba = await call("POST", "/whatsapp/accounts", { phoneNumberId: "987654321", wabaId: "112233", accessToken: "mock-token-never-send" });
  assert.equal(withWaba.statusCode, 201, withWaba.body);
  assert.equal((await call("POST", `/whatsapp/accounts/${id}/verify`, {})).json().account.verified, true, "Supplied WABA membership is verified too");
  const challenge = await app.inject({ method: "GET", url: `${setup.webhookPath}?hub.mode=subscribe&hub.verify_token=${setup.verifyToken}&hub.challenge=hello` });
  assert.equal(challenge.statusCode, 200, challenge.body);
  assert.equal(challenge.body, "hello");
  const webhookPayload = { entry: [{ id: randomUUID(), changes: [{ value: { metadata: { phone_number_id: "987654321" } } }] }] };
  const signature = `sha256=${createHmac("sha256", secret).update(JSON.stringify(webhookPayload)).digest("hex")}`;
  const wrongSignature = await app.inject({ method: "POST", url: setup.webhookPath, payload: webhookPayload, headers: { "x-hub-signature-256": "sha256=deadbeef" } });
  assert.equal(wrongSignature.statusCode, 401);
  assert.equal((await call('PUT', '/whatsapp/controls', {sendMode:'log',receiveEnabled:false})).statusCode, 200);
  const paused = await app.inject({method:'POST',url:setup.webhookPath,payload:webhookPayload,headers:{'x-hub-signature-256':signature}});
  assert.equal(paused.statusCode,503,'Paused receiving asks Meta to retry instead of silently losing events');
  assert.equal(paused.headers['retry-after'],'60');
  assert.equal((await call('PUT', '/whatsapp/controls', {sendMode:'log',receiveEnabled:true})).statusCode, 200);
  queuedHash = hashPayload(JSON.stringify(webhookPayload));
  const accepted = await app.inject({ method: "POST", url: setup.webhookPath, payload: webhookPayload, headers: { "x-hub-signature-256": signature } });
  assert.equal(accepted.statusCode, 200, accepted.body);
  const duplicate = await app.inject({ method: "POST", url: setup.webhookPath, payload: webhookPayload, headers: { "x-hub-signature-256": signature } });
  assert.equal(duplicate.json().duplicate, true, "Signed workspace webhook retries are idempotent");
  const crossTenant = await app.inject({ method: "POST", url: `/webhooks/whatsapp/${b.orgId}`, payload: webhookPayload, headers: { "x-hub-signature-256": signature } });
  assert.equal(crossTenant.statusCode, 503, "Another workspace cannot reuse this setup");
  // Check signature + tenant routing without enqueueing an event into the running worker.
  const wrongPhone = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "111111111" } } }] }] };
  const wrongPhoneSignature = `sha256=${createHmac("sha256", secret).update(JSON.stringify(wrongPhone)).digest("hex")}`;
  const denied = await app.inject({ method: "POST", url: setup.webhookPath, payload: wrongPhone, headers: { "x-hub-signature-256": wrongPhoneSignature } });
  assert.equal(denied.statusCode, 403);
  failToken = true;
  assert.equal((await call("POST", `/whatsapp/accounts/${id}/verify`, {})).statusCode, 400);
  failToken = false;
  assert.equal((await call("PUT", "/whatsapp/setup", { appId: "123456789" })).statusCode, 200);
  assert.equal((await call("GET", "/whatsapp/accounts")).json().accounts[0].verified, false, "App setup update invalidates verification");
  await admin.query("UPDATE memberships SET role='agent' WHERE organization_id=$1 AND user_id=$2", [a.orgId, created[0]!.userId]);
  assert.equal((await call("GET", "/whatsapp/setup")).statusCode, 403);
  assert.equal((await call('PUT','/whatsapp/controls',{sendMode:'live',receiveEnabled:true})).statusCode,403);
  assert.equal((await call("PUT", "/whatsapp/setup", { appId: "123456789", appSecret: secret })).statusCode, 403);
  console.log("PASS: WhatsApp setup encryption, RBAC/RLS, no-send verification, optional WABA, webhook isolation, and invalidation");
} finally {
  globalThis.fetch = originalFetch;
  if (queuedHash) await admin.query("DELETE FROM webhook_events WHERE provider='whatsapp' AND payload_hash=$1", [queuedHash]);
  for (const c of created) {
    await admin.query("DELETE FROM audit_events WHERE organization_id=$1 OR actor_user_id=$2", [c.orgId, c.userId]);
    await admin.query("DELETE FROM memberships WHERE user_id=$1", [c.userId]);
    await admin.query("DELETE FROM organizations WHERE id=$1", [c.orgId]);
    await admin.query("DELETE FROM users WHERE id=$1", [c.userId]);
  }
  await app.close();
  await pool.end();
  await admin.end();
}
