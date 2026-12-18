import { withTenantTransaction, pool } from "../../db.js";
import { env } from "../../config/env.js";

/**
 * Tenant-scoped operational health: queue depths, stuck work, budget
 * utilisation and DB pool state, plus a computed `alerts` list that only
 * contains items needing action (no noise). Every table read runs inside the
 * tenant transaction, so one workspace can never see another's counts.
 */
export interface SystemHealth {
  checkedAt: string;
  database: { latencyMs: number; poolTotal: number; poolIdle: number; poolWaiting: number };
  queues: {
    webhookEvents: Record<string, number>;
    outboundJobs: Record<string, number>;
    approvals: Record<string, number>;
    metaPublications: Record<string, number>;
  };
  ai: { budgetTokensPerMonth: number; settledTokensThisMonth: number; reservedTokensActive: number; activeReservations: number; expiredReservations: number };
  alerts: Array<{ severity: "critical" | "warning" | "info"; code: string; message: string; action: string }>;
}

const byStatus = (rows: Array<{ status: string; n: number }>): Record<string, number> =>
  Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));

export async function getSystemHealth(organizationId: string, userId: string | null): Promise<SystemHealth> {
  const dbStarted = Date.now();
  const result = await withTenantTransaction(organizationId, userId, async (client) => {
    const dbLatencyMs = Date.now() - dbStarted;
    const webhooks = await client.query(`SELECT status, count(*)::int AS n FROM webhook_events WHERE organization_id = $1 GROUP BY status`, [organizationId]);
    const outbound = await client.query(`SELECT j.status, count(*)::int AS n FROM outbound_jobs j WHERE j.organization_id = $1 GROUP BY j.status`, [organizationId]);
    const approvals = await client.query(
      `SELECT CASE WHEN status='pending' THEN 'pending'
                    WHEN status='executing' THEN 'executing'
                    ELSE status END AS status, count(*)::int AS n
       FROM approval_requests WHERE organization_id = $1 GROUP BY 1`, [organizationId],
    );
    const staleExecuting = await client.query(
      `SELECT count(*)::int AS n FROM approval_requests WHERE organization_id = $1 AND status = 'executing' AND updated_at < now() - interval '15 minutes'`,
      [organizationId],
    );
    const stalePending = await client.query(
      `SELECT count(*)::int AS n FROM approval_requests WHERE organization_id = $1 AND status = 'pending' AND created_at < now() - interval '2 days'`,
      [organizationId],
    );
    const meta = await client.query(`SELECT status, count(*)::int AS n FROM meta_ad_publications WHERE organization_id = $1 GROUP BY status`, [organizationId]);
    const budget = await client.query(
      `SELECT
         (SELECT COALESCE(SUM(total_tokens),0)::bigint FROM ai_usage_events WHERE organization_id=$1 AND created_at >= date_trunc('month', now())) AS settled,
         (SELECT COALESCE(SUM(reserved_tokens),0)::bigint FROM ai_budget_reservations WHERE organization_id=$1 AND status='reserved' AND expires_at > now()) AS reserved,
         (SELECT count(*)::int FROM ai_budget_reservations WHERE organization_id=$1 AND status='reserved' AND expires_at > now()) AS active,
         (SELECT count(*)::int FROM ai_budget_reservations WHERE organization_id=$1 AND status='expired') AS expired`,
      [organizationId],
    );
    const failedOutbound = await client.query(
      `SELECT count(*)::int AS n FROM outbound_jobs WHERE organization_id = $1 AND status IN ('failed','dead')`,
      [organizationId],
    );
    // Security telemetry from the audit trail (last hour), tenant-scoped:
    // cross-tenant denials are recorded under the claimed org; auth failures
    // are pre-tenant rows attributed to members of this org.
    const security = await client.query(
      `SELECT
         count(*) FILTER (WHERE action = 'security.cross_tenant_denied')::int AS cross_tenant,
         count(*) FILTER (WHERE action = 'auth.login_failed')::int AS auth_failures
       FROM audit_events
       WHERE created_at > now() - interval '1 hour'
         AND (organization_id = $1
           OR actor_user_id IN (SELECT user_id FROM memberships WHERE organization_id = $1))`,
      [organizationId],
    );
    return { dbLatencyMs, webhooks: webhooks.rows, outbound: outbound.rows, approvals: approvals.rows, staleExecuting: Number(staleExecuting.rows[0]?.n ?? 0), stalePending: Number(stalePending.rows[0]?.n ?? 0), meta: meta.rows, budget: budget.rows[0], failedOutbound: Number(failedOutbound.rows[0]?.n ?? 0), crossTenant: Number(security.rows[0]?.cross_tenant ?? 0), authFailures: Number(security.rows[0]?.auth_failures ?? 0) };
  });

  const queues = {
    webhookEvents: byStatus(result.webhooks),
    outboundJobs: byStatus(result.outbound),
    approvals: byStatus(result.approvals),
    metaPublications: byStatus(result.meta),
  };
  const budget = env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH;
  const settled = Number(result.budget?.settled ?? 0);
  const reserved = Number(result.budget?.reserved ?? 0);
  const utilization = budget > 0 ? (settled + reserved) / budget : 0;
  const alerts: SystemHealth["alerts"] = [];
  const deadWebhooks = queues.webhookEvents.dead ?? 0;
  if (deadWebhooks > 0) alerts.push({ severity: "critical", code: "webhook_dead", message: `${deadWebhooks} inbound webhook job(s) exhausted retries (dead-letter).`, action: "Inspect logs/api.err.log for the failing payload; replay after the provider issue is resolved. Messages are not lost silently: they are parked here." });
  const retrying = (queues.webhookEvents.retry ?? 0) + (queues.webhookEvents.pending ?? 0);
  if (retrying > 25) alerts.push({ severity: "warning", code: "webhook_backlog", message: `${retrying} webhook job(s) pending/retrying.`, action: "Check provider health and worker logs; the queue self-drains when the provider recovers." });
  const stuckOutbound = (queues.outboundJobs.unknown ?? 0);
  if (stuckOutbound > 0) alerts.push({ severity: "warning", code: "outbound_unknown", message: `${stuckOutbound} outbound message(s) in 'unknown' state (provider outcome ambiguous, never auto-resent).`, action: "Resolve via delivery receipts or manual provider check; do not resend blindly." });
  if (result.failedOutbound > 0) alerts.push({ severity: "warning", code: "outbound_failed", message: `${result.failedOutbound} outbound message(s) failed permanently.`, action: "Review the conversation's delivery failure detail and retry with a fresh send when appropriate." });
  if (result.staleExecuting > 0) alerts.push({ severity: "critical", code: "approval_stuck", message: `${result.staleExecuting} approval(s) stuck in 'executing' for >15 minutes.`, action: "Check API logs for the executor error; reconcile the affected resource before re-approving." });
  if (result.stalePending > 0) alerts.push({ severity: "info", code: "approval_pending", message: `${result.stalePending} approval(s) pending for >2 days.`, action: "Review or reject; pending approvals expire 7 days after creation." });
  const unknownMeta = queues.metaPublications.unknown ?? 0;
  if (unknownMeta > 0) alerts.push({ severity: "critical", code: "meta_publication_unknown", message: `${unknownMeta} Meta publication(s) have an ambiguous outcome.`, action: "Do NOT retry. Reconcile object IDs from Ads Manager via POST /ads/plans/:id/meta/reconcile." });
  const failedMeta = queues.metaPublications.failed ?? 0;
  if (failedMeta > 0) alerts.push({ severity: "warning", code: "meta_publication_failed", message: `${failedMeta} Meta publication(s) failed with a definitive provider error.`, action: "Fix the reported issue and submit a new request; the old attempt is terminal." });
  if (budget > 0 && utilization >= 1) alerts.push({ severity: "critical", code: "ai_budget_exhausted", message: `AI budget exhausted (${settled + reserved} of ${budget} tokens used/reserved this month).`, action: "AI calls are paused for this workspace until the budget resets or the operator raises AI_BUDGET_TOKENS_PER_ORG_PER_MONTH." });
  else if (budget > 0 && utilization >= 0.8) alerts.push({ severity: "warning", code: "ai_budget_high", message: `AI budget at ${(utilization * 100).toFixed(0)}% (${settled + reserved} of ${budget} tokens).`, action: "Plan for the cap: reduce usage or raise the budget before automation stops." });
  if (result.dbLatencyMs > 1000) alerts.push({ severity: "warning", code: "db_slow", message: `Database round trip took ${result.dbLatencyMs}ms.`, action: "Check DB load/connectivity; pool saturation shows in poolWaiting." });
  if (result.crossTenant > 0) alerts.push({ severity: "critical", code: "cross_tenant_denied", message: `${result.crossTenant} request(s) in the last hour tried to access this organization without membership.`, action: "Review the audit trail (security.cross_tenant_denied) and the affected accounts; rotate credentials if it is not a client bug." });
  if (result.authFailures >= 20) alerts.push({ severity: "warning", code: "auth_failures", message: `${result.authFailures} failed sign-in attempts in the last hour for this organization's members.`, action: "Check credential-stuffing activity; consider locking the affected account and reviewing API access." });

  return {
    checkedAt: new Date().toISOString(),
    database: { latencyMs: result.dbLatencyMs, poolTotal: pool.totalCount, poolIdle: pool.idleCount, poolWaiting: pool.waitingCount },
    queues,
    ai: { budgetTokensPerMonth: budget, settledTokensThisMonth: settled, reservedTokensActive: reserved, activeReservations: Number(result.budget?.active ?? 0), expiredReservations: Number(result.budget?.expired ?? 0) },
    alerts,
  };
}
