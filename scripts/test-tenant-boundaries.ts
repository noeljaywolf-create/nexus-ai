import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { assertRuntimeDatabaseSecurity } from "../src/config/startup.js";
import { pool, withTenantTransaction, type DbClient } from "../src/db.js";
import { approvedLlmBaseUrl, isPublicAddress, postLlmJson, resolveLlmDestination } from "../src/modules/ai/llm/safe-http.js";
import { openAiAdapter } from "../src/modules/ai/llm/openai.js";
import { anthropicAdapter } from "../src/modules/ai/llm/anthropic.js";
import { ollamaAdapter } from "../src/modules/ai/llm/ollama.js";
import { getAccountById } from "../src/modules/whatsapp/whatsapp.accounts.js";
import { processWebhookPayload } from "../src/modules/whatsapp/whatsapp.inbound.js";
import { replyToConversation } from "../src/modules/whatsapp/conversations.service.js";
import { drainOutboundQueue } from "../src/modules/whatsapp/outbound.service.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log", "Tests must start in safe log mode");
const original = { ...env };
const originalFetch = globalThis.fetch;
const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const fixtures: Array<{ userId: string; orgId: string; headers: Record<string, string> }> = [];
const stamp = randomUUID();
let passed = 0;
const check = (condition: unknown, label: string): void => { assert.ok(condition, label); passed++; console.log(`  PASS  ${label}`); };
let hits = 0;
let mode = "ok";
const server = createServer((request, response) => {
  hits++;
  request.resume();
  if (mode === "redirect") { response.writeHead(302, { location: "http://169.254.169.254/" }); response.end(); return; }
  if (mode === "big") { response.end("x".repeat(2_000_001)); return; }
  if (mode === "invalid") { response.end("not JSON"); return; }
  if (mode === "hang") return;
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(request.url === "/v1/chat/completions" ? { choices: [{ message: { content: "OpenAI fixture" } }] }
    : request.url === "/v1/messages" ? { content: [{ type: "text", text: "Anthropic fixture" }] }
      : { message: { content: "Ollama fixture" } }));
});
try {
  await app.ready();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const local = `http://127.0.0.1:${address.port}`;
  async function makeOrg(label: string) {
    const response = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: {
      organizationName: `Boundary ${label} ${stamp}`, fullName: "Boundary Fixture", email: `boundary-${label}-${stamp}@boundary.test`, password: "FixturePassword123!",
    } });
    assert.equal(response.statusCode, 201, response.body);
    const body = response.json();
    const fixture = { userId: body.user.id as string, orgId: body.memberships[0].organizationId as string,
      headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId as string } };
    fixtures.push(fixture); return fixture;
  }
  const a = await makeOrg("a");
  const b = await makeOrg("b");
  const connect = (payload: Record<string, unknown>, headers = a.headers) => app.inject({ method: "POST", url: "/api/v1/whatsapp/accounts", headers, payload });
  const simulatedPhone = `88${Date.now()}`;
  const simulation = await connect({ phoneNumberId: simulatedPhone, accessToken: "simulated-test-token" });
  const simulatedAccount = simulation.json().account;
  check(simulation.statusCode === 201 && !simulatedAccount.verified, "Log-mode accounts are explicitly unverified without a Meta call");
  await processWebhookPayload({ entry: [{ changes: [{ value: { metadata: { phone_number_id: simulatedPhone }, messages: [{
    from: "15550001234", id: `in-${stamp}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Hello" },
  }] } }] }] });
  const conversationId = (await admin.query("SELECT id FROM conversations WHERE organization_id = $1", [a.orgId])).rows[0].id as string;
  const queued = (await replyToConversation(a.orgId, a.userId, conversationId, "Must not go live")).message;

  env.WHATSAPP_SEND_MODE = "live";
  env.WHATSAPP_APP_ID = "123456";
  env.WHATSAPP_APP_SECRET = "fixture-platform-secret";
  let metaCalls = 0;
  let verificationMode = "valid";
  let pages = 0;
  const phone = `99${Date.now()}`;
  const liveInput = { phoneNumberId: phone, wabaId: "112233", accessToken: "fixture-user-secret-token", displayPhone: "spoofed" };
  globalThis.fetch = async (input, options) => {
    metaCalls++;
    const url = new URL(String(input));
    assert.equal(url.origin, "https://graph.facebook.com");
    assert.equal(options?.redirect, "error");
    if (verificationMode === "transport") throw new Error(`credential-bearing URL ${url}`);
    if (verificationMode === "forbidden") return new Response("fixture-user-secret-token", { status: 403 });
    if (url.pathname.endsWith("/debug_token")) {
      assert.equal(url.searchParams.get("input_token"), liveInput.accessToken);
      assert.equal((options?.headers as Record<string, string>).authorization, "Bearer 123456|fixture-platform-secret");
      return new Response(JSON.stringify({ data: {
        is_valid: verificationMode !== "invalid", app_id: verificationMode === "wrong-app" ? "999999" : "123456",
        expires_at: verificationMode === "expired" ? 1 : 0,
        data_access_expires_at: verificationMode === "data-expired" ? 1 : 0,
        scopes: verificationMode === "scope" ? ["whatsapp_business_management"] : ["whatsapp_business_management", "whatsapp_business_messaging"],
      } }));
    }
    assert.equal(url.pathname, `/${env.WHATSAPP_API_VERSION}/112233/phone_numbers`);
    assert.equal((options?.headers as Record<string, string>).authorization, `Bearer ${liveInput.accessToken}`);
    pages++;
    if (verificationMode === "pagination" && !url.searchParams.has("after")) {
      return new Response(JSON.stringify({ data: [], paging: { next: "http://169.254.169.254/steal", cursors: { after: "next-cursor" } } }));
    }
    return new Response(JSON.stringify({ data: verificationMode === "wrong-waba" ? [] : [{ id: phone, display_phone_number: "+15559990000" }] }));
  };
  const guarded = await withTenantTransaction(a.orgId, a.userId, (client) => getAccountById(a.orgId, simulatedAccount.id as string, client));
  check(guarded === null, "Simulated accounts cannot be selected for live sending");
  await assert.rejects(processWebhookPayload({ entry: [{ changes: [{ value: { metadata: { phone_number_id: simulatedPhone } } }] }] }), /requires live ownership verification/);
  check(true, "Unverified inbound routing fails closed instead of binding live traffic");
  await drainOutboundQueue();
  const blockedJob = (await admin.query("SELECT status FROM outbound_jobs WHERE message_id = $1", [queued.id])).rows[0];
  check(blockedJob.status === "failed" && metaCalls === 0, "Pre-existing simulated outbound jobs cannot bypass live verification");
  for (const value of ["invalid", "wrong-app", "expired", "data-expired", "scope", "wrong-waba", "forbidden"]) {
    verificationMode = value;
    const response = await connect(liveInput);
    check(response.statusCode === 400 && !response.body.includes(liveInput.accessToken), `Live activation rejects ${value} proof without exposing credentials`);
  }
  check((await admin.query("SELECT id FROM whatsapp_accounts WHERE phone_number_id = $1", [phone])).rowCount === 0,
    "Failed ownership checks do not reserve or activate a phone ID");
  verificationMode = "transport";
  const unavailable = await connect(liveInput);
  check(unavailable.statusCode === 503 && !unavailable.body.includes(liveInput.accessToken), "Verification transport failures are sanitized and fail closed");
  verificationMode = "pagination";
  pages = 0;
  const verified = await connect(liveInput);
  assert.equal(verified.statusCode, 201, verified.body);
  const account = verified.json().account;
  check(account.verified && Boolean(account.verifiedAt) && account.displayPhone === "+15559990000" && pages === 2,
    "Token/app/scopes and paginated WABA membership establish verified routing with Meta display data");
  const pinned = await withTenantTransaction(a.orgId, a.userId, (client) => getAccountById(a.orgId, account.id as string, client));
  check(Boolean(pinned), "Verified account is available to live senders");
  verificationMode = "wrong-app";
  check((await connect(liveInput)).statusCode === 400 &&
    (await admin.query("SELECT verified_app_id FROM whatsapp_accounts WHERE id = $1", [account.id])).rows[0].verified_app_id === "123456",
    "Failed credential updates do not replace a verified account");
  verificationMode = "valid";
  check((await connect(liveInput, b.headers)).statusCode === 409, "Even valid Meta access cannot steal another tenant's registered phone ID");
  env.WHATSAPP_APP_ID = "654321";
  check(await withTenantTransaction(a.orgId, a.userId, (client) => getAccountById(a.orgId, account.id as string, client)) === null,
    "Verification for a different platform app cannot authorize a live send");
  env.WHATSAPP_APP_ID = "123456";
  env.WHATSAPP_SEND_MODE = "log";
  globalThis.fetch = originalFetch;

  assert.throws(() => approvedLlmBaseUrl("openai", "http://169.254.169.254"));
  assert.throws(() => approvedLlmBaseUrl("openai", "https://api.openai.com.evil.test"));
  assert.throws(() => approvedLlmBaseUrl("openai", "https://secret@api.openai.com"));
  assert.throws(() => approvedLlmBaseUrl("openai", "https://api.openai.com?forward=internal"));
  check(true, "AI URL policy blocks metadata targets, lookalike hosts, credentials, and query injection");
  const aiBlocked = await app.inject({ method: "PUT", url: "/api/v1/ai/config", headers: a.headers,
    payload: { provider: "openai", baseUrl: "http://127.0.0.1:9999" } });
  check(aiBlocked.statusCode === 400 && aiBlocked.json().code === "LLM_URL_BLOCKED", "Tenant AI configuration cannot approve its own network destination");
  assert.throws(() => approvedLlmBaseUrl("ollama", null));
  check(true, "Local Ollama is opt-in rather than an implicit internal-network target");
  const blockedAddresses = ["0.0.0.0", "127.0.0.1", "10.1.2.3", "169.254.169.254", "100.64.0.1", "192.168.1.1", "224.0.0.1", "::1", "fe80::1", "fc00::1", "::ffff:127.0.0.1", "64:ff9b::a00:1", "2001:db8::1", "2002:7f00:1::"];
  check(blockedAddresses.every((ip) => !isPublicAddress(ip)) && isPublicAddress("1.1.1.1") && isPublicAddress("2606:4700:4700::1111"),
    "IPv4/IPv6 policy rejects local, reserved, mapped and transition addresses");
  env.LLM_OPENAI_BASE_URLS = "https://proxy.example.test";
  await assert.rejects(resolveLlmDestination("openai", "https://proxy.example.test", async () => [{ address: "127.0.0.1", family: 4 }]), /Private or reserved/);
  await assert.rejects(resolveLlmDestination("openai", "https://proxy.example.test", async () => [{ address: "1.1.1.1", family: 4 }, { address: "10.0.0.1", family: 4 }]), /Private or reserved/);
  const resolved = await resolveLlmDestination("openai", "https://proxy.example.test", async () => [{ address: "1.1.1.1", family: 4 }]);
  check(resolved.address === "1.1.1.1" && resolved.family === 4, "Every DNS answer is checked and the validated address is returned for socket pinning");
  env.LLM_OPENAI_BASE_URLS = "http://proxy.example.test";
  env.LLM_PRIVATE_BASE_URLS = "http://proxy.example.test";
  await assert.rejects(resolveLlmDestination("openai", "http://proxy.example.test", async () => [{ address: "1.1.1.1", family: 4 }]), /must use HTTPS/);
  check(true, "Private-endpoint approval cannot downgrade public AI traffic to plaintext HTTP");
  env.LLM_OPENAI_BASE_URLS = local;
  env.LLM_ANTHROPIC_BASE_URLS = local;
  env.LLM_OLLAMA_BASE_URLS = local;
  env.LLM_PRIVATE_BASE_URLS = "";
  const beforePrivate = hits;
  await assert.rejects(ollamaAdapter.complete({ system: "Fixture", messages: [], baseUrl: local }), /private-endpoint approval/);
  check(hits === beforePrivate, "An approved HTTP URL still needs separate private-endpoint approval before a socket opens");
  env.LLM_PRIVATE_BASE_URLS = local;
  const input = { system: "Fixture", messages: [], baseUrl: local, apiKey: "fixture-key" };
  check((await openAiAdapter.complete(input)).text === "OpenAI fixture" &&
    (await anthropicAdapter.complete(input)).text === "Anthropic fixture" &&
    (await ollamaAdapter.complete(input)).text === "Ollama fixture", "All adapters use the guarded transport with operator-approved private endpoints");
  mode = "redirect";
  const beforeRedirect = hits;
  await assert.rejects(ollamaAdapter.complete(input), /HTTP 302/);
  check(hits === beforeRedirect + 1, "AI transport never follows redirects to another destination");
  mode = "big";
  await assert.rejects(ollamaAdapter.complete(input), /size limit/);
  check(true, "AI response buffering is bounded");
  mode = "invalid";
  await assert.rejects(ollamaAdapter.complete(input), /invalid JSON/);
  check(true, "Malformed AI responses fail without echoing their contents");
  mode = "hang";
  await assert.rejects(postLlmJson("ollama", local, "/api/chat", {}, {}, 30), /connection failed|could not be read/);
  check(true, "Guarded AI requests enforce a deadline");
  mode = "ok";

  await assertRuntimeDatabaseSecurity(pool);
  check(true, "Current restricted runtime role passes catalog-level production checks");
  await assert.rejects(assertRuntimeDatabaseSecurity(admin), /Unsafe runtime database role/);
  check(true, "Production role checks reject the migration/superuser connection");
  const roleFixture = { rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false,
    row_security: "on", schema_create: false, privileged_membership: false };
  function mockDb(change: { role?: Record<string, unknown>; owns?: boolean; rls?: boolean; helpers?: boolean } = {}): DbClient {
    return { query: async (sql: string, values?: string[][]) => {
      if (sql.includes("FROM pg_roles r")) return { rows: [{ ...roleFixture, ...change.role }] };
      if (sql.includes("c.relowner")) return { rows: change.owns ? [{ relname: "messages" }] : [] };
      if (sql.includes("c.relrowsecurity")) return { rows: values![0]!.map((name) => ({ relname: name, relrowsecurity: change.rls !== false, relforcerowsecurity: change.rls !== false })) };
      return { rows: values![0]!.map((name) => ({ proname: name, prosecdef: true, rolsuper: true,
        rolbypassrls: false, can_assume_owner: false, proconfig: change.helpers === false ? [] : ["search_path=public, pg_temp"] })) };
    } } as unknown as DbClient;
  }
  for (const flag of ["rolbypassrls", "rolcreaterole", "rolcreatedb", "rolreplication", "schema_create", "database_create", "privileged_membership"]) {
    await assert.rejects(assertRuntimeDatabaseSecurity(mockDb({ role: { [flag]: true } })), /Unsafe runtime database role/);
  }
  check(true, "Startup rejects bypass roles, privilege escalation, schema creation, and privileged memberships");
  await assert.rejects(assertRuntimeDatabaseSecurity(mockDb({ owns: true })), /must not own/);
  await assert.rejects(assertRuntimeDatabaseSecurity(mockDb({ rls: false })), /FORCE RLS/);
  await assert.rejects(assertRuntimeDatabaseSecurity(mockDb({ helpers: false })), /pre-tenant helpers/);
  check(true, "Startup rejects runtime ownership, missing FORCE RLS, and unsafe resolver functions");

  const production = { ...process.env, NODE_ENV: "production", DATABASE_URL: "postgresql://migrator@localhost/nexus_ai",
    APP_DATABASE_URL: "postgresql://runtime@localhost/nexus_ai", JWT_SECRET: randomBytes(48).toString("hex"),
    SECRETS_ENCRYPTION_KEY: randomBytes(32).toString("hex"), DEV_API_KEY: "", EMAIL_SEND_MODE: "smtp", EMAIL_FROM: "noreply@example.com",
    SMTP_HOST: "smtp.example.com", SMTP_USER: "", SMTP_PASSWORD: "", APP_PUBLIC_URL: "https://app.example.com",
    WHATSAPP_SEND_MODE: "live", WHATSAPP_APP_ID: "123456", WHATSAPP_APP_SECRET: randomBytes(16).toString("hex"), WHATSAPP_VERIFY_TOKEN: "fixture-verification-token" };
  // Empty auth pairs are omitted; env-schema accepts absent credentials for a relay.
  delete (production as Record<string, string | undefined>).SMTP_USER;
  delete (production as Record<string, string | undefined>).SMTP_PASSWORD;
  const probe = (changes: Record<string, string>) => spawnSync(process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", "await import('./src/config/env.ts')"],
    { cwd: process.cwd(), encoding: "utf8", env: { ...production, ...changes } });
  const validConfig = probe({});
  assert.equal(validConfig.status, 0, validConfig.stderr);
  check(true, "Complete production configuration validates without opening network connections");
  for (const [field, value] of [["APP_DATABASE_URL", ""], ["APP_DATABASE_URL", "postgresql://migrator@localhost/nexus_ai"],
    ["JWT_SECRET", "development-secret-placeholder-that-is-not-safe-for-production"], ["SECRETS_ENCRYPTION_KEY", "invalid-key"],
    ["WHATSAPP_APP_ID", ""], ["WHATSAPP_APP_SECRET", ""], ["WHATSAPP_SEND_MODE", "log"], ["DEV_API_KEY", "unsafe-dev-access"],
    ["WHATSAPP_GRAPH_URL", "https://attacker.example"], ["LLM_OPENAI_BASE_URLS", "https://api.openai.com?forward=internal"],
    ["NODE_TLS_REJECT_UNAUTHORIZED", "0"], ["SECRETS_ENCRYPTION_KEY", "00".repeat(32)]] as const) {
    const result = probe({ [field]: value });
    check(result.status !== 0 && result.stderr.includes(field), `Production configuration rejects unsafe ${field}`);
  }
  console.log(`\n${passed} passed, 0 failed`);
} finally {
  Object.assign(env, original);
  if (original.WHATSAPP_APP_ID === undefined) delete env.WHATSAPP_APP_ID;
  globalThis.fetch = originalFetch;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const userIds = fixtures.map((fixture) => fixture.userId);
  const orgIds = fixtures.map((fixture) => fixture.orgId);
  await admin.query("DELETE FROM audit_events WHERE actor_user_id = ANY($1::uuid[]) OR organization_id = ANY($2::uuid[])", [userIds, orgIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close(); await pool.end(); await admin.end();
}
