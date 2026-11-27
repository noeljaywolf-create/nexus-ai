/** Real HTTP + migrated disposable PostgreSQL. Never loads the project's .env.
 * Required: NEXUS_TEST_DATABASE_URL (fixture owner), NEXUS_TEST_APP_DATABASE_URL
 * (restricted nexus_app role), NEXUS_EXCEPTION_E2E=disposable,
 * NODE_ENV=test, WHATSAPP_SEND_MODE=log, EMAIL_SEND_MODE=log.
 * Both URLs must name the same loopback database containing "test" in its name.
 * Run: npx tsx scripts/test-exception-workspace-e2e.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import type { ExceptionQueue } from "../src/modules/operations/exceptions.model.js";
import type { AttentionQueue } from "../src/modules/operations/attention.service.js";

assert.equal(process.env.NEXUS_EXCEPTION_E2E, "disposable", "Explicit disposable database acknowledgment required");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.WHATSAPP_SEND_MODE, "log", "Require explicit no-send mode before importing app");
assert.equal(process.env.EMAIL_SEND_MODE, "log", "Require explicit no-email mode before importing app");
function testUrl(name: string): URL {
  const raw = process.env[name];
  assert.ok(raw, `${name} must be explicitly supplied (never uses DATABASE_URL from .env)`);
  const url = new URL(raw);
  assert.ok(["postgres:", "postgresql:"].includes(url.protocol));
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname), "Only loopback disposable PostgreSQL is allowed");
  assert.equal(url.search, "", "Connection query parameters cannot override guarded host/database settings");
  assert.equal(url.hash, "");
  assert.match(decodeURIComponent(url.pathname), /test/i, "Database name must contain test");
  return url;
}
const fixtureUrl = testUrl("NEXUS_TEST_DATABASE_URL");
const appUrl = testUrl("NEXUS_TEST_APP_DATABASE_URL");
assert.equal(appUrl.host, fixtureUrl.host);
assert.equal(appUrl.pathname, fixtureUrl.pathname);
process.env.DATABASE_URL = fixtureUrl.toString();
process.env.APP_DATABASE_URL = appUrl.toString();
process.env.DOTENV_CONFIG_PATH = "__exception_e2e_does_not_load_dotenv__";
process.env.JWT_SECRET = "exception-e2e-only-not-a-production-secret-123456";
process.env.SECRETS_ENCRYPTION_KEY = "ab".repeat(32);
delete process.env.DEV_API_KEY;

// Verify the application role before importing application code or creating fixtures.
const verifier = new pg.Pool({ connectionString: appUrl.toString(), max: 1 });
try {
  const role = await verifier.query(`SELECT r.rolsuper, r.rolbypassrls, c.relrowsecurity, c.relforcerowsecurity,
    current_user = pg_get_userbyid(c.relowner) AS owns_conversations
    FROM pg_roles r CROSS JOIN pg_class c WHERE r.rolname = current_user AND c.oid = 'conversations'::regclass`);
  assert.equal(role.rows[0]?.rolsuper, false, "App role must not be superuser");
  assert.equal(role.rows[0]?.rolbypassrls, false, "App role must enforce RLS");
  assert.equal(role.rows[0]?.owns_conversations, false, "Use separate restricted app role");
  assert.equal(role.rows[0]?.relrowsecurity, true);
  assert.equal(role.rows[0]?.relforcerowsecurity, true);
} finally { await verifier.end(); }

const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/db.js");
const app = buildApp();
const admin = new pg.Pool({ connectionString: fixtureUrl.toString(), max: 2 });
const originalFetch = globalThis.fetch;
let base = "", providerCalls = 0;
globalThis.fetch = (async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (base && url.startsWith(`${base}/`)) return originalFetch(input, init);
  providerCalls++;
  return new Response(JSON.stringify({ error: "External provider mocked: workspace must not call providers" }), { status: 503 });
}) as typeof fetch;
const orgs: Array<{ id: string; userId: string; headers: Record<string, string> }> = [];
const stamp = randomUUID();
async function request(path: string, headers: Record<string, string> = {}, method = "GET", body?: unknown) {
  const response = await fetch(`${base}/api/v1${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json();
  return { status: response.status, data };
}
async function tenant(label: string) {
  const result = await request("/auth/register", {}, "POST", { organizationName: `Exception ${label} ${stamp}`, fullName: `Staff ${label}`,
    email: `exception-${label}-${stamp}@example.test`, password: "ExceptionTestPassword123!" });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  const org = { id: result.data.memberships[0].organizationId as string, userId: result.data.user.id as string,
    headers: { authorization: `Bearer ${result.data.accessToken}`, "x-org-id": result.data.memberships[0].organizationId as string } };
  orgs.push(org); return org;
}
async function sql(org: string, text: string, values: unknown[] = []) {
  const client = await admin.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [org]);
    const result = await client.query(text, values);
    await client.query("COMMIT"); return result;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
async function conversation(org: string, name: string, options: { status?: string; paused?: boolean; assigned?: string } = {}) {
  const ct = await sql(org, "INSERT INTO contacts (organization_id,name,phone) VALUES ($1,$2,$3) RETURNING id", [org, name, `+${Math.floor(Math.random()*1e12)}`]);
  const c = await sql(org, `INSERT INTO conversations (organization_id,contact_id,status,automation_paused,assigned_user_id,last_message_at,updated_at)
    VALUES ($1,$2,$3,$4,$5,now(),now()) RETURNING id`, [org, ct.rows[0].id, options.status ?? "open", options.paused ?? false, options.assigned ?? null]);
  return c.rows[0].id as string;
}
async function message(org: string, c: string, direction: string, status: string, minutes: number) {
  const result = await sql(org, `INSERT INTO messages (organization_id,conversation_id,direction,sender,status,body,metadata,created_at)
    VALUES ($1,$2,$3,$4,$5,'DO_NOT_EXPOSE_BODY', '{"access_token":"DO_NOT_EXPOSE_PROVIDER"}',now()-($6::int * interval '1 minute')) RETURNING id`,
  [org, c, direction, direction === "inbound" ? "contact" : "agent", status, minutes]);
  return result.rows[0].id as string;
}
async function snapshot(org: string) {
  const result = await sql(org, `SELECT
    (SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.id),'[]') FROM messages m WHERE m.organization_id=$1) AS messages,
    (SELECT coalesce(jsonb_agg(to_jsonb(j) ORDER BY j.id),'[]') FROM outbound_jobs j WHERE j.organization_id=$1) AS jobs,
    (SELECT coalesce(jsonb_agg(to_jsonb(c) ORDER BY c.id),'[]') FROM conversations c WHERE c.organization_id=$1) AS conversations`, [org]);
  return result.rows[0];
}
try {
  base = await app.listen({ host: "127.0.0.1", port: 0 });
  const a = await tenant("a"), b = await tenant("b");
  const waiting = await conversation(a.id, "Waiting", { assigned: a.userId });
  await message(a.id, waiting, "inbound", "received", 180);
  // A queued message is not evidence of a reply.
  await message(a.id, waiting, "outbound", "queued", 170);
  const handoff = await conversation(a.id, "Handoff", { status: "handoff", paused: true });
  const uncertain = await conversation(a.id, "Uncertain", { assigned: a.userId });
  await message(a.id, uncertain, "inbound", "received", 15);
  const uncertainMessage = await message(a.id, uncertain, "outbound", "sent", 10);
  await message(a.id, uncertain, "outbound", "queued", 5);
  const failed = await conversation(a.id, "Failed", { assigned: a.userId });
  await message(a.id, failed, "inbound", "received", 15);
  await message(a.id, failed, "outbound", "failed", 10);
  await message(a.id, failed, "outbound", "draft", 5);
  const answered = await conversation(a.id, "Answered", { assigned: a.userId });
  await message(a.id, answered, "inbound", "received", 20);
  const delivered = await message(a.id, answered, "outbound", "delivered", 10);
  const foreign = await conversation(b.id, "FOREIGN_CUSTOMER");
  await message(b.id, foreign, "inbound", "received", 240);
  // Legacy schemas have non-composite FKs. Even a corrupt cross-tenant message
  // must not clear tenant A's waiting signal or leak A's conversation to B.
  await message(b.id, waiting, "outbound", "sent", 1);
  const account = await sql(a.id, `INSERT INTO whatsapp_accounts (organization_id,phone_number_id,access_token_encrypted) VALUES ($1,$2,'TEST_ONLY') RETURNING id`, [a.id, `exception-${stamp}`]);
  for (const id of [uncertainMessage, delivered]) {
    await sql(a.id, `INSERT INTO outbound_jobs (organization_id,message_id,whatsapp_account_id,recipient,payload,status,last_error)
      VALUES ($1,$2,$3,'TEST_RECIPIENT','{"token":"DO_NOT_EXPOSE_JOB"}','unknown','DO_NOT_EXPOSE_ERROR')`, [a.id, id, account.rows[0].id]);
  }
  // Preserve the pre-existing multi-entity attention API and MCP contract.
  // These are durable recorded lead scores, not invented exception confidence.
  const campaign = await sql(a.id, "INSERT INTO campaigns (organization_id,name,status) VALUES ($1,'Legacy campaign','active') RETURNING id", [a.id]);
  const campaignId = campaign.rows[0].id as string;
  const leads = await sql(a.id, `WITH fixture_contacts AS (
    INSERT INTO contacts (organization_id,name) SELECT $1, 'Legacy lead ' || n FROM generate_series(1,5) n RETURNING id
  ) INSERT INTO campaign_leads (organization_id,campaign_id,contact_id,status,score)
    SELECT $1,$2,id,'qualified',90 FROM fixture_contacts RETURNING id`, [a.id, campaignId]);
  const beforeA = await snapshot(a.id), beforeB = await snapshot(b.id);
  assert.equal((await pool.query("SELECT id FROM conversations WHERE id=$1", [foreign])).rowCount, 0, "Restricted app role cannot read tenant rows without context");
  const response = await request("/operations/exceptions?limit=100", a.headers);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const queue = response.data.exceptions as ExceptionQueue;
  assert.equal(response.data.attention, undefined, "Exception response has a distinct envelope");
  assert.ok(queue.items.every(item => item.entityType === "conversation"), "Campaign/lead work stays in the legacy attention API");
  assert.equal(queue.items[0].entityId, waiting, "Old overdue waiting customer is first despite fresh conversation updated_at");
  assert.equal(queue.items.find(item => item.entityId === waiting)?.sla.state, "overdue");
  assert.ok((queue.items.find(item => item.entityId === waiting)?.sla.ageMinutes ?? 0) >= 180);
  assert.ok(queue.items.find(item => item.entityId === waiting)?.evidence.some(fact => fact.label === "Latest inbound message" && fact.recordedAt));
  assert.equal(queue.items.find(item => item.entityId === uncertain)?.type, "delivery_unknown", "Job uncertainty must not be treated as sent");
  assert.ok(queue.items.find(item => item.entityId === uncertain)?.signals.includes("waiting_customer"));
  assert.match(queue.items.find(item => item.entityId === uncertain)!.suggestedAction, /Do not automatically resend/);
  assert.equal(queue.items.find(item => item.entityId === failed)?.type, "delivery_failed");
  assert.match(queue.items.find(item => item.entityId === handoff)!.suggestedAction, /Do not resume AI automatically/);
  assert.ok(!queue.items.some(item => item.entityId === answered), "Delivered receipt overrides stale uncertain job and counts as reply");
  assert.ok(!queue.items.some(item => item.entityId === foreign));
  assert.ok(!JSON.stringify(queue).includes("DO_NOT_EXPOSE"));
  assert.ok(!JSON.stringify(queue).includes("TEST_RECIPIENT"));
  assert.ok(!JSON.stringify(queue).includes("FOREIGN_CUSTOMER"));
  const bQueue = await request("/operations/exceptions", b.headers);
  assert.equal(bQueue.status, 200);
  assert.ok(bQueue.data.exceptions.items.every((item: { entityId: string }) => item.entityId === foreign));
  assert.equal((await request("/operations/exceptions", { ...a.headers, "x-org-id": b.id })).status, 403);
  assert.equal((await request("/operations/exceptions")).status, 401);
  assert.equal((await request("/operations/exceptions?limit=1000", a.headers)).status, 400);
  const filtered = await request("/operations/exceptions?signal=delivery_unknown&owner=mine", a.headers);
  assert.deepEqual(filtered.data.exceptions.items.map((item: { entityId: string }) => item.entityId), [uncertain]);
  const unassigned = await request("/operations/exceptions?owner=unassigned", a.headers);
  assert.deepEqual(unassigned.data.exceptions.items.map((item: { entityId: string }) => item.entityId), [handoff]);
  const limited = await request("/operations/exceptions?limit=1", a.headers);
  assert.equal(limited.data.exceptions.items.length, 1);
  assert.equal(limited.data.exceptions.summary.total, 1, "Summary is displayed count, not invented backlog total");
  assert.equal(limited.data.exceptions.coverage.possiblyTruncated, true);

  const legacyResponse = await request("/operations/attention?limit=100", a.headers);
  assert.equal(legacyResponse.status, 200);
  assert.deepEqual(Object.keys(legacyResponse.data), ["attention"]);
  const legacy = legacyResponse.data.attention as AttentionQueue;
  assert.deepEqual(Object.keys(legacy).sort(), ["generatedAt", "items", "summary"]);
  assert.equal(legacy.summary.total, legacy.items.length);
  const hot = legacy.items.find(item => item.entityId === leads.rows[0].id);
  assert.equal(hot?.type, "lead_hot");
  assert.equal(hot?.id, `lead:${leads.rows[0].id}:hot`);
  assert.equal(hot?.entityType, "lead");
  assert.equal(hot?.priority, "high");
  assert.equal(hot?.metadata.score, 90);
  assert.equal(hot?.metadata.campaignId, campaignId);
  const campaignAttention = legacy.items.find(item => item.entityId === campaignId);
  assert.equal(campaignAttention?.type, "campaign_needs_attention");
  assert.equal(campaignAttention?.id, `campaign:${campaignId}:attention`);
  assert.equal(campaignAttention?.entityType, "campaign");
  assert.equal(campaignAttention?.priority, "medium");
  assert.deepEqual(campaignAttention?.metadata, { leads: 5, converted: 0, status: "active" });
  assert.equal(legacy.items.find(item => item.entityId === handoff)?.id, `conversation:${handoff}:handoff`);
  assert.ok(!legacy.items.some(item => item.entityId === foreign));
  const otherLegacy = await request("/operations/attention", b.headers);
  assert.equal(otherLegacy.status, 200);
  assert.ok(!otherLegacy.data.attention.items.some((item: { entityId: string }) => item.entityId === campaignId || leads.rows.some(lead => lead.id === item.entityId)));
  assert.equal((await request("/operations/attention?limit=1000", a.headers)).status, 400);
  assert.equal((await request("/operations/attention", { ...a.headers, "x-org-id": b.id })).status, 403);
  const key = await request("/api-keys", a.headers, "POST", { name: "Attention compatibility test", scopes: ["conversations:read"] });
  assert.equal(key.status, 201);
  const mcpResponse = await fetch(`${base}/mcp`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.data.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_attention_queue", arguments: { limit: 100 } } }) });
  assert.equal(mcpResponse.status, 200);
  const mcp = await mcpResponse.json();
  assert.equal(mcp.result.isError, false);
  const mcpQueue = JSON.parse(mcp.result.content[0].text) as AttentionQueue;
  assert.deepEqual(Object.keys(mcpQueue).sort(), ["generatedAt", "items", "summary"], "MCP returns the original unwrapped attention queue");
  assert.deepEqual(mcpQueue.items.map(item => item.id).sort(), legacy.items.map(item => item.id).sort());
  assert.ok(mcpQueue.items.some(item => item.type === "lead_hot"));
  assert.ok(mcpQueue.items.some(item => item.type === "campaign_needs_attention"));
  console.log("PASS legacy attention HTTP and MCP regression: original envelope/types/IDs, recorded hot leads, and campaign attention preserved");
  await sql(a.id, "UPDATE memberships SET role='viewer' WHERE organization_id=$1 AND user_id=$2", [a.id, a.userId]);
  assert.equal((await request("/operations/exceptions", a.headers)).status, 200, "Read-only staff can inspect evidence");
  assert.equal((await request(`/conversations/${handoff}`, a.headers, "PATCH", { status: "open" })).status, 403, "Read-only staff cannot change conversation state");
  assert.equal((await request("/operations/exceptions", a.headers, "POST", {})).status, 404, "Queue has no action endpoint");
  assert.deepEqual(await snapshot(a.id), beforeA, "Reading/filtering/denied actions must not mutate messages, jobs, or pause state");
  assert.deepEqual(await snapshot(b.id), beforeB, "Other tenant is unchanged");
  assert.equal(providerCalls, 0, "No external provider calls");
  console.log("PASS genuine HTTP + restricted-role PostgreSQL exception workspace E2E: evidence, priority, tenant boundaries, permissions, unknown/failed policy, and no send/resume side effects");
} finally {
  globalThis.fetch = originalFetch;
  await app.close();
  for (const org of orgs.reverse()) {
    await sql(org.id, "DELETE FROM organizations WHERE id=$1", [org.id]);
    await admin.query("DELETE FROM users WHERE id=$1", [org.userId]);
  }
  await admin.end(); await pool.end();
}
