import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";

const planMap = (r: any) => ({ id: r.id, adAccountId: r.ad_account_id, provider: r.provider, name: r.name, objective: r.objective, status: r.status, dailyBudgetCents: r.daily_budget_cents, lifetimeBudgetCents: r.lifetime_budget_cents, targeting: r.targeting ?? {}, creatives: r.creatives ?? [], schedule: r.schedule ?? {}, approvalRequestId: r.approval_request_id, externalCampaignId: r.external_campaign_id, insights: r.insights ?? {}, metadata: r.metadata ?? {}, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() });

export async function listAdAccounts(organizationId: string, userId: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM ad_accounts ORDER BY created_at DESC`);
    return { accounts: rows.map((r) => ({ id: r.id, provider: r.provider, externalId: r.external_id, name: r.name, status: r.status, currency: r.currency, spendCapCents: r.spend_cap_cents, metadata: r.metadata ?? {}, createdAt: r.created_at.toISOString() })) };
  });
}

export async function createAdAccount(organizationId: string, userId: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO ad_accounts (organization_id,provider,external_id,name,currency,spend_cap_cents,metadata)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)
       ON CONFLICT (organization_id,provider,external_id) DO UPDATE SET name=EXCLUDED.name, currency=EXCLUDED.currency, spend_cap_cents=EXCLUDED.spend_cap_cents, metadata=EXCLUDED.metadata, updated_at=now() RETURNING *`,
      [organizationId, input.provider ?? "meta", input.externalId, input.name ?? null, input.currency ?? null, input.spendCapCents ?? null, JSON.stringify(input.metadata ?? {})],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "ad_account.upserted", resourceType: "ad_account", resourceId: rows[0].id, metadata: { provider: rows[0].provider } }, client);
    return { id: rows[0].id, provider: rows[0].provider, externalId: rows[0].external_id, name: rows[0].name, status: rows[0].status };
  });
}

export async function listAdPlans(organizationId: string, userId: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM ad_campaign_plans ORDER BY created_at DESC LIMIT 100`);
    return { plans: rows.map(planMap) };
  });
}

export async function createAdPlan(organizationId: string, userId: string, input: any) {
  // Creating the plan draft is allowed; launching/managing spend is gated.
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO ad_campaign_plans (organization_id,ad_account_id,provider,name,objective,status,daily_budget_cents,lifetime_budget_cents,targeting,creatives,schedule,created_by_user_id,metadata)
       VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8::jsonb,$9::jsonb,$10::jsonb,$11,$12::jsonb) RETURNING *`,
      [organizationId, input.adAccountId ?? null, input.provider ?? "meta", input.name, input.objective ?? null, input.dailyBudgetCents ?? null, input.lifetimeBudgetCents ?? null, JSON.stringify(input.targeting ?? {}), JSON.stringify(input.creatives ?? []), JSON.stringify(input.schedule ?? {}), userId, JSON.stringify(input.metadata ?? {})],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "ad_plan.created", resourceType: "ad_campaign_plan", resourceId: rows[0].id }, client);
    return planMap(rows[0]);
  });
}

async function applyAdAction(organizationId: string, userId: string, id: string, input: any, client: any) {
  const nextStatus = input.action === "pause" ? "paused" : "active";
  const { rows } = await client.query(
    `UPDATE ad_campaign_plans SET status=$2, daily_budget_cents=COALESCE($3,daily_budget_cents), lifetime_budget_cents=COALESCE($4,lifetime_budget_cents), external_campaign_id=COALESCE(external_campaign_id,$5), insights = insights || $6::jsonb, updated_at=now() WHERE id=$1 RETURNING *`,
    [id, nextStatus, input.dailyBudgetCents ?? null, input.lifetimeBudgetCents ?? null, `log_${id.slice(0,8)}`, JSON.stringify({ lastAction: input.action, delivery: "scaffold-log", note: "Connect Meta Marketing API for live ad management." })],
  );
  await recordAudit({ organizationId, actorUserId: userId, action: `ad_plan.${input.action}`, resourceType: "ad_campaign_plan", resourceId: id, metadata: { approvedOrAuto: true } }, client);
  return { plan: planMap(rows[0]) };
}

export async function executeApprovedAdAction(organizationId: string, userId: string, id: string, payload: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM ad_campaign_plans WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Ad plan not found");
    const action = payload?.action ?? "launch";
    return applyAdAction(organizationId, userId, id, { action, dailyBudgetCents: payload?.dailyBudgetCents, lifetimeBudgetCents: payload?.lifetimeBudgetCents }, client);
  });
}

export async function performAdAction(organizationId: string, userId: string, id: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM ad_campaign_plans WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Ad plan not found");
    const plan = cur.rows[0];
    const spend = Number(input.dailyBudgetCents ?? input.lifetimeBudgetCents ?? plan.daily_budget_cents ?? plan.lifetime_budget_cents ?? 0);
    const actionType = input.action === "update_budget" ? "ads.budget_change" : input.action === "launch" ? "ads.create" : "ads.manage";
    const evaluation = await evaluateAction(organizationId, userId, {
      actionType, riskLevel: spend >= 10000 ? "critical" : "high", spendCents: spend,
      title: `${input.action} ad plan ${plan.name}`, reason: input.reason ?? "Ad spend/management is an important decision.",
      resourceType: "ad_campaign_plan", resourceId: id, payload: { action: input.action, spendCents: spend, dailyBudgetCents: input.dailyBudgetCents ?? null, lifetimeBudgetCents: input.lifetimeBudgetCents ?? null }, requestedBySource: "user",
    }, client);
    if (evaluation.decision === "blocked") throw badRequest(evaluation.reason);
    if (evaluation.decision === "require_approval") {
      const req = await createApprovalRequest(organizationId, userId, {
        actionType, riskLevel: evaluation.riskLevel, title: `Approve ad ${input.action}: ${plan.name}`, reason: evaluation.reason,
        resourceType: "ad_campaign_plan", resourceId: id, payload: { action: input.action, spendCents: spend, dailyBudgetCents: input.dailyBudgetCents ?? null, lifetimeBudgetCents: input.lifetimeBudgetCents ?? null }, requestedBySource: "user",
      }, client);
      const { rows } = await client.query(`UPDATE ad_campaign_plans SET status='pending_approval', approval_request_id=$2, updated_at=now() WHERE id=$1 RETURNING *`, [id, req.id]);
      return { plan: planMap(rows[0]), approval: req, executed: false };
    }
    const res = await applyAdAction(organizationId, userId, id, input, client);
    return { ...res, approval: null, executed: true };
  });
}

export async function getAdInsights(organizationId: string, userId: string | null, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM ad_campaign_plans WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Ad plan not found");
    // Scaffold insights: combine stored insights with any linked campaign/order ROI signals (closed-loop foundation).
    const plan = cur.rows[0];
    return { planId: id, provider: plan.provider, status: plan.status, insights: plan.insights ?? {}, recommendations: ["Connect Meta Marketing API to sync live spend/impressions/clicks/conversions.", "Tie ad external IDs to tracking/campaigns to close the loop to leads and orders."] };
  });
}