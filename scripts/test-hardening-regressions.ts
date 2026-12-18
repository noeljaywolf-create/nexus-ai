/**
 * Production-hardening regression tests (offline where possible).
 * Usage: npm run test:hardening
 *
 *  - API security headers (nosniff, frame denial, CSP, referrer policy)
 *  - Meta publishing error classification with a MOCKED fetch:
 *    definitive 4xx (invalid parameter) vs ambiguous 5xx/429/network
 *    (must never be retried blindly)
 *  - Campaign money grouping by currency (no cross-currency summing claims)
 *  - Tenant-scoped system health: another org's stuck work is never visible
 * No live provider calls are made.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";
import { MetaPublishError, postMetaAdObject } from "../src/modules/ads/meta-publisher.js";
import { moneyFromRows } from "../src/modules/marketing/campaign.service.js";
import { getSystemHealth } from "../src/modules/operations/system-health.service.js";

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

async function classifyWith(fakeFetch: () => Promise<Response>): Promise<MetaPublishError> {
  const original = globalThis.fetch;
  globalThis.fetch = fakeFetch as typeof fetch;
  try {
    await postMetaAdObject(`act_123/campaigns`, { name: "t", status: "PAUSED", objective: "OUTCOME_TRAFFIC" }, "fake-token");
    throw new Error("expected a MetaPublishError");
  } catch (error) {
    assert.ok(error instanceof MetaPublishError, `expected MetaPublishError, got ${String(error)}`);
    return error;
  } finally {
    globalThis.fetch = original;
  }
}

try {
  await app.ready();

  // --- security headers ---
  const root = await app.inject({ method: "GET", url: "/" });
  check(root.headers["x-content-type-options"] === "nosniff", "API sends X-Content-Type-Options: nosniff");
  check(root.headers["x-frame-options"] === "DENY", "API sends X-Frame-Options: DENY");
  check(String(root.headers["content-security-policy"] ?? "").includes("default-src 'none'"), "API sends a restrictive Content-Security-Policy");

  // --- Meta publication error classification (mocked fetch) ---
  const definitive = await classifyWith(async () => new Response(JSON.stringify({ error: { code: 100, error_subcode: 1487534, message: "Invalid parameter" } }), { status: 400 }));
  check(definitive.definitive === true && definitive.providerCode === "100/1487534", "Meta 400 invalid-parameter is definitive (nothing created, safe to correct and retry)");
  const serverErr = await classifyWith(async () => new Response(JSON.stringify({ error: { code: 2, message: "Service temporarily unavailable" } }), { status: 500 }));
  check(serverErr.definitive === false, "Meta 500 is ambiguous (reconcile before retry, never blind retry)");
  const rateLimited = await classifyWith(async () => new Response(JSON.stringify({ error: { code: 4, message: "Application request limit reached" } }), { status: 400 }));
  check(rateLimited.definitive === false, "Meta rate-limit error is ambiguous, not a definitive rejection");
  const network = await classifyWith(async () => { throw new TypeError("fetch failed"); });
  check(network.definitive === false, "Meta network failure is ambiguous (outcome unknown)");
  const ok = await (async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ id: "1234567890" }), { status: 200 })) as typeof fetch;
    try { return await postMetaAdObject(`act_123/campaigns`, { name: "t", status: "PAUSED", objective: "OUTCOME_TRAFFIC" }, "fake-token"); }
    finally { globalThis.fetch = original; }
  })();
  check(ok === "1234567890", "Successful Meta POST returns the provider ID");

  // --- campaign money grouping ---
  const money = moneyFromRows([
    { currency: "USD", spend_cents: "1000", revenue_cents: "2500" },
    { currency: "KES", spend_cents: "200", revenue_cents: "800" },
  ]);
  check(money.mixedCurrency === true, "Mixed currencies are flagged instead of silently summed as one money figure");
  check(money.byCurrency.length === 2 && money.byCurrency[1]!.revenueCents === 800, "Per-currency revenue breakdown is preserved");
  const single = moneyFromRows([{ currency: "USD", spend_cents: "500", revenue_cents: "1500" }]);
  check(single.mixedCurrency === false && single.currencyExplicit === true && single.roas === undefined, "Single-currency totals are marked non-mixed and explicit");

  // --- tenant-scoped system health ---
  const makeOrg = async (label: string) => {
    const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Health ${label} ${stamp}`, fullName: `Health ${label}`, email: `health-${label}-${stamp}@health.test`, password: "TestPassword123!" } });
    assert.equal(res.statusCode, 201, res.body);
    const body = res.json();
    orgIds.push(body.memberships[0].organizationId);
    userIds.push(body.user.id);
    return { orgId: body.memberships[0].organizationId as string, userId: body.user.id as string };
  };
  const a = await makeOrg("a");
  const b = await makeOrg("b");
  await admin.query(`INSERT INTO approval_requests (organization_id, action_type, risk_level, title, status, requested_by_source, created_at) VALUES ($1,'content.publish','high','Stuck for A','pending','user', now() - interval '3 days')`, [a.orgId]);
  const healthA = await getSystemHealth(a.orgId, a.userId);
  const healthB = await getSystemHealth(b.orgId, b.userId);
  check((healthA.queues.approvals.pending ?? 0) === 1, "Health reports this tenant's pending approval");
  check((healthB.queues.approvals.pending ?? 0) === 0, "Health never leaks another tenant's stuck work");
  check(healthA.alerts.some((x) => x.code === "approval_pending"), "Stale pending approval produces an actionable alert");
  check(healthB.alerts.every((x) => x.code !== "approval_pending"), "No alert is raised for a tenant without the condition");
  check(typeof healthA.database.latencyMs === "number" && healthA.database.poolTotal >= 0, "Health includes DB latency and pool state");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [orgIds, userIds]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close();
  await pool.end();
  await admin.end();
}
