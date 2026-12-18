/**
 * Adversarial security regression suite (DB-backed, no live providers).
 * Usage: npm run test:adversarial
 *
 * Attacks the running app in-process the way a hostile tenant would:
 *  - credential forgery: garbage / alg=none / wrong-secret / expired tokens
 *  - revoked sessions (logout) and refresh-token replay
 *  - forged or missing X-Org-Id, cross-tenant IDOR on customers, orders, approvals
 *  - RLS contamination across sequential requests
 *  - SQL injection, mass assignment, parameter pollution, malformed JSON,
 *    oversized payloads, error disclosure, invalid webhook signatures
 * Every check is an assertion: a regression turns this suite red.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, withTenantTransaction } from "../src/db.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const failures: string[] = [];
const orgIds: string[] = [];
const userIds: string[] = [];

function check(condition: unknown, label: string): void {
  if (condition) { passed++; console.log(`  PASS  ${label}`); }
  else { failures.push(label); console.error(`  FAIL  ${label}`); }
}

interface Session { orgId: string; userId: string; headers: Record<string, string>; accessToken: string; refreshToken?: string }

async function register(label: string): Promise<{ orgId: string; userId: string; accessToken: string; refreshToken?: string; email: string }> {
  const email = `adv-${label}-${stamp}@adv.test`;
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Adv ${label} ${stamp}`, fullName: `Adv ${label}`, email, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  orgIds.push(body.memberships[0].organizationId);
  userIds.push(body.user.id);
  return { orgId: body.memberships[0].organizationId, userId: body.user.id, accessToken: body.accessToken, refreshToken: body.refreshToken, email };
}

function headersFor(accessToken: string, orgId?: string): Record<string, string> {
  return orgId ? { authorization: `Bearer ${accessToken}`, "x-org-id": orgId } : { authorization: `Bearer ${accessToken}` };
}

async function loginInto(email: string, orgId: string, password = "TestPassword123!"): Promise<Session> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password } });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json();
  return { orgId, userId: body.user.id, headers: headersFor(body.accessToken, orgId), accessToken: body.accessToken, refreshToken: body.refreshToken };
}

async function addMember(orgId: string, role: "admin" | "manager" | "agent" | "viewer", label: string): Promise<Session> {
  const reg = await register(`${label}-${role}`);
  await admin.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [orgId, reg.userId, role]);
  return loginInto(reg.email, orgId);
}

try {
  await app.ready();
  const orgA = await register("a");
  const orgB = await register("b");
  const ownerA = await loginInto(orgA.email, orgA.orgId);
  const ownerB = await loginInto(orgB.email, orgB.orgId);
  const agentA = await addMember(orgA.orgId, "agent", "m1");
  const viewerA = await addMember(orgA.orgId, "viewer", "m2");

  // ---------------- authentication attacks ----------------
  const unauth = (token: string | null, orgId?: string) => app.inject({ method: "GET", url: "/api/v1/customers", headers: token ? headersFor(token, orgId) : (orgId ? { "x-org-id": orgId } : {}) });
  check((await unauth(null, orgA.orgId)).statusCode === 401, "No token → 401 (never anonymous tenant access)");
  check((await unauth("not-a-jwt", orgA.orgId)).statusCode === 401, "Garbage token → 401");

  const algNone = `${Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: agentA.userId, email: "x@y.z", sid: randomUUID(), iss: "nexus-ai" })).toString("base64url")}.`;
  check((await unauth(algNone, orgA.orgId)).statusCode === 401, "alg=none token → 401 (algorithm pinned to HS256)");

  const wrongSecret = jwt.sign({ sub: agentA.userId, email: "x@y.z", sid: randomUUID() }, "attacker-secret-attacker-secret-123", { issuer: "nexus-ai" });
  check((await unauth(wrongSecret, orgA.orgId)).statusCode === 401, "Token signed with a foreign secret → 401");

  const expired = jwt.sign({ sub: agentA.userId, email: "x@y.z", sid: randomUUID(), exp: Math.floor(Date.now() / 1000) - 60 }, env.JWT_SECRET, { issuer: "nexus-ai" });
  check((await unauth(expired, orgA.orgId)).statusCode === 401, "Expired token (valid signature) → 401");

  const forgedOrg = await app.inject({ method: "GET", url: "/api/v1/customers", headers: headersFor(ownerA.accessToken, orgB.orgId) });
  check(forgedOrg.statusCode === 403, "Forged X-Org-Id (member of A, claiming B) → 403");
  const noOrg = await app.inject({ method: "GET", url: "/api/v1/customers", headers: headersFor(ownerA.accessToken) });
  check(noOrg.statusCode === 403, "Missing X-Org-Id → 403");

  // refresh rotation + replay
  if (ownerA.refreshToken) {
    const first = await app.inject({ method: "POST", url: "/api/v1/auth/refresh", payload: { refreshToken: ownerA.refreshToken } });
    check(first.statusCode === 200, "Refresh token rotates successfully");
    const replay = await app.inject({ method: "POST", url: "/api/v1/auth/refresh", payload: { refreshToken: ownerA.refreshToken } });
    check(replay.statusCode >= 400, "Replayed (already rotated) refresh token is rejected");
  } else {
    check(false, "Refresh token issued at login");
  }

  // logout revokes the session server-side (contract: refresh token in the body)
  const logoutSession = await loginInto(orgA.email, orgA.orgId);
  const logoutRes = await app.inject({ method: "POST", url: "/api/v1/auth/logout", payload: { refreshToken: logoutSession.refreshToken } });
  check(logoutRes.statusCode === 200, "Logout accepts the refresh token and reports success");
  const afterLogout = await app.inject({ method: "GET", url: "/api/v1/customers", headers: logoutSession.headers });
  check(afterLogout.statusCode === 401, "Access token is rejected after logout (server-side revocation)");

  // Refresh rotation revokes the rotated session: re-establish a fresh owner session for the rest.
  const ownerAFresh = await loginInto(orgA.email, orgA.orgId);
  ownerA.headers = ownerAFresh.headers;
  ownerA.accessToken = ownerAFresh.accessToken;

  // ---------------- cross-tenant IDOR / BOLA ----------------
  const created = await app.inject({ method: "POST", url: "/api/v1/customers", headers: ownerA.headers, payload: { name: `Secret Customer ${stamp}`, email: `secret-${stamp}@a.test` } });
  assert.equal(created.statusCode, 201, created.body);
  const customerId = created.json().customer.id as string;
  check((await app.inject({ method: "GET", url: `/api/v1/customers/${customerId}`, headers: ownerB.headers })).statusCode === 404, "Cross-tenant customer read → 404 (no existence oracle)");
  check((await app.inject({ method: "PATCH", url: `/api/v1/customers/${customerId}`, headers: ownerB.headers, payload: { name: "hijacked" } })).statusCode === 404, "Cross-tenant customer update → 404");
  check((await app.inject({ method: "DELETE", url: `/api/v1/customers/${customerId}`, headers: ownerB.headers })).statusCode === 404, "Cross-tenant customer delete → 404");
  const listB = await app.inject({ method: "GET", url: "/api/v1/customers?limit=100", headers: ownerB.headers });
  check(!JSON.stringify(listB.json()).includes("Secret Customer"), "Cross-tenant list never includes another org's rows");
  const rlsRows = await withTenantTransaction(orgB.orgId, null, (client) => client.query("SELECT id FROM customers WHERE id = $1", [customerId]));
  check(rlsRows.rowCount === 0, "RLS hides the row even with a direct id query under the other tenant context");

  // orders
  const inv = await app.inject({ method: "POST", url: "/api/v1/inventory", headers: ownerA.headers, payload: { name: `Adv item ${stamp}`, sku: `ADV-${stamp}`, unitPriceCents: 900, stockQuantity: 5, trackStock: true, status: "active" } });
  assert.equal(inv.statusCode, 201, inv.body);
  const order = await app.inject({ method: "POST", url: "/api/v1/orders", headers: ownerA.headers, payload: { status: "pending", currency: "USD", items: [{ inventoryItemId: inv.json().item.id, quantity: 1, unitPriceCents: 900 }] } });
  assert.equal(order.statusCode, 201, order.body);
  const orderId = order.json().order.id as string;
  check((await app.inject({ method: "GET", url: `/api/v1/orders/${orderId}`, headers: ownerB.headers })).statusCode === 404, "Cross-tenant order read → 404");
  check((await app.inject({ method: "PATCH", url: `/api/v1/orders/${orderId}`, headers: ownerB.headers, payload: { status: "paid" } })).statusCode === 404, "Cross-tenant order update → 404 (cannot attribute revenue to B)");

  // approvals: A creates a governed request, B cannot decide it
  const content = await app.inject({ method: "POST", url: "/api/v1/content", headers: ownerA.headers, payload: { channel: "facebook", title: `Adv promo ${stamp}`, body: "Body" } });
  assert.equal(content.statusCode, 201, content.body);
  const pub = await app.inject({ method: "POST", url: `/api/v1/content/${content.json().item.id}/publish`, headers: ownerA.headers, payload: { mode: "publish_now" } });
  assert.equal(pub.statusCode, 200, pub.body);
  const approvalId = pub.json().approval.id as string;
  const crossDecide = await app.inject({ method: "POST", url: `/api/v1/approvals/${approvalId}/approve`, headers: ownerB.headers, payload: {} });
  check(crossDecide.statusCode === 404, "Cross-tenant approval decision → 404");
  const viewerDecide = await app.inject({ method: "POST", url: `/api/v1/approvals/${approvalId}/reject`, headers: viewerA.headers, payload: {} });
  check(viewerDecide.statusCode === 403, "Viewer cannot decide approvals (RBAC enforced server-side)");
  const agentPolicy = await app.inject({ method: "PUT", url: "/api/v1/automation/policy", headers: agentA.headers, payload: { autoSendBroadcasts: true } });
  check(agentPolicy.statusCode === 403, "Agent cannot rewrite automation policy");

  // ---------------- API-level attacks ----------------
  const sqli = await app.inject({ method: "GET", url: `/api/v1/customers?search=${encodeURIComponent("' OR '1'='1'; DROP TABLE customers;--")}`, headers: ownerA.headers });
  check(sqli.statusCode === 200 && Array.isArray(sqli.json().customers), "SQL injection payload is treated as a search string");
  const tableAlive = await admin.query("SELECT count(*)::int AS n FROM customers");
  check(typeof tableAlive.rows[0].n === "number", "Injection attempt did not drop/alter the customers table");

  const massAssign = await app.inject({ method: "POST", url: "/api/v1/customers", headers: ownerA.headers, payload: { name: `Mass ${stamp}`, organizationId: orgB.orgId, id: randomUUID(), role: "owner" } });
  check(massAssign.statusCode === 201, "Create with extra fields still succeeds (unknown fields stripped)");
  const massRow = await admin.query("SELECT organization_id FROM customers WHERE id = $1", [massAssign.json().customer.id]);
  check(massRow.rows[0]?.organization_id === orgA.orgId, "Mass assignment cannot move the row to another tenant");

  const pollution = await app.inject({ method: "GET", url: "/api/v1/customers?limit=1&limit=100000", headers: ownerA.headers });
  check(pollution.statusCode !== 500, "Parameter pollution never causes a 500");
  check(pollution.statusCode === 400 || (pollution.json().customers ?? []).length <= 100, "Parameter pollution cannot bypass the max page size");

  const malformed = await app.inject({ method: "POST", url: "/api/v1/customers", headers: { ...ownerA.headers, "content-type": "application/json" }, payload: '{"name": "x",' });
  check(malformed.statusCode === 400, "Malformed JSON → 400");
  const oversized = await app.inject({ method: "POST", url: "/api/v1/customers", headers: ownerA.headers, payload: { name: "x".repeat(2_000_000) } });
  check([400, 413].includes(oversized.statusCode), "Oversized payload is rejected (400/413), not accepted");
  const badUuid = await app.inject({ method: "GET", url: "/api/v1/customers/not-a-uuid", headers: ownerA.headers });
  check(badUuid.statusCode === 400 && !badUuid.body.includes("at "), "Invalid UUID → 400 without stack traces");
  check(!badUuid.body.toLowerCase().includes("postgres") && !badUuid.body.includes("node_modules"), "Error body does not disclose internals");

  const badSig = await app.inject({ method: "POST", url: "/webhooks/whatsapp", headers: { "x-hub-signature-256": "sha256=deadbeef", "content-type": "application/json" }, payload: { object: "whatsapp_business_account", entry: [] } });
  check([401, 403, 503].includes(badSig.statusCode), `Invalid webhook signature is refused (got ${badSig.statusCode}, fail-closed)`);
  check(badSig.statusCode !== 200, "Forged webhook can never be accepted");

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) process.exitCode = 1;
} finally {
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [orgIds, userIds]);
  // customers references organizations without cascade: remove explicitly first.
  await admin.query("DELETE FROM customers WHERE organization_id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close();
  await pool.end();
  await admin.end();
}
