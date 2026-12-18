import { withTenantTransaction } from "../../db.js";
import { decryptSecret } from "../../utils/crypto.js";
import { env } from "../../config/env.js";
import { summarizeMetaActions } from "./meta-metrics.js";

type CacheEntry = { expiresAt: number; value: any };
const reportCache = new Map<string, CacheEntry>();
const REPORT_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

function cacheGet(key: string) {
  const entry = reportCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) { reportCache.delete(key); return null; }
  return entry.value;
}
function cacheSet(key: string, value: any, ttlMs = REPORT_TTL_MS) {
  if (reportCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = reportCache.keys().next().value;
    if (oldest) reportCache.delete(oldest);
  }
  reportCache.set(key, { expiresAt: Date.now() + ttlMs, value });
}

function normalizeAct(id: string) { return String(id || "").replace(/^act_/, "").trim(); }

async function graphGet(path: string, accessToken: string, params: Record<string, string> = {}) {
  const url = new URL(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path.replace(/^\/+/, "")}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), { headers: { authorization: `Bearer ${accessToken}` }, redirect: "error", signal: AbortSignal.timeout(15000) });
  let body: any; try { body = await res.json(); } catch { body = {}; }
  if (!res.ok) {
    const msg = body?.error?.message || `Meta API error (HTTP ${res.status})`;
    const code = body?.error?.code;
    const err: any = new Error(String(msg).slice(0, 300));
    err.status = res.status; err.code = code; err.meta = body?.error;
    throw err;
  }
  return body;
}

function num(v: any) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

