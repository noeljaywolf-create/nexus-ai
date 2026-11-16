/**
 * Sessions, RBAC, audit, and rate-limit tests.
 * Usage: npm run test:auth-rbac
 *
 * Extra members (agent/viewer) are inserted via SQL because the
 * member-invitation API is the NEXT milestone. In production those
 * rows only appear through an authorized invite flow.
 */
import { randomUUID } from "node:crypto";
import { buildApp } from "../src/app.js";
import { pool, withTenantTransaction } from "../src/db.js";
import { hashPassword } from "../src/utils/password.js";
import pg from "pg";

/**
 * Admin pool uses the OWNER role, which bypasses RLS. The test harness
 * needs to read audit rows and clean up rows that RLS intentionally hides
 * from the application role. The application itself never gets this.
 */
const adminPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string): void {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}`);
  }
}

const app = buildApp();
await app.ready();

console.log("Sessions / RBAC / Audit / Rate-limit tests\n");

// ---------------------------------------------------------------------------
// Setup: one org (owner) + agent + viewer members via test-only SQL
// ---------------------------------------------------------------------------
const stamp = Date.now();
const ownerReg = await app.inject({
  method: "POST",
  url: "/api/v1/auth/register",
  payload: {
    organizationName: `RBAC Org ${stamp}`,
    fullName: "Owner User",
    email: `owner-${stamp}@rbac.test`,
    password: "TestPassword123!",
  },
});
assert(ownerReg.statusCode === 201, "Owner registers successfully");
const owner = ownerReg.json() as {
  accessToken: string;
  refreshToken: string;
  memberships: { organizationId: string }[];
};
const orgId = owner.memberships[0]!.organizationId;

async function insertMember(role: string, email: string) {
  const userId = randomUUID();
  await pool.query(
    `INSERT INTO users (id, full_name, email, password_hash)
     VALUES ($1, $2, $3, $4)`,
    [userId, `${role} User`, email, hashPassword("TestPassword123!")],
  );
  // memberships has RLS: set tenant context so WITH CHECK passes.
  await withTenantTransaction(orgId, userId, async (client) => {
    await client.query(
      `INSERT INTO memberships (organization_id, user_id, role)
       VALUES ($1, $2, $3)`,
      [orgId, userId, role],
    );
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email, password: "TestPassword123!" },
  });
  if (login.statusCode !== 200) {
    throw new Error(`Login failed for ${role}: ${login.body}`);
  }
  return login.json() as { accessToken: string; refreshToken: string };
}

const agent = await insertMember("agent", `agent-${stamp}@rbac.test`);
const viewer = await insertMember("viewer", `viewer-${stamp}@rbac.test`);
assert(true, "Agent and viewer members created");

const agentHeaders = {
  authorization: `Bearer ${agent.accessToken}`,
  "x-org-id": orgId,
};
const viewerHeaders = {
  authorization: `Bearer ${viewer.accessToken}`,
  "x-org-id": orgId,
};
const ownerHeaders = {
  authorization: `Bearer ${owner.accessToken}`,
  "x-org-id": orgId,
};

// ---------------------------------------------------------------------------
// RBAC
// ---------------------------------------------------------------------------
const viewerCreate = await app.inject({
  method: "POST",
  url: "/api/v1/customers",
  headers: viewerHeaders,
  payload: { name: "Should Fail" },
});
assert(viewerCreate.statusCode === 403, "Viewer cannot create customer (403)");

const agentCreate = await app.inject({
  method: "POST",
  url: "/api/v1/customers",
  headers: agentHeaders,
  payload: { name: "Agent Customer" },
});
assert(agentCreate.statusCode === 201, "Agent can create customer (201)");
const agentCustomerId = (
  agentCreate.json() as { customer: { id: string } }
).customer.id;

const agentDelete = await app.inject({
  method: "DELETE",
  url: `/api/v1/customers/${agentCustomerId}`,
  headers: agentHeaders,
});
assert(agentDelete.statusCode === 403, "Agent cannot delete customer (403)");

const ownerDelete = await app.inject({
  method: "DELETE",
  url: `/api/v1/customers/${agentCustomerId}`,
  headers: ownerHeaders,
});
assert(ownerDelete.statusCode === 204, "Owner can delete customer (204)");

const viewerList = await app.inject({
  method: "GET",
  url: "/api/v1/customers",
  headers: viewerHeaders,
});
assert(viewerList.statusCode === 200, "Viewer can list customers (read-only)");

// ---------------------------------------------------------------------------
// Audit trail
// ---------------------------------------------------------------------------
const auditRows = await adminPool.query(
  `SELECT action, resource_type FROM audit_events
   WHERE organization_id = $1
   ORDER BY created_at`,
  [orgId],
);
const actions = auditRows.rows.map((r) => r.action as string);
assert(actions.includes("auth.register"), "Audit: auth.register recorded");
assert(
  actions.includes("customer.created"),
  "Audit: customer.created recorded",
);
assert(
  actions.includes("customer.deleted"),
  "Audit: customer.deleted recorded",
);

// ---------------------------------------------------------------------------
// Sessions: refresh rotation + logout revocation
// ---------------------------------------------------------------------------
const refreshed = await app.inject({
  method: "POST",
  url: "/api/v1/auth/refresh",
  payload: { refreshToken: owner.refreshToken },
});
assert(refreshed.statusCode === 200, "Refresh token rotates successfully");
const rotated = refreshed.json() as { refreshToken: string; accessToken: string };

// Old refresh token must now be dead (rotation).
const oldRefresh = await app.inject({
  method: "POST",
  url: "/api/v1/auth/refresh",
  payload: { refreshToken: owner.refreshToken },
});
assert(oldRefresh.statusCode === 401, "Old refresh token rejected after rotation");

// Logout with the NEW refresh token.
const logout = await app.inject({
  method: "POST",
  url: "/api/v1/auth/logout",
  payload: { refreshToken: rotated.refreshToken },
});
assert(logout.statusCode === 200, "Logout succeeds");

const afterLogout = await app.inject({
  method: "POST",
  url: "/api/v1/auth/refresh",
  payload: { refreshToken: rotated.refreshToken },
});
assert(afterLogout.statusCode === 401, "Refresh after logout rejected (revoked)");

// ---------------------------------------------------------------------------
// Change password revokes OTHER sessions, keeps the current one alive
// ---------------------------------------------------------------------------
// Log in a SECOND time as the same agent -> a second session.
const agentSecondLogin = await app.inject({
  method: "POST",
  url: "/api/v1/auth/login",
  payload: {
    email: `agent-${stamp}@rbac.test`,
    password: "TestPassword123!",
  },
});
const secondSession = agentSecondLogin.json() as { refreshToken: string };

const changePw = await app.inject({
  method: "POST",
  url: "/api/v1/auth/change-password",
  headers: { authorization: `Bearer ${agent.accessToken}` },
  payload: { currentPassword: "TestPassword123!", newPassword: "NewPassword456!" },
});
assert(changePw.statusCode === 200, "Change password succeeds");

const otherSessionDead = await app.inject({
  method: "POST",
  url: "/api/v1/auth/refresh",
  payload: { refreshToken: secondSession.refreshToken },
});
assert(
  otherSessionDead.statusCode === 401,
  "Other sessions revoked after password change",
);

const currentSessionAlive = await app.inject({
  method: "POST",
  url: "/api/v1/auth/refresh",
  payload: { refreshToken: agent.refreshToken },
});
assert(
  currentSessionAlive.statusCode === 200,
  "Session used for the password change stays valid",
);

// ---------------------------------------------------------------------------
// Password reset (dev token flow)
// ---------------------------------------------------------------------------
const forgot = await app.inject({
  method: "POST",
  url: "/api/v1/auth/forgot-password",
  payload: { email: `viewer-${stamp}@rbac.test` },
});
assert(forgot.statusCode === 200, "Forgot-password always returns 200");
const { devResetToken } = forgot.json() as { devResetToken?: string };
assert(Boolean(devResetToken), "Dev mode returns reset token");

const reset = await app.inject({
  method: "POST",
  url: "/api/v1/auth/reset-password",
  payload: { resetToken: devResetToken, newPassword: "ResetPassword789!" },
});
assert(reset.statusCode === 200, "Reset password with token succeeds");

const resetReuse = await app.inject({
  method: "POST",
  url: "/api/v1/auth/reset-password",
  payload: { resetToken: devResetToken, newPassword: "AnotherPass999!" },
});
assert(resetReuse.statusCode === 400, "Reset token is single-use (400 on reuse)");

// ---------------------------------------------------------------------------
// Rate limit on /auth/login (same IP via inject)
// ---------------------------------------------------------------------------
let saw429 = false;
for (let i = 0; i < 25; i += 1) {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/login",
    payload: { email: `nobody-${i}@example.com`, password: "WrongPassword1!" },
  });
  if (res.statusCode === 429) {
    saw429 = true;
    break;
  }
}
assert(saw429, "Login rate limiter returns 429 after burst");

// ---------------------------------------------------------------------------
// Cleanup (admin pool: bypasses RLS so every row is actually removed)
// ---------------------------------------------------------------------------
await adminPool.query(
  `DELETE FROM audit_events
   WHERE organization_id = $1
      OR actor_user_id IN (
        SELECT id FROM users WHERE email LIKE '%@rbac.test'
      )`,
  [orgId],
);
await adminPool.query(
  `DELETE FROM password_reset_tokens WHERE user_id IN (
     SELECT id FROM users WHERE email LIKE '%@rbac.test'
   )`,
);
await adminPool.query(
  `DELETE FROM sessions WHERE user_id IN (
     SELECT id FROM users WHERE email LIKE '%@rbac.test'
   )`,
);
await adminPool.query(
  `DELETE FROM memberships WHERE user_id IN (
     SELECT id FROM users WHERE email LIKE '%@rbac.test'
   )`,
);
await adminPool.query(`DELETE FROM customers WHERE organization_id = $1`, [orgId]);
await adminPool.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
await adminPool.query(`DELETE FROM users WHERE email LIKE '%@rbac.test'`);
await adminPool.end();

await app.close();
await pool.end();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
