/**
 * Approval integrity regression tests (DB-backed).
 * Usage: npm run test:approval-integrity
 *
 * Proves an approval is bound to its exact payload, tenant and policy version:
 *  - policy change between approval and execution → execution refused
 *  - payload modified in the database after approval → execution refused
 *  - fresh request under the new policy executes exactly once
 *  - a second execution of the same approval is impossible
 *  - refusal is audited and the request ends in a terminal state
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

try {
  await app.ready();
  const reg = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Integrity ${stamp}`, fullName: "Integrity Owner", email: `integrity-${stamp}@integrity.test`, password: "TestPassword123!" } });
  assert.equal(reg.statusCode, 201, reg.body);
  const body = reg.json();
  const orgId = body.memberships[0].organizationId as string;
  const userId = body.user.id as string;
  orgIds.push(orgId);
  userIds.push(userId);
  const headers = { authorization: `Bearer ${body.accessToken}`, "x-org-id": orgId };

  const makeApproval = async (title: string) => {
    const content = await app.inject({ method: "POST", url: "/api/v1/content", headers, payload: { channel: "facebook", title, body: "Body" } });
    assert.equal(content.statusCode, 201, content.body);
    const pub = await app.inject({ method: "POST", url: `/api/v1/content/${content.json().item.id}/publish`, headers, payload: { mode: "publish_now" } });
    assert.equal(pub.statusCode, 200, pub.body);
    return pub.json().approval.id as string;
  };

  // --- 1. policy change between approval and execution ---
  const staleId = await makeApproval(`Stale ${stamp}`);
  const before = await admin.query("SELECT payload_sha256, policy_version FROM approval_requests WHERE id=$1", [staleId]);
  check(Boolean(before.rows[0].payload_sha256), "New approvals store an immutable payload hash");
  check(before.rows[0].policy_version === null, "With no policy row yet, the stored policy version is NULL (meaning: none existed)");
  const policy = await app.inject({ method: "PUT", url: "/api/v1/automation/policy", headers, payload: { autoSendBroadcasts: true } });
  assert.equal(policy.statusCode, 200, policy.body);
  const staleApprove = await app.inject({ method: "POST", url: `/api/v1/approvals/${staleId}/approve`, headers, payload: {} });
  check(staleApprove.statusCode === 400, "Approving after a policy change is refused at execution (stale approval)");
  const staleRow = await admin.query("SELECT status, result FROM approval_requests WHERE id=$1", [staleId]);
  check(staleRow.rows[0].status === "failed" && String(staleRow.rows[0].result?.error).includes("policy"), "Stale approval ends failed with the policy reason recorded");
  const refusalAudit = await admin.query("SELECT count(*)::int AS n FROM audit_events WHERE organization_id=$1 AND action='approval.execution_refused'", [orgId]);
  check(refusalAudit.rows[0].n >= 1, "Execution refusal is audited");

  // --- 2. payload modification after approval ---
  const tamperedId = await makeApproval(`Tampered ${stamp}`);
  await admin.query(`UPDATE approval_requests SET payload = jsonb_set(payload, '{mode}', '"schedule"') WHERE id=$1`, [tamperedId]);
  const tamperedApprove = await app.inject({ method: "POST", url: `/api/v1/approvals/${tamperedId}/approve`, headers, payload: {} });
  check(tamperedApprove.statusCode === 400, "Approving after payload modification is refused");
  const tamperedRow = await admin.query("SELECT status, result FROM approval_requests WHERE id=$1", [tamperedId]);
  check(tamperedRow.rows[0].status === "failed" && String(tamperedRow.rows[0].result?.error).includes("payload"), "Tampered approval ends failed with the payload reason recorded");

  // --- 3. fresh request under current policy executes exactly once ---
  const freshId = await makeApproval(`Fresh ${stamp}`);
  const freshRow = await admin.query("SELECT policy_version FROM approval_requests WHERE id=$1", [freshId]);
  check(Boolean(freshRow.rows[0].policy_version), "Once a policy exists, new approvals record its version");
  const approve = await app.inject({ method: "POST", url: `/api/v1/approvals/${freshId}/approve`, headers, payload: {} });
  assert.equal(approve.statusCode, 200, approve.body);
  check(approve.json().request.status === "executed", "Fresh approval executes under the current policy");
  const again = await app.inject({ method: "POST", url: `/api/v1/approvals/${freshId}/execute`, headers, payload: {} });
  const storedResult = await admin.query("SELECT result FROM approval_requests WHERE id=$1", [freshId]);
  check(again.statusCode === 200 && JSON.stringify(again.json().result) === JSON.stringify(storedResult.rows[0].result), "A second /execute returns the stored result (no re-execution)");
  const publishAudits = await admin.query("SELECT count(*)::int AS n FROM audit_events WHERE organization_id=$1 AND action IN ('content.publish_recorded_log','content.scheduled')", [orgId]);
  check(publishAudits.rows[0].n === 1, "The underlying action ran exactly once (single audit record)");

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
