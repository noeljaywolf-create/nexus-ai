/**
 * Cross-tenant isolation test.
 * Usage: npm run test:tenant-isolation
 *
 * Starts the API in-process, creates TWO organizations, puts a customer
 * in org A, and verifies that org B cannot see or touch it.
 */
import { randomUUID } from "node:crypto";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";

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

async function registerOrg(suffix: string) {
  const stamp = Date.now();
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      organizationName: `Org ${suffix} ${stamp}`,
      fullName: `User ${suffix}`,
      email: `${suffix}-${stamp}@test.local`,
      password: "TestPassword123!",
    },
  });
  if (res.statusCode !== 201) {
    throw new Error(`Register failed: ${res.statusCode} ${res.body}`);
  }
  return res.json() as {
    accessToken: string;
    memberships: { organizationId: string }[];
  };
}

async function createCustomer(
  token: string,
  orgId: string,
  name: string,
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/customers",
    headers: {
      authorization: `Bearer ${token}`,
      "x-org-id": orgId,
    },
    payload: { name },
  });
}

const app = buildApp();
await app.ready();

console.log("Cross-tenant isolation tests\n");

// --- Setup: two independent organizations -------------------------------
const orgA = await registerOrg("alpha");
const orgB = await registerOrg("beta");
const orgAId = orgA.memberships[0]!.organizationId;
const orgBId = orgB.memberships[0]!.organizationId;

const created = await createCustomer(orgA.accessToken, orgAId, "Secret Customer A");
assert(created.statusCode === 201, "Org A can create its own customer");
const secretCustomerId = (created.json() as { customer: { id: string } }).customer.id;

// --- Org B must NOT see org A's customer --------------------------------
const listB = await app.inject({
  method: "GET",
  url: "/api/v1/customers",
  headers: {
    authorization: `Bearer ${orgB.accessToken}`,
    "x-org-id": orgBId,
  },
});
assert(listB.statusCode === 200, "Org B list request succeeds");
const listBBody = listB.json() as { customers: { id: string }[] };
assert(
  listBBody.customers.every((c) => c.id !== secretCustomerId),
  "Org B list does not contain Org A's customer",
);

const getB = await app.inject({
  method: "GET",
  url: `/api/v1/customers/${secretCustomerId}`,
  headers: {
    authorization: `Bearer ${orgB.accessToken}`,
    "x-org-id": orgBId,
  },
});
assert(getB.statusCode === 404, "Org B GET of Org A's customer returns 404");

const patchB = await app.inject({
  method: "PATCH",
  url: `/api/v1/customers/${secretCustomerId}`,
  headers: {
    authorization: `Bearer ${orgB.accessToken}`,
    "x-org-id": orgBId,
  },
  payload: { name: "Hijacked" },
});
assert(patchB.statusCode === 404, "Org B PATCH of Org A's customer returns 404");

const deleteB = await app.inject({
  method: "DELETE",
  url: `/api/v1/customers/${secretCustomerId}`,
  headers: {
    authorization: `Bearer ${orgB.accessToken}`,
    "x-org-id": orgBId,
  },
});
assert(deleteB.statusCode === 404, "Org B DELETE of Org A's customer returns 404");

// --- Org A still owns its customer --------------------------------------
const getA = await app.inject({
  method: "GET",
  url: `/api/v1/customers/${secretCustomerId}`,
  headers: {
    authorization: `Bearer ${orgA.accessToken}`,
    "x-org-id": orgAId,
  },
});
assert(getA.statusCode === 200, "Org A can still read its own customer");

// --- Forged X-Org-Id without membership is rejected ---------------------
const forged = await app.inject({
  method: "GET",
  url: "/api/v1/customers",
  headers: {
    authorization: `Bearer ${orgB.accessToken}`,
    "x-org-id": orgAId, // org B's token claiming org A's id
  },
});
assert(forged.statusCode === 403, "Using another org's id without membership returns 403");

// --- No token is rejected -----------------------------------------------
const noAuth = await app.inject({
  method: "GET",
  url: "/api/v1/customers",
});
assert(noAuth.statusCode === 401, "Request without token returns 401");

// --- Cleanup test rows --------------------------------------------------
// Cleanup runs as the table owner (DATABASE_URL), which bypasses RLS.
// The app pool (nexus_app) could not delete these rows without tenant context.
const { default: pg } = await import("pg");
const adminPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});
await adminPool.query("DELETE FROM customers WHERE organization_id = $1", [orgAId]);
// Audit rows must be removed BEFORE the users are deleted, otherwise
// actor_user_id is set to NULL and pre-tenant rows become orphans.
await adminPool.query(
  `DELETE FROM audit_events
   WHERE organization_id IN ($1, $2)
      OR actor_user_id IN (
        SELECT id FROM users WHERE email LIKE '%@test.local'
      )`,
  [orgAId, orgBId],
);
// FK order: memberships reference both users and organizations.
await adminPool.query(
  `DELETE FROM memberships m
   USING users u
   WHERE m.user_id = u.id AND u.email LIKE '%@test.local'`,
);
await adminPool.query(
  "DELETE FROM organizations WHERE id = $1 OR id = $2",
  [orgAId, orgBId],
);
await adminPool.query(
  "DELETE FROM users WHERE email LIKE '%@test.local' AND full_name LIKE 'User %'",
);
await adminPool.end();

await app.close();
await pool.end();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