export async function getMetaAdsReport(organizationId: string, userId: string | null, days = 28) {
  const normalizedDays = Math.max(1, Math.min(90, Math.floor(days)));
  const row = await withTenantTransaction(organizationId, userId, async (c) =>
    (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'", [organizationId])).rows[0]);
  if (!row) return { connected: false, reportingAvailable: false, message: "Meta Ads is not connected. Connect it to see read-only ad performance in NEXUS.", reports: {}, capabilities: { connectAvailable: Boolean(env.WHATSAPP_APP_ID && env.WHATSAPP_APP_SECRET), readAccess: false } };

  let config: any = {}; let secrets: Record<string, string> = {};
  try { config = row.config && typeof row.config === "object" ? row.config : {}; } catch { config = {}; }
  try { secrets = row.secrets_encrypted ? JSON.parse(decryptSecret(row.secrets_encrypted)) : {}; } catch { secrets = {}; }
  const accessToken = String(secrets.accessToken || "").trim();
  const adAccountId = normalizeAct(String(config.adAccountId || ""));
  if (!accessToken) return { connected: true, reportingAvailable: false, message: "Meta Ads is saved but read access is missing. Connect with Meta or add a read-only access token.", reports: {}, capabilities: { connectAvailable: Boolean(env.WHATSAPP_APP_ID && env.WHATSAPP_APP_SECRET), readAccess: false } };
  if (!adAccountId) return { connected: true, reportingAvailable: false, message: "Select a Meta ad account to see reporting.", reports: {}, capabilities: { connectAvailable: Boolean(env.WHATSAPP_APP_ID && env.WHATSAPP_APP_SECRET), readAccess: Boolean(accessToken) } };

  const cacheKey = `${organizationId}:meta_ads:${adAccountId}:${normalizedDays}:${row.revision}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  // Meta time_range is inclusive on both ends: days=N must span N calendar
  // days (today-(N-1) .. today), not N+1.
  const since = new Date(Date.now() - (normalizedDays - 1) * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const until = new Date().toISOString().slice(0, 10);
  const timeRange = JSON.stringify({ since, until });

  const warnings: string[] = [];
  const safe = async <T,>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn(); } catch (e: any) {
      warnings.push(`${name}: ${String(e?.message || "Could not load").slice(0, 200)}`);
      return null;
    }
  };

  const account = await safe("account", () => graphGet(`act_${adAccountId}`, accessToken, { fields: "id,account_id,name,account_status,currency,timezone_name,business_name,amount_spent,balance" }));
  const insights = await safe("insights", () => graphGet(`act_${adAccountId}/insights`, accessToken, {
    fields: "spend,impressions,reach,clicks,ctr,cpc,cpm,actions,action_values,date_start,date_stop",
    time_range: timeRange,
    level: "account",
    limit: "1",
  }));
  const campaigns = await safe("campaigns", () => graphGet(`act_${adAccountId}/campaigns`, accessToken, {
    fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget",
    limit: "25",
  }));
  const campaignInsights = await safe("campaign_insights", () => graphGet(`act_${adAccountId}/insights`, accessToken, {
    fields: "campaign_id,campaign_name,spend,impressions,reach,clicks,ctr,cpc,cpm,actions",
    time_range: timeRange,
    level: "campaign",
    limit: "25",
  }));

  const overviewRow = insights?.data?.[0] || null;
  const actionCount = (actions: any[], type: "lead" | "purchase") => summarizeMetaActions(actions)[type === "lead" ? "leads" : "purchases"];
  const overview = overviewRow ? {
    spend: num(overviewRow.spend),
    impressions: num(overviewRow.impressions),
    reach: num(overviewRow.reach),
    clicks: num(overviewRow.clicks),
    ctr: num(overviewRow.ctr),
    cpc: num(overviewRow.cpc),
    cpm: num(overviewRow.cpm),
    leads: actionCount(overviewRow.actions || [], "lead"),
    purchases: actionCount(overviewRow.actions || [], "purchase"),
    conversions: summarizeMetaActions(overviewRow.actions).conversions,
    dateStart: overviewRow.date_start,
    dateStop: overviewRow.date_stop,
  } : null;

  const campaignRows = (campaignInsights?.data || []).map((r: any) => ({
    campaignId: r.campaign_id,
    campaignName: r.campaign_name,
    spend: num(r.spend),
    impressions: num(r.impressions),
    reach: num(r.reach),
    clicks: num(r.clicks),
    ctr: num(r.ctr),
    cpc: num(r.cpc),
    cpm: num(r.cpm),
    leads: actionCount(r.actions || [], "lead"),
    purchases: actionCount(r.actions || [], "purchase"),
  }));

  if ((campaignInsights?.data || []).length >= 25) {
    warnings.push("Campaign breakdown is limited to the first 25 campaigns returned by Meta; campaign totals and shares may be partial.");
  }

  const result = {
    connected: true,
    // Availability requires an actual overview row. An account payload alone
    // (with failed insights) must not be presented as reporting data — that
    // produced authoritative-looking $0 figures during outages.
    reportingAvailable: Boolean(overview),
    message: warnings.length ? "Some Meta Ads data could not be loaded. Showing available read-only data." : "Read-only Meta Ads data loaded. Conversion events count reported leads and purchases only; attribution and deduplication may differ from your CRM.",
    account: account ? {
      id: account.id, accountId: account.account_id, name: account.name, status: account.account_status,
      currency: account.currency, timezone: account.timezone_name, businessName: account.business_name,
    } : null,
    reports: { overview, campaigns: campaignRows, campaignCatalog: (campaigns?.data || []).slice(0, 25).map((c: any) => ({ id: c.id, name: c.name, status: c.status, effectiveStatus: c.effective_status, objective: c.objective })) },
    warnings,
    capabilities: { connectAvailable: Boolean(env.WHATSAPP_APP_ID && env.WHATSAPP_APP_SECRET), readAccess: true, liveSync: false, livePublishing: false },
    checkedAt: new Date().toISOString(),
    window: { days: normalizedDays, since, until },
  };
  // Never cache partial/error results for the full TTL: a transient Meta
  // failure would otherwise be served as fresh data for minutes.
  if (warnings.length === 0) cacheSet(cacheKey, result);
  return result;
}
