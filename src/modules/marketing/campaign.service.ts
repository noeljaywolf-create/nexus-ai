import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import type {
  CreateCampaignInput,
  InsightsQuery,
  ListCampaignsQuery,
  ListLeadsQuery,
  UpdateCampaignInput,
} from "./campaign.schemas.js";

export interface CampaignDto {
  id: string;
  name: string;
  status: string;
  goal: string | null;
  externalRef: string | null;
  budgetCents: number | null;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadDto {
  id: string;
  campaignId: string;
  contactId: string;
  conversationId: string | null;
  status: string;
  score: number;
  source: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactWaId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignStats {
  campaignId: string;
  totals: {
    impressions: number;
    clicks: number;
    leads: number;
    replies: number;
    qualified: number;
    handoffs: number;
    conversions: number;
    spend: number;
  };
  events: Record<string, number>;
  leads: {
    total: number;
    byStatus: Record<string, number>;
    averageScore: number;
    conversionRate: number;
  };
  roi: {
    spendCents: number;
    revenueCents: number;
    roas: number | null;
    costPerLeadCents: number | null;
    costPerConversionCents: number | null;
    revenuePerLeadCents: number | null;
    /**
     * Per-currency breakdown of the money totals. Tracking events carry no
     * enforced currency, so the top-level sums are only meaningful when a
     * single currency is present (mixedCurrency=false); otherwise compare
     * within each entry instead of the aggregated figures.
     */
    byCurrency: Array<{ currency: string; spendCents: number; revenueCents: number }>;
    mixedCurrency: boolean;
    /** Currencies seen without an explicit metadata.currency (grouped as UNKNOWN). */
    currencyExplicit: boolean;
  };
}

export interface CampaignTrendPoint {
  day: string;
  events: Record<string, number>;
  leads: number;
  conversions: number;
}

export interface CampaignSuggestion {
  level: "info" | "success" | "warning" | "critical";
  title: string;
  detail: string;
}

export interface CampaignPerformance extends CampaignDto {
  totals: CampaignStats["totals"];
  leads: CampaignStats["leads"];
  roi: CampaignStats["roi"];
  performanceScore: number;
  rank: number | null;
}

export interface CampaignInsights {
  campaign: CampaignDto;
  periodDays: number;
  stats: CampaignStats;
  trend: CampaignTrendPoint[];
  suggestions: CampaignSuggestion[];
}

export interface CampaignsOverview {
  periodDays: number;
  summary: { campaigns: number; active: number; leads: number; conversions: number; averageConversionRate: number };
  ranking: CampaignPerformance[];
  suggestions: CampaignSuggestion[];
}

function toCampaignDto(row: Record<string, unknown>): CampaignDto {
  return {
    id: row.id as string,
    name: row.name as string,
    status: row.status as string,
    goal: (row.goal as string | null) ?? null,
    externalRef: (row.external_ref as string | null) ?? null,
    budgetCents: (row.budget_cents as number | null) ?? null,
    startsAt: row.starts_at
      ? (row.starts_at as Date).toISOString()
      : null,
    endsAt: row.ends_at ? (row.ends_at as Date).toISOString() : null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

function toLeadDto(row: Record<string, unknown>): LeadDto {
  return {
    id: row.id as string,
    campaignId: row.campaign_id as string,
    contactId: row.contact_id as string,
    conversationId: (row.conversation_id as string | null) ?? null,
    status: row.status as string,
    score: Number(row.score),
    source: (row.source as string | null) ?? null,
    contactName: (row.contact_name as string | null) ?? null,
    contactPhone: (row.contact_phone as string | null) ?? null,
    contactWaId: (row.contact_wa_id as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

export async function createCampaign(
  organizationId: string,
  userId: string | null,
  input: CreateCampaignInput,
): Promise<CampaignDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    try {
      const { rows } = await client.query(
        `INSERT INTO campaigns
           (organization_id, name, status, goal, external_ref, budget_cents,
            starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          organizationId,
          input.name,
          input.status ?? "draft",
          input.goal ?? null,
          input.externalRef ?? null,
          input.budgetCents ?? null,
          input.startsAt ?? null,
          input.endsAt ?? null,
        ],
      );
      const campaign = toCampaignDto(rows[0] as Record<string, unknown>);

      await recordAudit(
        {
          organizationId,
          actorUserId: userId,
          action: "campaign.created",
          resourceType: "campaign",
          resourceId: campaign.id,
          metadata: { name: campaign.name, externalRef: campaign.externalRef },
        },
        client,
      );

      return campaign;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw conflict("A campaign with this external reference already exists");
      }
      throw error;
    }
  });
}

export async function listCampaigns(
  organizationId: string,
  userId: string | null,
  query: ListCampaignsQuery,
): Promise<{ campaigns: CampaignDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    const clauses: string[] = [];

    if (query.status) {
      params.push(query.status);
      clauses.push(`status = $${params.length}`);
    }
    if (query.search) {
      params.push(`%${query.search}%`);
      clauses.push(
        `(name ILIKE $${params.length} OR external_ref ILIKE $${params.length})`,
      );
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    const count = await client.query(
      `SELECT count(*)::int AS total FROM campaigns ${where}`,
      params,
    );

    params.push(query.limit, query.offset);
    const { rows } = await client.query(
      `SELECT * FROM campaigns ${where}
       ORDER BY created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      campaigns: rows.map(toCampaignDto),
      total: count.rows[0].total as number,
    };
  });
}

export async function getCampaign(
  organizationId: string,
  userId: string | null,
  campaignId: string,
): Promise<CampaignDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      "SELECT * FROM campaigns WHERE id = $1",
      [campaignId],
    );
    const row = rows[0];
    if (!row) throw notFound("Campaign not found");
    return toCampaignDto(row);
  });
}

export async function updateCampaign(
  organizationId: string,
  userId: string | null,
  campaignId: string,
  input: UpdateCampaignInput,
): Promise<CampaignDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const sets: string[] = [];
    const params: unknown[] = [campaignId];

