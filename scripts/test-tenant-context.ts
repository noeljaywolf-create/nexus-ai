/**
 * Tenant-context hygiene regression tests.
 * Usage: npm run test:tenant-context
 *
 * These tests cover a real production bug found during Milestone 2:
 * after a tenant transaction commits, PostgreSQL leaves the custom GUC
 * 'app.current_org_id' DEFINED but EMPTY (""). Casting ""::uuid threw
 * "invalid input syntax for type uuid" on any later query that ran
 * outside a tenant transaction on the same pooled connection.
 */
import { buildApp } from "../src/app.js";
import { pool, withTenantTransaction } from "../src/db.js";
import pg from "pg";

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

const adminPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});

const app = buildApp();
await app.ready();

console.log("Tenant-context hygiene tests\n");

const stamp = Date.now();

// ---------------------------------------------------------------------------
// Setup: two orgs with one customer each
// ---------------------------------------------------------------------------
async function makeOrg(name: string) {
  const res = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      organizationName: name,
      fullName: "Ctx User",
      email: `ctx-${name}-${stamp}@ctx.test`,
      password: "TestPassword123!",
    },
  });
  const body = res.json() as {
    accessToken: string;
    user: { id: string };
    memberships: { organizationId: string }[];
  };
  if (!body?.memberships) {
    throw new Error(
      `register failed for ${name}: ${res.statusCode} ${res.body.slice(0, 300)}`,
    );
  }
  return {
    token: body.accessToken,
    userId: body.user.id,
    orgId: body.memberships[0]!.organizationId,
  };
}

const orgA = await makeOrg("org-a");
const orgB = await makeOrg("org-b");

for (const org of [orgA, orgB]) {
  await withTenantTransaction(org.orgId, "00000000-0000-0000-0000-000000000001", async (client) => {
    await client.query(
      `INSERT INTO customers (organization_id, name) VALUES ($1, $2)`,
      [org.orgId, `Customer of ${org.orgId.slice(0, 8)}`],
    );
  });
}
assert(true, "Two organizations created with one customer each");

// ---------------------------------------------------------------------------
// TEST 1: a query with NO tenant context must not crash on ""::uuid
// ---------------------------------------------------------------------------
let noCrash = true;
let errorMessage = "";
try {
  await pool.query(
    `INSERT INTO audit_events (organization_id, actor_user_id, action, metadata)
     VALUES (NULL, NULL, 'ctx.probe', '{}')`,
  );
} catch (e) {
  noCrash = false;
  errorMessage = (e as Error).message;
}
assert(
  noCrash,
  `Audit insert outside tenant context does not throw${
    errorMessage ? ` (got: ${errorMessage})` : ""
  }`,
);

// ---------------------------------------------------------------------------
// TEST 2: with no tenant context, tenant rows are invisible (zero rows)
// ---------------------------------------------------------------------------
const outsideContext = await pool.query(
  "SELECT count(*)::int AS c FROM customers",
);
assert(
  outsideContext.rows[0].c === 0,
  "No tenant context means zero visible customer rows (RLS denies all)",
);

// ---------------------------------------------------------------------------
// TEST 3: tenant context does not leak between transactions
// ---------------------------------------------------------------------------
const seenByA = await withTenantTransaction(orgA.orgId, "00000000-0000-0000-0000-000000000001", async (client) => {
  const r = await client.query("SELECT organization_id FROM customers");
  return new Set(r.rows.map((x) => x.organization_id as string));
});
assert(
  seenByA.size === 1 && seenByA.has(orgA.orgId),
  "Org A transaction sees only org A rows",
);

const seenByB = await withTenantTransaction(orgB.orgId, "00000000-0000-0000-0000-000000000001", async (client) => {
  const r = await client.query("SELECT organization_id FROM customers");
  return new Set(r.rows.map((x) => x.organization_id as string));
});
assert(
  seenByB.size === 1 && seenByB.has(orgB.orgId),
  "Org B transaction sees only org B rows (no leak from org A)",
);

// ---------------------------------------------------------------------------
// TEST 4: after a tenant transaction, the pooled connection is clean again
// ---------------------------------------------------------------------------
let cleanAfter = true;
let cleanMsg = "";
try {
  await pool.query(
    `INSERT INTO audit_events (organization_id, actor_user_id, action, metadata)
     VALUES (NULL, NULL, 'ctx.probe2', '{}')`,
  );
} catch (e) {
  cleanAfter = false;
  cleanMsg = (e as Error).message;
}
assert(
  cleanAfter,
  `Pooled connection is reusable after a tenant transaction${
    cleanMsg ? ` (got: ${cleanMsg})` : ""
  }`,
);

// ---------------------------------------------------------------------------
// TEST 5: an empty tenant context is rejected, not silently permissive
// ---------------------------------------------------------------------------
let emptyRejected = false;
try {
  await withTenantTransaction("", "00000000-0000-0000-0000-000000000001", async (client) => {
    const r = await client.query("SELECT count(*)::int AS c FROM customers");
    emptyRejected = (r.rows[0].c as number) === 0;
  });
} catch {
  emptyRejected = true;
}
assert(emptyRejected, "Empty tenant context yields zero rows (never all rows)");

// ---------------------------------------------------------------------------
// Cleanup
// ---------------------------------------------------------------------------
await adminPool.query(
  `DELETE FROM customers WHERE organization_id IN ($1, $2)`,
  [orgA.orgId, orgB.orgId],
);
// The deliberate no-context probes write rows with NULL actor and NULL
// organization, so they can only be identified by their action name.
await adminPool.query(
  `DELETE FROM audit_events WHERE action IN ('ctx.probe', 'ctx.probe2')`,
);
// Pre-tenant audit rows (organization_id IS NULL) must be removed BEFORE
// the users are deleted, otherwise actor_user_id is set to NULL and they
// become unidentifiable orphans.
await adminPool.query(
  `DELETE FROM audit_events
   WHERE actor_user_id IN ($1, $2)
      OR organization_id IN ($3, $4)`,
  [orgA.userId, orgB.userId, orgA.orgId, orgB.orgId],
);
await adminPool.query(
  `DELETE FROM memberships WHERE user_id IN (
     SELECT id FROM users WHERE email LIKE '%@ctx.test'
   )`,
);
await adminPool.query(
  `DELETE FROM sessions WHERE user_id IN (
     SELECT id FROM users WHERE email LIKE '%@ctx.test'
   )`,
);
await adminPool.query(
  `DELETE FROM organizations WHERE id IN ($1, $2)`,
  [orgA.orgId, orgB.orgId],
);
await adminPool.query(`DELETE FROM users WHERE email LIKE '%@ctx.test'`);
await adminPool.end();

await app.close();
await pool.end();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
