/**
 * RBAC adversarial matrix (DB-backed): every role against restricted
 * operations, plus header/tenant/session attacks. Expected values come from
 * the real backend matrix (src/rbac/permissions.ts), not from wishes.
 * Usage: npm run test:rbac
 *
 * Convention asserted:
 *  - restricted role  → exactly 403 (or 404 when resource concealment is the
 *    policy, e.g. cross-tenant ids)
 *  - permitted role   → never 403 (200/201/204 or a validation 400 both prove
 *    authorization passed; the specific business error is asserted separately)
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const orgIds: string[] = [];
const userIds: string[] = [];

function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

type Headers = Record<string, string>;
async function register(label: string) {
  const email = `rbac-${label}-${stamp}@rbac.test`;
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `RBAC ${label} ${stamp}`, fullName: `RBAC ${label}`, email, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  orgIds.push(body.memberships[0].organizationId);
  userIds.push(body.user.id);
  return { email, userId: body.user.id as string, homeOrgId: body.memberships[0].organizationId as string };
}
async function login(email: string, orgId: string): Promise<Headers> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 200, res.body);
  return { authorization: `Bearer ${res.json().accessToken}`, "x-org-id": orgId };
}
async function memberOf(orgId: string, role: string, label: string): Promise<Headers> {
  const user = await register(`${label}-${role}`);
  await admin.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [orgId, user.userId, role]);
  return login(user.email, orgId);
}

const expectStatus = async (label: string, headers: Headers, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload: unknown, expected: number | number[]): Promise<void> => {
  const res = await app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
  const allowed = Array.isArray(expected) ? expected : [expected];
  check(allowed.includes(res.statusCode), `${label} → ${res.statusCode} (expected ${allowed.join("/")})`);
};

try {
  await app.ready();
  const owner = await register("owner");
  const ownerHeaders = await login(owner.email, owner.homeOrgId);
  const orgId = owner.homeOrgId;
  const roles: Record<string, Headers> = {
    owner: ownerHeaders,
    admin: await memberOf(orgId, "admin", "m"),
    manager: await memberOf(orgId, "manager", "m"),
    agent: await memberOf(orgId, "agent", "m"),
    viewer: await memberOf(orgId, "viewer", "m"),
  };
  const other = await register("other");
  const otherHeaders = await login(other.email, other.homeOrgId);

  const restricted: Array<[string, "GET" | "POST" | "PUT" | "PATCH" | "DELETE", string, unknown]> = [
    ["member invite", "POST", "/api/v1/members", { email: `nobody-${stamp}@rbac.test`, role: "agent" }],
    ["AI settings write", "PUT", "/api/v1/ai/config", { temperature: 0.3 }],
    ["campaign create", "POST", "/api/v1/campaigns", { name: `RBAC campaign ${stamp}` }],
    ["API key create", "POST", "/api/v1/api-keys", { name: `rbac-${stamp}`, scopes: ["campaigns:read"] }],
    ["approval create", "POST", "/api/v1/approvals", { actionType: "conversation.reply", riskLevel: "low", title: "RBAC test" }],
    ["integration manage", "PUT", "/api/v1/ads/configuration/ga4", {}],
  ];
  const expectations: Record<string, string[]> = {
    "member invite": ["owner", "admin"],
    "AI settings write": ["owner", "admin"],
    "campaign create": ["owner", "admin", "manager"],
    "API key create": ["owner", "admin"],
    "approval create": ["owner", "admin", "manager"],
    "integration manage": ["owner", "admin"],
  };
  for (const [label, method, url, payload] of restricted) {
    for (const role of ["owner", "admin", "manager", "agent", "viewer"]) {
      const permitted = expectations[label]!.includes(role);
      const res = await app.inject({ method, url, headers: roles[role]!, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }) });
      if (permitted) check(res.statusCode !== 403, `${role} is permitted: ${label} (got ${res.statusCode}, not 403)`);
      else check(res.statusCode === 403, `${role} is refused: ${label} (got ${res.statusCode}, expected 403)`);
    }
  }

  // Role-specific extras against the real matrix.
  await expectStatus("manager cannot read integrations config", roles.manager!, "GET", "/api/v1/ads/configuration", undefined, 403);
  await expectStatus("admin can read integrations config", roles.admin!, "GET", "/api/v1/ads/configuration", undefined, [200]);
  await expectStatus("viewer cannot create orders", roles.viewer!, "POST", "/api/v1/orders", { items: [{ name: "x", unitPriceCents: 1, quantity: 1 }] }, 403);
  await expectStatus("agent can create customers", roles.agent!, "POST", "/api/v1/customers", { name: `Agent customer ${stamp}` }, 201);

  // Owner-only automation policy (manager has approval:manage but not approval:policy).
  await expectStatus("owner writes automation policy", roles.owner!, "PUT", "/api/v1/automation/policy", { autoSendBroadcasts: false }, 200);
  await expectStatus("manager cannot write automation policy", roles.manager!, "PUT", "/api/v1/automation/policy", { autoSendBroadcasts: true }, 403);

  // Customer deletion matrix (customer:delete: owner/admin/manager).
  for (const [role, expected] of [["manager", 204], ["agent", 403], ["viewer", 403]] as const) {
    const created = await app.inject({ method: "POST", url: "/api/v1/customers", headers: ownerHeaders, payload: { name: `Del ${role} ${stamp}` } });
    assert.equal(created.statusCode, 201, created.body);
    await expectStatus(`${role} deletes a customer`, roles[role]!, "DELETE", `/api/v1/customers/${created.json().customer.id}`, undefined, expected);
  }

  // Approval execution matrix via a real governed request.
  const makeApproval = async (title: string) => {
    const content = await app.inject({ method: "POST", url: "/api/v1/content", headers: ownerHeaders, payload: { channel: "facebook", title, body: "Body" } });
    assert.equal(content.statusCode, 201, content.body);
    const pub = await app.inject({ method: "POST", url: `/api/v1/content/${content.json().item.id}/publish`, headers: ownerHeaders, payload: { mode: "publish_now" } });
    assert.equal(pub.statusCode, 200, pub.body);
    return pub.json().approval.id as string;
  };
  const approvalForManager = await makeApproval(`Manager decides ${stamp}`);
  await expectStatus("agent cannot decide an approval", roles.agent!, "POST", `/api/v1/approvals/${approvalForManager}/approve`, {}, 403);
  await expectStatus("viewer cannot reject an approval", roles.viewer!, "POST", `/api/v1/approvals/${approvalForManager}/reject`, {}, 403);
  await expectStatus("manager (non-requester) can decide", roles.manager!, "POST", `/api/v1/approvals/${approvalForManager}/approve`, {}, 200);
  const approvalForCrossTenant = await makeApproval(`Cross tenant ${stamp}`);
  await expectStatus("another tenant cannot decide this approval", otherHeaders, "POST", `/api/v1/approvals/${approvalForCrossTenant}/approve`, {}, 404);

  // Header and tenant attacks.
  await expectStatus("missing X-Org-Id", { authorization: ownerHeaders.authorization! }, "GET", "/api/v1/customers", undefined, 403);
  await expectStatus("forged X-Org-Id", { authorization: ownerHeaders.authorization!, "x-org-id": other.homeOrgId }, "GET", "/api/v1/customers", undefined, 403);
  await expectStatus("unauthenticated", {}, "GET", "/api/v1/customers", undefined, 401);
  const foreignCustomer = await app.inject({ method: "POST", url: "/api/v1/customers", headers: ownerHeaders, payload: { name: `Foreign ${stamp}` } });
  await expectStatus("cross-tenant customer id", otherHeaders, "GET", `/api/v1/customers/${foreignCustomer.json().customer.id}`, undefined, 404);

  // Expired and revoked sessions.
  const expired = await memberOf(orgId, "admin", "exp");
  const expiredMe = await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { authorization: expired.authorization! } });
  assert.equal(expiredMe.statusCode, 200, expiredMe.body);
  // /auth/me returns a flat body: { id, fullName, email, memberships }.
  const expiredUserId = expiredMe.json().id as string;
  await admin.query(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = $1`, [expiredUserId]);
  await expectStatus("expired session", expired, "GET", "/api/v1/customers", undefined, 401);
  const revoked = await memberOf(orgId, "admin", "rev");
  const revokedUserId = (await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { authorization: revoked.authorization! } })).json().id as string;
  await admin.query(`UPDATE sessions SET revoked_at = now() WHERE user_id = $1`, [revokedUserId]);
  await expectStatus("revoked session", revoked, "GET", "/api/v1/customers", undefined, 401);

  // Role change during an active session is enforced on the next request.
  const changing = await memberOf(orgId, "manager", "chg");
  await expectStatus("manager creates a campaign before demotion", changing, "POST", "/api/v1/campaigns", { name: `Before ${stamp}` }, 201);
  const changingUserId = (await app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { authorization: changing.authorization! } })).json().id as string;
  await admin.query(`UPDATE memberships SET role='viewer' WHERE organization_id=$1 AND user_id=$2`, [orgId, changingUserId]);
  await expectStatus("demoted role loses permission immediately (same token)", changing, "POST", "/api/v1/campaigns", { name: `After ${stamp}` }, 403);

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [orgIds, userIds]);
  await admin.query("DELETE FROM customers WHERE organization_id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close();
  await pool.end();
  await admin.end();
}