    const assign = (column: string, value: unknown): void => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };

    if (input.name !== undefined) assign("name", input.name);
    if (input.status !== undefined) assign("status", input.status);
    if (input.goal !== undefined) assign("goal", input.goal);
    if (input.externalRef !== undefined) {
      assign("external_ref", input.externalRef);
    }
    if (input.budgetCents !== undefined) {
      assign("budget_cents", input.budgetCents);
    }
    if (input.startsAt !== undefined) assign("starts_at", input.startsAt);
    if (input.endsAt !== undefined) assign("ends_at", input.endsAt);

    if (sets.length === 0) {
      const current = await client.query(
        "SELECT * FROM campaigns WHERE id = $1",
        [campaignId],
      );
      if (!current.rows[0]) throw notFound("Campaign not found");
      return toCampaignDto(current.rows[0]);
    }

    sets.push("updated_at = now()");

    try {
      const { rows } = await client.query(
        `UPDATE campaigns SET ${sets.join(", ")}
         WHERE id = $1
         RETURNING *`,
        params,
      );
      const row = rows[0];
      if (!row) throw notFound("Campaign not found");
      const campaign = toCampaignDto(row);

      await recordAudit(
        {
          organizationId,
          actorUserId: userId,
          action: "campaign.updated",
          resourceType: "campaign",
          resourceId: campaignId,
          metadata: { fields: Object.keys(input) },
        },
        client,
      );

      return campaign;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw conflict("A campaign with this external reference already exists");
      }
      throw error;
    }
  });
}

export async function deleteCampaign(
  organizationId: string,
  userId: string,
  campaignId: string,
): Promise<void> {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const result = await client.query(
      "DELETE FROM campaigns WHERE id = $1",
      [campaignId],
    );
    if (!result.rowCount) throw notFound("Campaign not found");

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "campaign.deleted",
        resourceType: "campaign",
        resourceId: campaignId,
        metadata: {},
      },
      client,
    );
  });
}

