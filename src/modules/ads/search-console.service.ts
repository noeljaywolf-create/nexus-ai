import { withTenantTransaction } from "../../db.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";
import { AppError, badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { getGoogleAccessTokenFromSecrets } from "./google-oauth.service.js";
import { parseMarketingConfig } from "./marketing.schemas.js";

type CacheEntry = { expiresAt: number; value: any };
const cache = new Map<string, CacheEntry>();
const TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
function cacheGet<T>(key: string): T | null { const v = cache.get(key); if (!v) return null; if (Date.now() > v.expiresAt) { cache.delete(key); return null; } return v.value as T; }
function cacheSet(key: string, value: any, ttl = TTL_MS) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of cache) { if (v.expiresAt <= now) cache.delete(k); }
    if (cache.size >= MAX_CACHE_ENTRIES) { const first = cache.keys().next().value; if (first) cache.delete(first); }
  }
  cache.set(key, { expiresAt: Date.now() + ttl, value });
}
function delPrefix(prefix: string) { for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k); }

export function searchConsoleProviderError(status: number, body: any): AppError {
  const reasons = [...(body?.error?.errors ?? []).map((e: any) => e.reason), ...(body?.error?.details ?? []).map((e: any) => e.reason)];
  if (reasons.includes('SERVICE_DISABLED') || reasons.includes('accessNotConfigured')) {
    return new AppError(503, 'Search Console needs one-time platform setup: enable the Google Search Console API in the Google Cloud project that owns the NEXUS OAuth client, then retry Pick your site.', 'SEARCH_CONSOLE_API_DISABLED');
  }
  if (status === 401) return badRequest('Google access expired or was revoked. Reconnect Search Console and try again.', 'SEARCH_CONSOLE_RECONNECT_REQUIRED');
  if (status === 403) {
    const missingScope = reasons.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') || reasons.includes('insufficientPermissions');
    return new AppError(403, missingScope ? 'Reconnect Search Console and approve the requested read-only permission.' : 'Google denied Search Console access. Check that this Google account has access to the site.', missingScope ? 'SEARCH_CONSOLE_SCOPE_REQUIRED' : 'SEARCH_CONSOLE_ACCESS_DENIED');
  }
  if (status === 404) return notFound('Search Console site was not found. Choose your site again.');
  if (status === 429) return new AppError(429, 'Google rate limit reached. Please wait a moment and try again.', 'SEARCH_CONSOLE_RATE_LIMIT');
  return new AppError(502, 'Google could not return Search Console data. Please try again shortly.', 'SEARCH_CONSOLE_PROVIDER_ERROR');
}

async function googleJson(url: string, token: string, init: RequestInit = {}): Promise<any> {
  let response: Response;
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` };
  if (init.body && !headers["content-type"]) headers["content-type"] = "application/json";
  try { response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000), headers }); }
  catch { throw new AppError(503, "Could not reach Google. Check your connection and try again.", 'SEARCH_CONSOLE_UNAVAILABLE'); }
  let body: any; try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) {
    throw searchConsoleProviderError(response.status, body);
  }
  return body;
}

async function getScToken(organizationId: string, userId: string | null) {
  const row = await withTenantTransaction(organizationId, userId, async (c) => (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='search_console'", [organizationId])).rows[0]);
  if (!row) throw notFound("Connect Search Console first.");
  let secrets: Record<string, string> = {};
  try { secrets = JSON.parse(decryptSecret(row.secrets_encrypted)); } catch { secrets = {}; }
  const config = (row.config && typeof row.config === "object") ? row.config as Record<string, any> : {};
  let token: string;
  try { token = await getGoogleAccessTokenFromSecrets(config, secrets); }
  catch { throw badRequest('Google read access could not be refreshed. Reconnect Search Console and try again.', 'SEARCH_CONSOLE_RECONNECT_REQUIRED'); }
  return { row, config, secrets, token };
}

export async function listSearchConsoleSites(organizationId: string, userId: string | null) {
  const cacheKey = `sc:sites:${organizationId}`;
  const cached = cacheGet<any>(cacheKey);
  if (cached) return { ...cached, cached: true };
  const { token } = await getScToken(organizationId, userId);
  const body = await googleJson("https://www.googleapis.com/webmasters/v3/sites", token);
  const sites = (body?.siteEntry ?? []).map((s: any) => ({ siteUrl: s.siteUrl, permissionLevel: s.permissionLevel ?? null }));
  const result = { connected: true, provider: "search_console", fetchedAt: new Date().toISOString(), sites, note: "Read-only Search Console sites accessible by the connected Google account. Select the site to show in NEXUS." };
  cacheSet(cacheKey, result, 60_000);
  return { ...result, cached: false };
}

export async function selectSearchConsoleSite(organizationId: string, userId: string, input: { siteUrl: string; displayName?: string | undefined }) {
  const siteUrl = String(input.siteUrl || "").trim();
  if (!siteUrl) throw badRequest("Select a valid Search Console site.");
  return withTenantTransaction(organizationId, userId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${organizationId}:marketing:search_console`]);
    const old = (await client.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='search_console' FOR UPDATE", [organizationId])).rows[0];
    if (!old) throw notFound("Connect Search Console first, then select a site.");
    let secrets: Record<string, string> = {};
    try { secrets = JSON.parse(decryptSecret(old.secrets_encrypted)); } catch { secrets = {}; }
    const existingConfig = (old.config && typeof old.config === "object") ? { ...(old.config as Record<string, any>) } : {};
    const nextConfig: Record<string, any> = { ...existingConfig, siteUrl, mappings: Array.isArray(existingConfig.mappings) ? existingConfig.mappings : [] };
    const parsed = parseMarketingConfig("search_console", nextConfig) as Record<string, any>;
    const { rows } = await client.query(`INSERT INTO marketing_integrations (organization_id,provider,config,secrets_encrypted) VALUES ($1,'search_console',$2,$3)
      ON CONFLICT (organization_id,provider) DO UPDATE SET config=$2, secrets_encrypted=$3, revision=marketing_integrations.revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now() RETURNING *`, [organizationId, JSON.stringify(parsed), encryptSecret(JSON.stringify(secrets))]);
    await recordAudit({ organizationId, actorUserId: userId, action: "marketing.search_console_site_selected", resourceType: "marketing_integration", metadata: { provider: "search_console", siteUrl, revision: rows[0].revision } }, client);
    delPrefix(`sc:${organizationId}:`);
    return { ok: true, provider: "search_console", siteUrl: parsed.siteUrl, revision: rows[0].revision };
  });
}

