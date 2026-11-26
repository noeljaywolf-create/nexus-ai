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
    const plan = cur.rows[0];
    const meta = (plan.metadata ?? {}) as Record<string, any>;
    const linkedCampaignId = typeof meta.campaignId === "string" ? meta.campaignId : null;
    let linkedCampaign: any = null;
    let conversionDrilldown: any = null;
    if (linkedCampaignId) {
      const c = await client.query(`SELECT id, name, status FROM campaigns WHERE id=$1`, [linkedCampaignId]);
      if (c.rows[0]) {
        linkedCampaign = { id: c.rows[0].id, name: c.rows[0].name, status: c.rows[0].status };
        const events = await client.query(
          `SELECT event_type, count(*)::int AS count,
                  COALESCE(SUM(COALESCE((metadata->>'valueCents')::bigint,0)) FILTER (WHERE event_type IN ('converted','spend','refunded')),0)::bigint AS value_cents
           FROM tracking_events WHERE campaign_id=$1 GROUP BY event_type ORDER BY count DESC`,
          [linkedCampaignId],
        );
        const leads = await client.query(
          `SELECT status, count(*)::int AS count FROM campaign_leads WHERE campaign_id=$1 GROUP BY status`,
          [linkedCampaignId],
        );
        const recent = await client.query(
          `SELECT id, event_type, external_id, metadata, occurred_at
           FROM tracking_events WHERE campaign_id=$1
           ORDER BY occurred_at DESC LIMIT 20`,
          [linkedCampaignId],
        );
        conversionDrilldown = {
          eventBreakdown: events.rows.map((r: any) => ({ eventType: r.event_type, count: Number(r.count), valueCents: Number(r.value_cents) })),
          leadsByStatus: leads.rows.map((r: any) => ({ status: r.status, count: Number(r.count) })),
          recentEvents: recent.rows.map((r: any) => ({ id: r.id, eventType: r.event_type, externalId: r.external_id, metadata: r.metadata ?? {}, occurredAt: r.occurred_at?.toISOString?.() || r.occurred_at })),
        };
      }
    }
    const externalIds = { externalCampaignId: plan.external_campaign_id ?? null, externalAdId: meta.externalAdId ?? null, externalAdSetId: meta.externalAdSetId ?? null };
    return {
      planId: id,
      provider: plan.provider,
      status: plan.status,
      externalIds,
      linkedCampaign,
      conversionDrilldown,
      insights: plan.insights ?? {},
      recommendations: [
        "Connect provider APIs (Meta Marketing API / Google Ads API) and OAuth to sync live spend/impressions/clicks/conversions.",
        "Link an internal campaign and/or external ad IDs to close the loop from ads to tracked leads, conversions, and orders.",
        linkedCampaign ? "Linked campaign conversion drilldown shown from in-platform tracking data (not live platform ad metrics)." : "No linked internal campaign set - add metadata.campaignId to enable conversion drilldown from tracked events.",
      ],
    };
  });
}

export async function getAdsIntegrationStatus(organizationId: string, userId: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT provider, count(*)::int AS accounts FROM ad_accounts GROUP BY provider`);
    const byProvider: Record<string, number> = {};
    for (const r of rows) byProvider[r.provider] = Number(r.accounts);
    const configurations = await client.query('SELECT provider,verified_at,last_checked_at,verification IS NOT NULL AS checked FROM marketing_integrations WHERE organization_id=$1',[organizationId]);
    const connection = (provider:string,fallback:string) => {
      const config = configurations.rows.find(r=>r.provider===provider);
      return {status:config?.verified_at?'read_access_verified':config?.checked?'check_failed':config?'saved_unverified':fallback,verifiedAt:config?.verified_at?.toISOString()??null,configurationUrl:'/ads/configuration',liveSync:false};
    };
    return {
      connectors: [
        { provider: "meta", name: "Meta Ads Manager", ...connection('meta_ads',byProvider.meta ? 'account_linked':'not_connected'), requirements: ["Ad account number (and optional dataset/pixel)", "Connect Meta for read-only reporting (recommended) or add read-only access token", "Live ad publishing, spend changes, and conversion upload are not enabled"], capabilities: ["Connect Meta (read-only)", "Read-only performance reporting", "Safe conversion previews", "Draft planning (approval-gated)"] },
        { provider: "google", name: "Google Ads & Manager", ...connection('google_ads',byProvider.google ? 'account_linked':'not_connected'), requirements: ["Ads account number (and manager number if used)", "Optional one-time helper setup for automatic connection checks", "Live reporting and conversion sending are not set up yet"], capabilities: ["Simple guided setup", "Optional connection check", "Safe conversion previews", "Draft planning"] },
        { provider: 'ga4', name:'Google Analytics 4', ...connection('ga4','not_connected'), requirements:['Property number and measurement ID (G-...)','Tracking installed on your website (separately)','Optional one-time helper setup for automatic connection checks'], capabilities:['Simple guided setup','Optional connection check','Safe conversion previews'] },
        { provider: "tiktok", name: "TikTok Ads", status: byProvider.tiktok ? "account_linked" : "not_connected", liveSync: false, requirements: ["TikTok for Business developer access", "OAuth authorization", "Advertiser/account configuration"], capabilities: ["Campaign/ad management (scaffold)", "Creatives (BYO)", "Reporting sync (scaffold)"] },
      ],
      accountsByProvider: byProvider,
      notes: [
        "Connect and save details in Ads → Connect analytics & ad accounts. Checking a connection is read-only and does not enable live sync, uploads, or ad publishing.",
        "Plans and creatives can be prepared now using your own assets; actions remain approval-gated by policy.",
      ],
    };
  });
}

export async function syncAdsData(organizationId: string, userId: string, provider?: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const meta = { provider: provider || "all", liveSync: false, reason: "Live reporting adapter is not implemented; saved credentials or verified read access do not enable sync" };
    await recordAudit({ organizationId, actorUserId: userId, action: "ads.sync_requested", resourceType: "ads", metadata: meta }, client);
    return {
      synced: false,
      provider: provider || "all",
      message: "No live sync performed: the reporting adapter is not implemented. Configure and verify access under Ads → Configure integrations; account links and draft plans remain local.",
      requirements: provider === "google"
        ? ["Google Ads developer token", "OAuth credentials", "Linked customer/account ID"]
        : provider === "meta"
          ? ["Meta Marketing API access", "OAuth for ad account", "App credentials configured"]
          : ["Provider-specific API/OAuth credentials configured on the server"],
    };
  });
}
