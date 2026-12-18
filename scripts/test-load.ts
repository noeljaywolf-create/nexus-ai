/**
 * Load test (real PostgreSQL, in-process inject).
 * Usage: npm run test:load
 *
 * Measures p50/p95/p99, throughput and error rate at increasing concurrency
 * for read and write endpoints. In-process inject measures application +
 * database latency (no network/tunnel), which is the part this codebase
 * controls. Results are printed as a markdown table for the load report.
 * Levels are bounded so the suite stays usable in development.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)]!;
}

async function runLevel(label: string, concurrency: number, total: number, call: () => Promise<number>): Promise<{ label: string; concurrency: number; n: number; p50: number; p95: number; p99: number; rps: number; errors: number }> {
  const latencies: number[] = [];
  let errors = 0;
  let issued = 0;
  const startedAt = Date.now();
  const worker = async () => {
    while (issued < total) {
      issued++;
      const t = Date.now();
      try {
        const status = await call();
        if (status >= 400) errors++;
      } catch { errors++; }
      latencies.push(Date.now() - t);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  const elapsed = (Date.now() - startedAt) / 1000;
  const sorted = latencies.sort((a, b) => a - b);
  const result = { label, concurrency, n: latencies.length, p50: percentile(sorted, 50), p95: percentile(sorted, 95), p99: percentile(sorted, 99), rps: Math.round(latencies.length / Math.max(elapsed, 0.001)), errors };
  console.log(`  ${label} c=${concurrency}: p50=${result.p50}ms p95=${result.p95}ms p99=${result.p99}ms rps=${result.rps} errors=${errors}/${result.n}`);
  return result;
}

let loadOrgId: string | undefined;
let loadUserId: string | undefined;
try {
  await app.ready();
  const reg = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Load ${stamp}`, fullName: "Load Owner", email: `load-${stamp}@load.test`, password: "TestPassword123!" } });
  assert.equal(reg.statusCode, 201, reg.body);
  const body = reg.json();
  const orgId = body.memberships[0].organizationId as string;
  const userId = body.user.id as string;
  loadOrgId = orgId;
  loadUserId = userId;
  const headers = { authorization: `Bearer ${body.accessToken}`, "x-org-id": orgId };
  for (let i = 0; i < 40; i++) {
    await app.inject({ method: "POST", url: "/api/v1/customers", headers, payload: { name: `Load customer ${i}`, email: `load-${i}-${stamp}@load.test` } });
  }

  const results: Array<Awaited<ReturnType<typeof runLevel>>> = [];
  // LOAD_LEVELS controls the ladder; above 100 concurrency one request per
  // worker is used so a workstation run stays bounded.
  const levels = (process.env.LOAD_LEVELS ?? "10,50,100").split(",").map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const requestsFor = (concurrency: number, base: number) => concurrency > 100 ? concurrency : Math.max(base, concurrency * (base === 30 ? 2 : 4));
  for (const concurrency of levels) {
    results.push(await runLevel("GET /customers", concurrency, requestsFor(concurrency, 60), async () => (await app.inject({ method: "GET", url: "/api/v1/customers?limit=20", headers })).statusCode));
    results.push(await runLevel("GET /operations/inbox-counts", concurrency, requestsFor(concurrency, 60), async () => (await app.inject({ method: "GET", url: "/api/v1/operations/inbox-counts", headers })).statusCode));
    results.push(await runLevel("POST /orders (write)", concurrency, requestsFor(concurrency, 30), async () => (await app.inject({ method: "POST", url: "/api/v1/orders", headers, payload: { status: "pending", currency: "USD", items: [{ name: "Load item", quantity: 1, unitPriceCents: 100 }] } })).statusCode));
  }
  const reads = results.filter((r) => r.label.startsWith("GET"));
  assert.ok(results.every((r) => r.errors === 0), "All endpoints have zero errors under load at every level");
  assert.ok(reads.filter((r) => r.concurrency <= 100).every((r) => r.p95 < 5_000), "Read p95 stays under a generous 5s ceiling up to 100 concurrency (higher levels are reported for bottleneck analysis)");
  const writes = results.filter((r) => r.label.startsWith("POST"));
  assert.ok(writes.every((r) => r.errors === 0), "Order writes have zero errors under load");

  console.log("\n| Endpoint | Concurrency | Requests | p50 | p95 | p99 | RPS | Errors |");
  console.log("|---|---|---|---|---|---|---|---|");
  for (const r of results) console.log(`| ${r.label} | ${r.concurrency} | ${r.n} | ${r.p50}ms | ${r.p95}ms | ${r.p99}ms | ${r.rps} | ${r.errors} |`);
  console.log(`\n${results.length} levels completed, 0 failed`);
} finally {
  if (loadOrgId && loadUserId) {
    await admin.query("DELETE FROM audit_events WHERE organization_id = $1 OR actor_user_id = $2", [loadOrgId, loadUserId]);
    await admin.query("DELETE FROM customers WHERE organization_id = $1", [loadOrgId]);
    await admin.query("DELETE FROM sessions WHERE user_id = $1", [loadUserId]);
    await admin.query("DELETE FROM memberships WHERE user_id = $1", [loadUserId]);
    await admin.query("DELETE FROM organizations WHERE id = $1", [loadOrgId]);
    await admin.query("DELETE FROM users WHERE id = $1", [loadUserId]);
  }
  await app.close();
  await pool.end();
  await admin.end();
}