export async function listLeads(
  organizationId: string,
  userId: string | null,
  campaignId: string,
  query: ListLeadsQuery,
): Promise<{ leads: LeadDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const campaign = await client.query(
      "SELECT id FROM campaigns WHERE id = $1",
      [campaignId],
    );
    if (!campaign.rows[0]) throw notFound("Campaign not found");

    const params: unknown[] = [campaignId];
    let where = "WHERE l.campaign_id = $1";
    if (query.status) {
      params.push(query.status);
      where += ` AND l.status = $${params.length}`;
    }

    const count = await client.query(
      `SELECT count(*)::int AS total FROM campaign_leads l ${where}`,
      params,
    );

    params.push(query.limit, query.offset);
    const { rows } = await client.query(
      `SELECT l.*, ct.name AS contact_name, ct.phone AS contact_phone,
              ct.wa_id AS contact_wa_id
       FROM campaign_leads l
       JOIN contacts ct ON ct.id = l.contact_id
       ${where}
       ORDER BY l.updated_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      leads: rows.map(toLeadDto),
      total: count.rows[0].total as number,
    };
  });
}

export async function getCampaignStats(
  organizationId: string,
  userId: string | null,
  campaignId: string,
): Promise<CampaignStats> {
  return withTenantTransaction(organizationId, userId, async (client) => statsForCampaign(client, campaignId));
}

/** Resolves a campaign by id or external ref inside the tenant. */
export async function resolveCampaign(
  client: pg.PoolClient,
  campaignId: string | null | undefined,
  externalRef: string | null | undefined,
): Promise<{ id: string; goal: string | null; name: string; externalRef: string | null } | null> {
  if (!campaignId && !externalRef) return null;

  const { rows } = campaignId
    ? await client.query(
        "SELECT id, goal, name, external_ref FROM campaigns WHERE id = $1",
        [campaignId],
      )
    : await client.query(
        "SELECT id, goal, name, external_ref FROM campaigns WHERE external_ref = $1",
        [externalRef],
      );

  const row = rows[0];
  if (!row) {
    throw notFound(
      campaignId ? "Campaign not found" : "No campaign with that external reference",
    );
  }
  return {
    id: row.id as string,
    goal: (row.goal as string | null) ?? null,
    name: row.name as string,
    externalRef: (row.external_ref as string | null) ?? null,
  };
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.round((numerator / denominator) * 100) / 100;
}

function emptyStats(campaignId: string): CampaignStats {
  return {
    campaignId,
    totals: { impressions: 0, clicks: 0, leads: 0, replies: 0, qualified: 0, handoffs: 0, conversions: 0, spend: 0 },
    events: {},
    leads: { total: 0, byStatus: {}, averageScore: 0, conversionRate: 0 },
    roi: { spendCents: 0, revenueCents: 0, roas: null, costPerLeadCents: null, costPerConversionCents: null, revenuePerLeadCents: null, byCurrency: [], mixedCurrency: false, currencyExplicit: false },
  };
}

type CampaignMoney = { spendCents: number; revenueCents: number; byCurrency?: Array<{ currency: string; spendCents: number; revenueCents: number }>; mixedCurrency?: boolean; currencyExplicit?: boolean };

function buildStats(
  campaignId: string,
  events: Array<{ event_type: string; count: number }>,
  leads: Array<{ status: string; count: number; avg_score: number }>,
  money?: CampaignMoney,
): CampaignStats {
  const eventsByType: Record<string, number> = {};
  for (const row of events) eventsByType[row.event_type] = Number(row.count);
  const leadsByStatus: Record<string, number> = {};
  let leadTotal = 0;
  let scoreSum = 0;
  for (const row of leads) {
    const count = Number(row.count);
    leadsByStatus[row.status] = count;
    leadTotal += count;
    scoreSum += Number(row.avg_score) * count;
  }
  const converted = leadsByStatus.converted ?? 0;
  const spendCents = money?.spendCents ?? 0;
  const revenueCents = money?.revenueCents ?? 0;
  const leadBase = Math.max(leadTotal, eventsByType.lead ?? 0);
  const conversionBase = Math.max((eventsByType.converted ?? 0), converted);
  return {
    campaignId,
    totals: {
      impressions: eventsByType.impression ?? 0,
      clicks: eventsByType.click ?? 0,
      leads: eventsByType.lead ?? 0,
      replies: eventsByType.reply ?? 0,
      qualified: eventsByType.qualified ?? 0,
      handoffs: eventsByType.handoff ?? 0,
      conversions: eventsByType.converted ?? 0,
      spend: eventsByType.spend ?? 0,
    },
    events: eventsByType,
    leads: {
      total: leadTotal,
      byStatus: leadsByStatus,
      averageScore: leadTotal > 0 ? Math.round((scoreSum / leadTotal) * 10) / 10 : 0,
      conversionRate: leadTotal > 0 ? Math.round((converted / leadTotal) * 1000) / 10 : 0,
    },
    roi: {
      spendCents,
      revenueCents,
      roas: spendCents > 0 ? ratio(revenueCents, spendCents) : null,
      costPerLeadCents: leadBase > 0 && spendCents > 0 ? Math.round(spendCents / leadBase) : null,
      costPerConversionCents: conversionBase > 0 && spendCents > 0 ? Math.round(spendCents / conversionBase) : null,
      revenuePerLeadCents: leadBase > 0 && revenueCents > 0 ? Math.round(revenueCents / leadBase) : null,
      byCurrency: money?.byCurrency ?? [],
      mixedCurrency: money?.mixedCurrency ?? false,
      currencyExplicit: money?.currencyExplicit ?? false,
    },
  };
}

function performanceScore(stats: CampaignStats): number {
  const leadBase = Math.max(stats.leads.total, stats.totals.leads, 1);
  // A converted tracking event CREATES the converted lead, so adding both
  // double-counts conversions; take the larger single source instead.
  const conversion = Math.max(stats.totals.conversions, stats.leads.byStatus.converted ?? 0);
  const qualified = Math.max(stats.totals.qualified, stats.leads.byStatus.qualified ?? 0);
  const replies = stats.totals.replies;
  const handoffs = stats.totals.handoffs;
  const raw = (conversion / leadBase) * 50 + (qualified / leadBase) * 25 + (replies / leadBase) * 15 + (stats.leads.averageScore / 100) * 10 - (handoffs / leadBase) * 10;
  return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
}

async function loadCampaignTrend(client: pg.PoolClient, campaignId: string, days: number): Promise<CampaignTrendPoint[]> {
  const events = await client.query(
    `SELECT date_trunc('day', occurred_at)::date AS day, event_type, count(*)::int AS count
     FROM tracking_events WHERE campaign_id = $1 AND occurred_at >= now() - ($2::text || ' days')::interval
     GROUP BY 1, 2 ORDER BY 1`,
    [campaignId, days],
  );
  const leads = await client.query(
    `SELECT date_trunc('day', created_at)::date AS day,
            count(*)::int AS leads,
            count(*) FILTER (WHERE status = 'converted')::int AS conversions
     FROM campaign_leads WHERE campaign_id = $1 AND created_at >= now() - ($2::text || ' days')::interval
     GROUP BY 1 ORDER BY 1`,
    [campaignId, days],
  );
  const byDay = new Map<string, CampaignTrendPoint>();
  for (const row of events.rows) {
    const day = (row.day as Date).toISOString().slice(0, 10);
    const point = byDay.get(day) ?? { day, events: {}, leads: 0, conversions: 0 };
    point.events[row.event_type as string] = row.count as number;
    byDay.set(day, point);
  }
  for (const row of leads.rows) {
    const day = (row.day as Date).toISOString().slice(0, 10);
    const point = byDay.get(day) ?? { day, events: {}, leads: 0, conversions: 0 };
    point.leads = row.leads as number;
    point.conversions = row.conversions as number;
    byDay.set(day, point);
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
}

function buildSuggestions(campaign: CampaignDto, stats: CampaignStats, trend: CampaignTrendPoint[]): CampaignSuggestion[] {
  const suggestions: CampaignSuggestion[] = [];
  const leads = Math.max(stats.leads.total, stats.totals.leads);
  const recentEvents = trend.reduce((sum, point) => sum + Object.values(point.events).reduce((a, b) => a + b, 0), 0);
  if (campaign.status === "active" && recentEvents === 0 && leads === 0) {
    suggestions.push({ level: "warning", title: "No recent activity", detail: "Active campaign has no tracked events or leads in the selected period. Verify attribution (externalRef), tracking ingestion, and WhatsApp referral links." });
  }
  if (leads > 0 && stats.leads.conversionRate >= 20) {
    suggestions.push({ level: "success", title: "Strong conversion performance", detail: `Conversion rate is ${stats.leads.conversionRate}% with ${leads} leads. Consider scaling traffic or reusing this offer/audience pattern in similar campaigns.` });
  }
  if (leads >= 5 && stats.leads.conversionRate < 5) {
    suggestions.push({ level: "warning", title: "Low conversion rate", detail: `Only ${stats.leads.conversionRate}% of ${leads} leads converted. Review campaign goal, offer clarity, follow-up speed, and qualification criteria.` });
  }
  if (stats.roi.spendCents > 0 && stats.roi.revenueCents === 0) {
    suggestions.push({ level: "warning", title: "Spend without tracked revenue", detail: `Spend of ${(stats.roi.spendCents / 100).toFixed(2)} has no attributed revenue. Ingest converted events with valueCents to measure ROAS and sales outcomes.` });
  }
  if (stats.roi.roas != null && stats.roi.roas >= 2) {
    suggestions.push({ level: "success", title: "Positive ROAS signal", detail: `Estimated ROAS is ${stats.roi.roas}x (${(stats.roi.revenueCents / 100).toFixed(2)} revenue on ${(stats.roi.spendCents / 100).toFixed(2)} spend). Consider increasing budget while monitoring lead quality.` });
  }
  if (stats.roi.roas != null && stats.roi.roas < 1) {
    suggestions.push({ level: "critical", title: "ROAS below break-even", detail: `Estimated ROAS is ${stats.roi.roas}x. Review targeting, offer, landing/chat flow, and cost per lead/conversion before scaling spend.` });
  }
  if (stats.totals.clicks >= 20 && leads === 0) {
    suggestions.push({ level: "critical", title: "Clicks not turning into leads", detail: `${stats.totals.clicks} clicks recorded but no leads attributed. Check landing/referral flow, lead capture, and that inbound WhatsApp traffic maps to this campaign.` });
  }
  if (stats.totals.replies > 0 && (stats.totals.qualified + (stats.leads.byStatus.qualified ?? 0)) === 0) {
    suggestions.push({ level: "info", title: "Replies without qualification", detail: "Conversations are happening but no leads are marked qualified. Tighten AI prompts/knowledge or add a clearer qualification CTA in replies." });
  }
  const handoffRate = leads > 0 ? stats.totals.handoffs / leads : 0;
  if (stats.totals.handoffs >= 3 && handoffRate >= 0.4) {
    suggestions.push({ level: "warning", title: "High handoff rate", detail: `${stats.totals.handoffs} handoffs detected. Improve AI knowledge, expectations, or routing so more inquiries can be resolved automatically.` });
  }
  if (campaign.budgetCents != null && campaign.budgetCents > 0 && stats.roi.spendCents === 0) {
    suggestions.push({ level: "info", title: "Budget set but spend not tracked", detail: "A budget is recorded, but no spend events were ingested. Track spend events (valueCents) to compare planned budget vs actual cost and ROI." });
  }
  if (suggestions.length === 0) {
    suggestions.push({ level: "info", title: "Insufficient signal yet", detail: "Not enough data to generate strong recommendations. Track impressions/clicks/spend/leads and conversion revenue to unlock ROI insights." });
  }
  return suggestions;
}

const SPEND_REVENUE_SQL = `COALESCE(SUM(CASE WHEN event_type = 'spend' THEN COALESCE((metadata->>'valueCents')::bigint, (metadata->>'costCents')::bigint, 0)
    WHEN event_type IN ('click','impression') THEN COALESCE((metadata->>'costCents')::bigint, 0)
    ELSE 0 END), 0)::bigint AS spend_cents,
  GREATEST(COALESCE(SUM(CASE WHEN event_type = 'converted' THEN COALESCE((metadata->>'valueCents')::bigint, (metadata->>'revenueCents')::bigint, 0)
    WHEN event_type = 'refunded' THEN -COALESCE((metadata->>'valueCents')::bigint, (metadata->>'revenueCents')::bigint, 0)
    ELSE 0 END), 0), 0)::bigint AS revenue_cents`;

export function moneyFromRows(rows: Array<{ currency: string; spend_cents: unknown; revenue_cents: unknown }>): CampaignMoney {
  const byCurrency = rows.map((r) => ({ currency: r.currency, spendCents: Number(r.spend_cents ?? 0), revenueCents: Number(r.revenue_cents ?? 0) }));
  return {
    spendCents: byCurrency.reduce((sum, r) => sum + r.spendCents, 0),
    revenueCents: byCurrency.reduce((sum, r) => sum + r.revenueCents, 0),
    byCurrency,
    // Summing different currencies into one money figure is invalid; the UI
    // must compare per-currency entries when this is true.
    mixedCurrency: new Set(byCurrency.map((r) => r.currency)).size > 1,
    currencyExplicit: byCurrency.length > 0 && byCurrency.every((r) => r.currency !== "UNKNOWN"),
  };
}

/**
 * `days` scopes every query to the requested period. Callers that label a
 * period (CampaignInsights.periodDays) MUST pass it so the label matches the
 * numbers; omitting it returns lifetime totals.
 */
async function moneyForCampaign(client: pg.PoolClient, campaignId: string, days?: number): Promise<CampaignMoney> {
  const { rows } = await client.query(
    `SELECT COALESCE(NULLIF(metadata->>'currency',''),'UNKNOWN') AS currency, ${SPEND_REVENUE_SQL}
     FROM tracking_events WHERE campaign_id = $1
       ${days ? `AND occurred_at >= now() - ($2::text || ' days')::interval` : ""} GROUP BY 1`,
    days ? [campaignId, days] : [campaignId],
  );
  return moneyFromRows(rows);
}

async function statsForCampaign(client: pg.PoolClient, campaignId: string, days?: number): Promise<CampaignStats> {
  const exists = await client.query("SELECT 1 FROM campaigns WHERE id = $1", [campaignId]);
  if (!exists.rows[0]) throw notFound("Campaign not found");
  const events = await client.query(
    `SELECT event_type, count(*)::int AS count FROM tracking_events WHERE campaign_id = $1
       ${days ? `AND occurred_at >= now() - ($2::text || ' days')::interval` : ""} GROUP BY event_type`,
    days ? [campaignId, days] : [campaignId],
  );
  const leads = await client.query(
    `SELECT status, count(*)::int AS count, coalesce(avg(score), 0) AS avg_score
     FROM campaign_leads WHERE campaign_id = $1
       ${days ? `AND created_at >= now() - ($2::text || ' days')::interval` : ""} GROUP BY status`,
    days ? [campaignId, days] : [campaignId],
  );
  const money = await moneyForCampaign(client, campaignId, days);
  return buildStats(campaignId, events.rows as any, leads.rows as any, money);
}

export async function getCampaignInsights(
  organizationId: string,
  userId: string | null,
  campaignId: string,
  query: InsightsQuery,
): Promise<CampaignInsights> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM campaigns WHERE id = $1", [campaignId]);
    if (!rows[0]) throw notFound("Campaign not found");
    const campaign = toCampaignDto(rows[0]);
    // Period-scoped so `periodDays` is truthful (the stats endpoint stays lifetime).
    const stats = await statsForCampaign(client, campaignId, query.days);
    const trend = await loadCampaignTrend(client, campaignId, query.days);
    const suggestions = buildSuggestions(campaign, stats, trend);
    return { campaign, periodDays: query.days, stats, trend, suggestions };
  });
}

export async function getCampaignsOverview(
  organizationId: string,
  userId: string | null,
  query: InsightsQuery,
): Promise<CampaignsOverview> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM campaigns ORDER BY updated_at DESC LIMIT 200");
    const campaigns = rows.map(toCampaignDto);
    const ids = campaigns.map((c) => c.id);
    const eventRows = await client.query(
      `SELECT campaign_id, event_type, count(*)::int AS count FROM tracking_events
       WHERE campaign_id = ANY($1::uuid[]) GROUP BY campaign_id, event_type`,
      [ids],
    );
    const leadRows = await client.query(
      `SELECT campaign_id, status, count(*)::int AS count, coalesce(avg(score), 0) AS avg_score
       FROM campaign_leads WHERE campaign_id = ANY($1::uuid[]) GROUP BY campaign_id, status`,
      [ids],
    );
    const moneyRows = await client.query(
      `SELECT campaign_id, COALESCE(NULLIF(metadata->>'currency',''),'UNKNOWN') AS currency, ${SPEND_REVENUE_SQL}
       FROM tracking_events WHERE campaign_id = ANY($1::uuid[]) GROUP BY campaign_id, 2`,
      [ids],
    );
    const eventMap = new Map<string, any[]>();
    for (const row of eventRows.rows) { const id = row.campaign_id as string; (eventMap.get(id) ?? eventMap.set(id, []).get(id)!).push(row); }
    const leadMap = new Map<string, any[]>();
    for (const row of leadRows.rows) { const id = row.campaign_id as string; (leadMap.get(id) ?? leadMap.set(id, []).get(id)!).push(row); }
    const moneyGroups = new Map<string, Array<{ currency: string; spend_cents: unknown; revenue_cents: unknown }>>();
    for (const row of moneyRows.rows) { const id = row.campaign_id as string; (moneyGroups.get(id) ?? moneyGroups.set(id, []).get(id)!).push(row); }
    const moneyMap = new Map<string, CampaignMoney>();
    for (const [id, group] of moneyGroups) moneyMap.set(id, moneyFromRows(group));
    const performances: CampaignPerformance[] = campaigns.map((campaign) => {
      const stats = buildStats(campaign.id, eventMap.get(campaign.id) ?? [], leadMap.get(campaign.id) ?? [], moneyMap.get(campaign.id));
      return { ...campaign, totals: stats.totals, leads: stats.leads, roi: stats.roi, performanceScore: performanceScore(stats), rank: null } as CampaignPerformance;
    });
    const ranked = [...performances].sort((a, b) => b.performanceScore - a.performanceScore || b.leads.total - a.leads.total);
    ranked.forEach((item, index) => { item.rank = index + 1; });
    const ranking = ranked.slice(0, query.limit);
    const leadsTotal = performances.reduce((sum, c) => sum + c.leads.total, 0);
    const conversions = performances.reduce((sum, c) => sum + (c.leads.byStatus.converted ?? 0), 0);
    const active = performances.filter((c) => c.status === "active").length;
    const avgConv = performances.length ? Math.round((performances.reduce((s, c) => s + c.leads.conversionRate, 0) / performances.length) * 10) / 10 : 0;
    const suggestions: CampaignSuggestion[] = [];
    const top = ranked[0];
    if (top && top.leads.total > 0) suggestions.push({ level: "success", title: "Top performer", detail: `"${top.name}" ranks #1 with performance score ${top.performanceScore}. Analyze its messaging/offer and replicate what works.` });
    const struggling = ranked.filter((c) => c.status === "active" && c.leads.total >= 3 && c.leads.conversionRate < 5).slice(0, 3);
    if (struggling.length) suggestions.push({ level: "warning", title: "Campaigns needing attention", detail: `${struggling.map((c) => c.name).join(", ")} have low conversion rates. Review targeting, follow-up, and qualification flow.` });
    const inactive = performances.filter((c) => c.status === "active" && c.leads.total === 0 && c.totals.clicks === 0 && c.totals.impressions === 0);
    if (inactive.length) suggestions.push({ level: "info", title: "Active campaigns without signal", detail: `${inactive.length} active campaign(s) show no tracked funnel activity. Confirm tracking/attribution is configured.` });
    if (!suggestions.length) suggestions.push({ level: "info", title: "No strong cross-campaign signal yet", detail: "Add tracking events and leads across campaigns to compare performance and generate recommendations." });
    return {
      periodDays: query.days,
      summary: { campaigns: performances.length, active, leads: leadsTotal, conversions, averageConversionRate: avgConv },
      ranking,
      suggestions,
    };
  });
}
