/**
 * Real HTTP + real PostgreSQL. Requires an already migrated disposable database.
 * No dotenv/application imports may occur before the explicit guard below.
 * ONBOARDING_TEST_DB_CONFIRM=disposable-onboarding-db
 * ONBOARDING_TEST_DATABASE_URL=<local disposable owner URL>
 * ONBOARDING_TEST_APP_DATABASE_URL=<same DB, restricted application role URL>
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const ownerUrl = process.env.ONBOARDING_TEST_DATABASE_URL;
const appUrl = process.env.ONBOARDING_TEST_APP_DATABASE_URL;
function guardedUrl(value: string | undefined): URL {
  if (!value || process.env.ONBOARDING_TEST_DB_CONFIRM !== "disposable-onboarding-db") throw new Error("BLOCKED: explicit disposable onboarding test URLs and confirmation are required. No application imports or DB connections performed.");
  const url = new URL(value);
  assert.equal(url.search, "", "Connection parameters must not override the guarded target");
  assert.equal(url.hash, "");
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || decodeURIComponent(url.pathname.slice(1)) !== "nexus_onboarding_test") throw new Error("BLOCKED: onboarding tests require loopback PostgreSQL and the exact nexus_onboarding_test disposable database.");
  return url;
}
const ownerTarget = guardedUrl(ownerUrl);
const appTarget = guardedUrl(appUrl);
assert.equal(ownerTarget.host, appTarget.host, "Owner/app must target the same disposable server");
assert.equal(ownerTarget.pathname, appTarget.pathname, "Owner/app must target the same disposable database");
assert.notEqual(ownerTarget.username, appTarget.username, "Application must use a distinct restricted role");

// Prevent dotenv from reading the repository's real development configuration.
process.env.DOTENV_CONFIG_PATH = "__onboarding_test_no_dotenv_file__";
process.env.DOTENV_CONFIG_QUIET = "true";
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: ownerUrl, APP_DATABASE_URL: appUrl,
  JWT_SECRET: "onboarding-isolated-test-secret-minimum-32-characters",
  SECRETS_ENCRYPTION_KEY: "11".repeat(32), WHATSAPP_SEND_MODE: "log", EMAIL_SEND_MODE: "log",
  WHATSAPP_APP_ID: "100001", WHATSAPP_APP_SECRET: "", WHATSAPP_VERIFY_TOKEN: "",
  TRUST_PROXY: "false", DEV_API_KEY: "",
});
for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"]) delete process.env[key];
console.log("Onboarding E2E: disposable loopback PostgreSQL; restricted application role; WhatsApp=log; email=log; provider HTTP blocked; real HTTP requests.");

const { default: pg } = await import("pg");
const owner = new pg.Pool({ connectionString: ownerUrl!, max: 1 });
const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/db.js");
const { hashPassword } = await import("../src/utils/password.js");
const app = buildApp();
const originalFetch = globalThis.fetch;
let origin = "";
let externalCalls = 0;
globalThis.fetch = async (input, init) => {
  const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (!origin || target.origin !== origin) { externalCalls++; throw new Error("External provider HTTP is blocked in onboarding E2E"); }
  return originalFetch(input, init);
};
type Session = { accessToken: string; user: { id: string }; memberships: { organizationId: string }[] };
const orgs: string[] = [];
const users: string[] = [];
let checks = 0;
async function request(path: string, options: { method?: string; token?: string; org?: string; body?: unknown } = {}) {
  const response = await fetch(`${origin}/api/v1${path}`, {
    method: options.method ?? "GET",
    headers: { ...(options.token ? { authorization: `Bearer ${options.token}` } : {}), ...(options.org ? { "x-org-id": options.org } : {}), ...(options.body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const data = await response.json();
  return { status: response.status, data, cache: response.headers.get("cache-control") };
}
async function tenantSql(orgId: string, sql: string, args: unknown[] = []) {
  const client = await owner.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org_id',$1,true)", [orgId]);
    const result = await client.query(sql, args);
    await client.query("COMMIT");
    return result;
  } catch (error) { await client.query("ROLLBACK"); throw error; }
  finally { client.release(); }
}
async function snapshot(orgId: string) {
  const tables = await owner.query("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='organization_id' ORDER BY table_name");
  const result: Record<string, string> = {};
  for (const { table_name: table } of tables.rows) {
    assert.match(table, /^[a-z_]+$/);
    const rows = await tenantSql(orgId, `SELECT md5(COALESCE(string_agg(row_to_json(t)::text,'' ORDER BY row_to_json(t)::text),'')) AS digest FROM "${table}" t WHERE organization_id=$1`, [orgId]);
    result[table] = rows.rows[0].digest;
  }
  return result;
}

try {
  const role = await pool.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user");
  assert.equal(role.rows[0].rolsuper, false);
  assert.equal(role.rows[0].rolbypassrls, false);
  const ownership = await pool.query("SELECT 1 FROM pg_tables WHERE schemaname='public' AND tableowner=current_user LIMIT 1");
  assert.equal(ownership.rowCount, 0, "Application role must not own test tables");
  origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const stamp = randomUUID();
  async function register(label: string): Promise<Session> {
    const res = await request("/auth/register", { method: "POST", body: { organizationName: `Onboarding ${label} ${stamp}`, fullName: "Onboarding Test Owner", email: `${label}-${stamp}@onboarding.test`, password: "OnboardingTest123!" } });
    assert.equal(res.status, 201);
    const session = res.data as Session;
    orgs.push(session.memberships[0]!.organizationId);
    users.push(session.user.id);
    return session;
  }
  const a = await register("a");
  const b = await register("b");
  const orgA = a.memberships[0]!.organizationId;
  const orgB = b.memberships[0]!.organizationId;
  const authA = { token: a.accessToken, org: orgA };
  assert.equal((await request("/onboarding/profiles")).status, 401);
  assert.equal((await request("/onboarding/profiles", { token: a.accessToken })).status, 403);
  assert.equal((await request("/onboarding/profiles", { token: a.accessToken, org: orgB })).status, 403);
  checks += 3;
  for (const roleName of ["admin", "manager", "agent", "viewer"]) {
    const id = randomUUID(); users.push(id);
    const email = `${roleName}-${stamp}@onboarding.test`;
    await owner.query("INSERT INTO users(id,full_name,email,password_hash) VALUES ($1,$2,$3,$4)", [id, roleName, email, hashPassword("OnboardingTest123!")]);
    await tenantSql(orgA, "INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,$3)", [orgA, id, roleName]);
    const login = await request("/auth/login", { method: "POST", body: { email, password: "OnboardingTest123!" } });
    assert.equal(login.status, 200);
    const headers = { token: login.data.accessToken, org: orgA };
    const expected = roleName === "admin" ? 200 : 403;
    assert.equal((await request("/onboarding/profiles", headers)).status, expected);
    assert.equal((await request("/onboarding/readiness?profile=general", headers)).status, expected);
    assert.equal((await request("/onboarding/simulate", { ...headers, method: "POST", body: { profile: "general" } })).status, expected);
    checks += 3;
  }
  assert.equal((await request("/onboarding/readiness?profile=booking", authA)).status, 400);
  assert.equal((await request("/onboarding/simulate", { ...authA, method: "POST", body: { profile: "general", customerId: randomUUID() } })).status, 400);
  assert.equal((await request("/onboarding/simulate", { ...authA, method: "POST", body: { profile: "general", activate: true } })).status, 400);
  checks += 3;
  const profileList = await request("/onboarding/profiles", authA);
  assert.deepEqual(profileList.data.profiles.map((p: { id: string }) => p.id), ["retail", "service", "general"]);
  const before = await snapshot(orgA);
  for (const profile of ["retail", "service", "general"]) {
    const res = await request(`/onboarding/readiness?profile=${profile}`, authA);
    assert.equal(res.status, 200);
    assert.equal(res.cache, "no-store");
    assert.equal(res.data.readiness.configurationComplete, false);
    assert.equal(res.data.readiness.liveReadiness, "not_verified");
    assert.equal(res.data.readiness.activation.sendMode, "log");
    assert.equal(res.data.readiness.checklist.find((c: { id: string }) => c.id === "app").responsibility, "platform");
    const sample = await request("/onboarding/simulate", { ...authA, method: "POST", body: { profile } });
    assert.equal(sample.status, 200);
    assert.equal(sample.data.simulation.sent, false);
    assert.equal(sample.data.simulation.writes, false);
    assert.equal(sample.data.simulation.providerCalled, false);
    checks += 9;
  }
  assert.deepEqual(await snapshot(orgA), before, "All tenant table digests unchanged after checks and rehearsals");

  // Test fixture configuration only; never call a live provider or modify existing real data.
  await tenantSql(orgA, "INSERT INTO whatsapp_setup(organization_id,app_id,app_secret_encrypted,verify_token_encrypted) VALUES($1,'100001','fixture-secret','fixture-verify')", [orgA]);
  await tenantSql(orgA, "INSERT INTO whatsapp_accounts(organization_id,phone_number_id,access_token_encrypted,verified_at,verified_app_id) VALUES($1,$2,'fixture-token',now(),'100001')", [orgA, `test-${stamp}`]);
  await tenantSql(orgA, "INSERT INTO ai_configs(organization_id,enabled,auto_reply,provider,model,api_key_encrypted,knowledge) VALUES($1,true,false,'openai','fixture-model','fixture-ai-key','Fixture business knowledge') ON CONFLICT(organization_id) DO UPDATE SET enabled=true,auto_reply=false,provider='openai',model='fixture-model',api_key_encrypted='fixture-ai-key',knowledge='Fixture business knowledge'", [orgA]);
  await tenantSql(orgA, "INSERT INTO inventory_items(organization_id,name) VALUES($1,'Fixture product')", [orgA]);
  const configuredBefore = await snapshot(orgA);
  for (const profile of ["retail", "service", "general"]) {
    const res = await request(`/onboarding/readiness?profile=${profile}`, authA);
    assert.equal(res.status, 200);
    assert.equal(res.data.readiness.configurationComplete, true);
    assert.equal(res.data.readiness.liveReadiness, "not_verified");
    assert.equal(res.data.readiness.activation.autoReply, false);
    assert.equal(JSON.stringify(res.data).includes("fixture-"), false, "No stored secrets or model names returned");
    checks += 5;
  }
  assert.deepEqual(await snapshot(orgA), configuredBefore, "Readiness checks perform no persisted writes");
  await tenantSql(orgA, "INSERT INTO ai_capability_configs(organization_id,capability,provider,enabled) VALUES($1,'chat','fallback',true)", [orgA]);
  const fallback = await request("/onboarding/readiness?profile=general", authA);
  assert.equal(fallback.data.readiness.checklist.find((c: { id: string }) => c.id === "assistant").status, "action_needed", "Per-capability fallback overrides legacy credentials");
  await tenantSql(orgA, "INSERT INTO whatsapp_controls(organization_id,send_mode,receive_enabled) VALUES($1,'live',true)", [orgA]);
  console.log("Safety fixture only: tenant controls marked live; static rehearsal must still perform zero sends/writes.");
  const liveBefore = await snapshot(orgA);
  for (const profile of ["retail", "service", "general"]) {
    const sample = await request("/onboarding/simulate", { ...authA, method: "POST", body: { profile } });
    assert.equal(sample.status, 200);
    assert.equal(sample.data.simulation.sent, false);
    assert.equal(sample.data.simulation.writes, false);
  }
  assert.deepEqual(await snapshot(orgA), liveBefore, "Static rehearsal remains read-only with tenant live controls");
  const other = await request("/onboarding/readiness?profile=retail", { token: b.accessToken, org: orgB });
  assert.equal(other.data.readiness.configurationComplete, false, "Tenant B does not inherit tenant A configuration");
  await tenantSql(orgA, "UPDATE whatsapp_accounts SET verified_app_id='different-app' WHERE organization_id=$1", [orgA]);
  const invalidated = await request("/onboarding/readiness?profile=retail", authA);
  assert.equal(invalidated.data.readiness.checklist.find((c: { id: string }) => c.id === "account").status, "action_needed");
  await tenantSql(orgA, "UPDATE inventory_items SET status='inactive' WHERE organization_id=$1", [orgA]);
  const noStock = await request("/onboarding/readiness?profile=retail", authA);
  assert.equal(noStock.data.readiness.checklist.find((c: { id: string }) => c.id === "inventory").status, "action_needed");
  assert.equal(externalCalls, 0, "No provider HTTP attempted");
  console.log(`PASS onboarding real HTTP/PostgreSQL E2E: ${checks}+ checks, all three profiles, RBAC/tenancy, setup changes, no sends/writes.`);
} finally {
  // Only IDs created by this test; disposable DB guard is mandatory even for cleanup.
  for (const orgId of orgs) await tenantSql(orgId, "DELETE FROM organizations WHERE id=$1", [orgId]);
  for (const userId of users) await owner.query("DELETE FROM users WHERE id=$1", [userId]);
  await app.close();
  await pool.end();
  await owner.end();
  globalThis.fetch = originalFetch;
}