export async function getSearchConsoleReport(organizationId: string, userId: string | null, days = 28) {
  const normalizedDays = Math.max(1, Math.min(365, Math.floor(days)));
  const row = await withTenantTransaction(organizationId, userId, async (c) => (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='search_console'", [organizationId])).rows[0]);
  if (!row) return { connected: false, required: false, reportingAvailable: false, provider: "search_console", message: "Search Console is not connected. Connect it to see Google search queries, clicks, impressions, CTR, and position.", reports: {}, errors: [] as string[] };
  let config: Record<string, any>;
  try { config = parseMarketingConfig("search_console", row.config) as Record<string, any>; }
  catch { return { connected: true, required: false, reportingAvailable: false, provider: "search_console", message: "Search Console is connected, but no site is selected yet. Select a site to view search performance.", reports: {}, errors: ["Select Search Console site"] }; }
  let secrets: Record<string, string> = {};
  try { secrets = JSON.parse(decryptSecret(row.secrets_encrypted)); } catch { secrets = {}; }
  const siteUrl = String(config.siteUrl);
  const cacheKey = `sc:report:${organizationId}:${siteUrl}:${normalizedDays}`;
  const cached = cacheGet<any>(cacheKey);
  if (cached) return { ...cached, cached: true };

  let token: string;
  try { token = await getGoogleAccessTokenFromSecrets(config, secrets); }
  catch (e: any) { return { connected: true, required: false, reportingAvailable: false, provider: "search_console", siteUrl, message: e?.message || "Reconnect Google access to view Search Console data.", reports: {}, errors: [e?.message || "Read access required"] }; }

  const end = new Date(); end.setDate(end.getDate() - 1); // SC data usually has delay
  const start = new Date(end); start.setDate(end.getDate() - normalizedDays + 1);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const startDate = fmt(start), endDate = fmt(end);
  const errors: string[] = [];
  const reports: Record<string, any> = {};

  const run = async (name: string, dimensions: string[], rowLimit = 50) => {
    try {
      const body = await googleJson(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, token, {
        method: "POST",
        body: JSON.stringify({ startDate, endDate, dimensions, rowLimit, type: "web" }),
      });
      reports[name] = {
        dimensionHeaders: dimensions.map((d) => ({ name: d })),
        metricHeaders: ["clicks", "impressions", "ctr", "position"].map((n) => ({ name: n })),
        rows: (body?.rows ?? []).map((r: any) => {
          const obj: Record<string, any> = {};
          dimensions.forEach((d, i) => { obj[d] = r.keys?.[i] ?? ""; });
          obj.clicks = r.clicks ?? 0; obj.impressions = r.impressions ?? 0; obj.ctr = r.ctr ?? 0; obj.position = r.position ?? 0;
          return obj;
        }),
        rowCount: (body?.rows ?? []).length,
      };
    } catch (e: any) { errors.push(`${name}: ${e?.message || "Could not load"}`); reports[name] = null; }
  };

  await Promise.all([
    run("queries", ["query"], 100),
    run("pages", ["page"], 100),
    run("countries", ["country"], 50),
    run("devices", ["device"], 20),
    run("daily", ["date"], Math.min(normalizedDays, 365)),
  ]);

  // overview totals by querying without dimensions
  let overview: any = null;
  try {
    const body = await googleJson(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, token, {
      method: "POST", body: JSON.stringify({ startDate, endDate, type: "web", rowLimit: 1 }),
    });
    const r = body?.rows?.[0];
    overview = r ? { clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 } : { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  } catch (e: any) { errors.push(`overview: ${e?.message || "Could not load"}`); }

  const result = {
    connected: true,
    required: false,
    // Only claim reporting is available when the overview query actually
    // returned (a genuine zero-row response yields a zero overview object).
    reportingAvailable: overview != null,
    provider: "search_console",
    siteUrl,
    periodDays: normalizedDays,
    startDate,
    endDate,
    fetchedAt: new Date().toISOString(),
    cached: false,
    overview,
    reports,
    errors,
    notes: [
      "Search Console data is read-only and shows Google Search performance for the selected site.",
      "Search Console data may be delayed and is not identical to GA4 session data.",
      "Queries/impressions/clicks/CTR/position come from Search Console, not GA4.",
    ],
  };
  if (errors.length === 0) cacheSet(cacheKey, result);
  return result;
}
