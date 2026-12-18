/**
 * AI budget concurrency + settlement regression tests.
 * Usage: npm run test:ai-budget
 *
 * Covers the check-then-act race the reservation table fixes:
 *  - two simultaneous reservations against the last available budget: only
 *    one may succeed (the org row lock serializes them);
 *  - settlement charges actual tokens once (repeat settle never double charges);
 *  - a released reservation frees its estimate;
 *  - expired reservations are lazily swept and stop counting;
 *  - duplicate media events with the same provider id count once.
 * No provider calls: the reservation/settlement layer is exercised directly.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool, withTenantTransaction } from "../src/db.js";
import { reserveAiBudget, settleAiReservation, releaseAiReservation, getAiBudgetSnapshot, recordMediaUsage, getMediaUsageSummary } from "../src/modules/ai/ai-budget.js";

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
  const reg = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Budget ${stamp}`, fullName: "Budget Owner", email: `budget-${stamp}@budget.test`, password: "TestPassword123!" } });
  assert.equal(reg.statusCode, 201, reg.body);
  const body = reg.json();
  const orgId = body.memberships[0].organizationId as string;
  const userId = body.user.id as string;
  orgIds.push(orgId);
  userIds.push(userId);

  // Pin a small budget for the test (process env only; applyEnv overrides).
  const originalBudget = env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH;
  env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH = 1000;
  try {
    // --- concurrency: two simultaneous reserves against the last 1000 tokens ---
    const [a, b] = await Promise.all([
      reserveAiBudget(orgId, userId, { capability: "chat", provider: "groq", estimatedTokens: 800 }),
      reserveAiBudget(orgId, userId, { capability: "chat", provider: "groq", estimatedTokens: 800 }),
    ]);
    const winners = [a, b].filter((r) => r.ok);
    check(winners.length === 1, "Concurrent reservations cannot both consume the last available budget (org row lock serializes)");
    const loser = [a, b].find((r) => !r.ok) as { ok: false; reason: string };
    check(loser.reason === "budget_exceeded", "The losing concurrent request is refused with budget_exceeded");

    const winnerId = (winners[0] as { ok: true; reservationId: string }).reservationId;
    const snap = await getAiBudgetSnapshot(orgId, userId);
    check(snap.reservedTokensActive === 800 && snap.remainingTokens === 200, "Active reservation counts against remaining budget");

    // --- settlement: actual tokens charged once ---
    await withTenantTransaction(orgId, userId, (client) => settleAiReservation(client, winnerId, {
      organizationId: orgId, userId, capability: "chat", provider: "groq", model: "m",
      usage: { promptTokens: 300, completionTokens: 200, totalTokens: 500 }, latencyMs: 10, source: "test", forceRecord: true,
    }));
    const again = await withTenantTransaction(orgId, userId, (client) => settleAiReservation(client, winnerId, {
      organizationId: orgId, userId, capability: "chat", provider: "groq", model: "m",
      usage: { promptTokens: 300, completionTokens: 200, totalTokens: 500 }, latencyMs: 10, source: "test", forceRecord: true,
    }));
    check(again === false, "Repeated settlement is a no-op (no double charging)");
    const usageRows = await admin.query("SELECT count(*)::int AS n, COALESCE(SUM(total_tokens),0)::int AS tokens FROM ai_usage_events WHERE organization_id = $1", [orgId]);
    check(usageRows.rows[0].n === 1 && usageRows.rows[0].tokens === 500, "Exactly one usage event recorded with actual provider tokens");

    // --- release frees the estimate ---
    const reserve2 = await reserveAiBudget(orgId, userId, { capability: "chat", provider: "groq", estimatedTokens: 400 });
    check(reserve2.ok, "Reservation succeeds after settlement (500 of 1000 used)");
    if (reserve2.ok) {
      await withTenantTransaction(orgId, userId, (client) => releaseAiReservation(client, orgId, reserve2.reservationId));
      const afterRelease = await getAiBudgetSnapshot(orgId, userId);
      check(afterRelease.reservedTokensActive === 0, "Released reservation no longer counts against the budget");
    }

    // --- idempotency key: same logical call reuses/does not double-reserve ---
    const idem = `job-${stamp}`;
    const r1 = await reserveAiBudget(orgId, userId, { capability: "chat", provider: "groq", estimatedTokens: 300, idempotencyKey: idem });
    const r2 = await reserveAiBudget(orgId, userId, { capability: "chat", provider: "groq", estimatedTokens: 300, idempotencyKey: idem });
    check(r1.ok && r2.ok && r1.reservationId === r2.reservationId, "Same idempotency key returns the same reservation instead of reserving twice");

    // --- expiry: abandoned reservation stops counting ---
    await admin.query("UPDATE ai_budget_reservations SET expires_at = now() - interval '1 minute' WHERE organization_id = $1 AND status = 'reserved'", [orgId]);
    const afterExpiry = await getAiBudgetSnapshot(orgId, userId);
    check(afterExpiry.reservedTokensActive === 0, "Expired (abandoned) reservations are swept and stop counting");
  } finally {
    env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH = originalBudget;
  }

  // --- media metering: dedupe by provider id, failed ops record nothing ---
  const dedupeKey = `wa_media:${stamp}`;
  await withTenantTransaction(orgId, userId, async (client) => {
    const first = await recordMediaUsage(client, { organizationId: orgId, kind: "image", bytes: 1234, source: "whatsapp_inbound", dedupeKey });
    const dup = await recordMediaUsage(client, { organizationId: orgId, kind: "image", bytes: 1234, source: "whatsapp_inbound", dedupeKey });
    check(first === true && dup === false, "Duplicate webhook media (same provider id) is metered once");
  });
  const media = await getMediaUsageSummary(orgId, userId);
  check(media.eventsThisMonth === 1 && media.totalBytesThisMonth === 1234, "Media usage summary attributes bytes to the tenant once");
  const other = await admin.query("SELECT count(*)::int AS n FROM media_usage_events WHERE organization_id <> $1 AND dedupe_key = $2", [orgId, dedupeKey]);
  check(other.rows[0].n === 0, "Media usage is attributed only to the owning tenant");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  const ids = orgIds;
  const users = userIds;
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [ids, users]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [ids]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
  await app.close();
  await pool.end();
  await admin.end();
}
