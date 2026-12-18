import { withTenantTransaction } from "../../db.js";
import { decryptSecret } from "../../utils/crypto.js";
import { parseMarketingConfig } from "./marketing.schemas.js";
import { env } from "../../config/env.js";

type Ga4Row = { dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> };
type CacheEntry = { expiresAt: number; value: any };
const reportCache = new Map<string, CacheEntry>();
const REPORT_TTL_MS = 5 * 60 * 1000;
const META_TTL_MS = 30 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
function cacheGet<T>(key: string): T | null { const v = reportCache.get(key); if (!v) return null; if (Date.now() > v.expiresAt) { reportCache.delete(key); return null; } return v.value as T; }
function cacheSet(key: string, value: any, ttl = REPORT_TTL_MS) {
  if (reportCache.size >= MAX_CACHE_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of reportCache) { if (v.expiresAt <= now) reportCache.delete(k); }
    if (reportCache.size >= MAX_CACHE_ENTRIES) { const first = reportCache.keys().next().value; if (first) reportCache.delete(first); }
  }
  reportCache.set(key, { expiresAt: Date.now() + ttl, value });
}
export function invalidateGa4ReportCache(organizationId: string) { for (const k of reportCache.keys()) if (k.includes(`:${organizationId}:`)) reportCache.delete(k); }

async function ga4Fetch(url: string, init: RequestInit): Promise<any> {
  let response: Response;
   try { response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) }); }
   catch { throw new Error("Google reporting is temporarily unreachable or timed out. Retry shortly; reconnecting is not required for a network failure."); }
  let body: any;
  try { body = await response.json(); } catch { throw new Error("Google Analytics returned an unreadable response."); }
  if (!response.ok) {
    if (url.endsWith('/token')) {
      if (body?.error === 'invalid_grant') throw new Error('Google refresh access was rejected (invalid_grant). Reconnect Google access to continue.');
      if (body?.error === 'invalid_client') throw new Error('Google OAuth app credentials were rejected. Ask the platform operator to check the app configuration.');
      throw new Error(response.status === 429 || response.status >= 500
        ? 'Google token service is temporarily unavailable. Retry shortly; no reconnection is needed yet.'
        : 'Google access could not be refreshed. Review the OAuth app and connection settings.');
    }
    const code = body?.error?.status || body?.error?.code;
    const msg = body?.error?.message || "";
    if (response.status === 401 || code === "UNAUTHENTICATED") throw new Error("Google Analytics access expired or is not valid. Reconnect read access to keep GA4 data showing in the dashboard.");
    if (response.status === 403 || code === "PERMISSION_DENIED") throw new Error("NEXUS does not have permission to read this Google Analytics property. Read access is required to show GA4 data in the dashboard.");
    if (response.status === 404 || code === "NOT_FOUND") throw new Error("The Google Analytics property could not be found. Check the saved property number.");
    if (response.status === 429 || code === "RESOURCE_EXHAUSTED") throw new Error("Google Analytics rate limit reached. Try again shortly.");
    throw new Error(msg ? `Google Analytics error: ${String(msg).slice(0, 180)}` : "Could not read Google Analytics data.");
  }
  return body;
}

/** In-flight request coalescing: identical concurrent provider calls share one HTTP request (quota protection). */
const inFlightTokenRequests = new Map<string, Promise<string>>();
const inFlightReports = new Map<string, Promise<any>>();

async function getAccessToken(config: Record<string, any>, secrets: Record<string, string>, tenantKey: string): Promise<string> {
  const clientId = (config.clientId || env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (secrets.clientSecret || env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  const refreshToken = (secrets.refreshToken || "").trim();
  if (clientId && clientSecret && refreshToken) {
    const cacheKey = `ga4:token:${tenantKey}`;
    const cached = cacheGet<string>(cacheKey);
    if (cached) return cached;
    // Concurrent dashboard + optimization loads must not each refresh the token.
    const pending = inFlightTokenRequests.get(cacheKey);
    if (pending) return pending;
    const job = (async () => {
      const auth = await ga4Fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
      });
      if (typeof auth?.access_token !== "string" || !auth.access_token) throw new Error("Google sign-in details could not be used. Read access is required to show GA4 data in the dashboard.");
      cacheSet(cacheKey, auth.access_token, Math.max(60_000, ((Number(auth.expires_in) || 3600) - 120) * 1000));
      return auth.access_token as string;
    })().finally(() => inFlightTokenRequests.delete(cacheKey));
    inFlightTokenRequests.set(cacheKey, job);
    return job;
  }
  // A refresh token exists but client credentials are missing: the stored
  // initial access token is almost certainly expired — never fall back to it
  // (that masked revocation behind endless 401s). Say what's wrong instead.
  if (refreshToken) throw new Error("Google sign-in configuration is incomplete (client credentials missing); reconnect Google Analytics in Analytics & ads setup.");
  if (secrets.accessToken) return secrets.accessToken;
  throw new Error("Read access to Google Analytics is required to show GA4 data in the dashboard. Connect read access in Analytics & ads setup.");
}

function rowsToObjects(report: any): Array<Record<string, string>> {
  const dims: string[] = (report?.dimensionHeaders ?? []).map((h: any) => h.name);
  const mets: string[] = (report?.metricHeaders ?? []).map((h: any) => h.name);
  return (report?.rows ?? []).map((r: Ga4Row) => {
    const obj: Record<string, string> = {};
    dims.forEach((d, i) => { obj[d] = r.dimensionValues?.[i]?.value ?? ""; });
    mets.forEach((m, i) => { obj[m] = r.metricValues?.[i]?.value ?? "0"; });
    return obj;
  });
}

async function runReport(token: string, propertyId: string, body: any): Promise<any> {
  // GA4 permits at most 10 metrics per request. Split dimensionless totals
  // only: joining grouped rows by position would produce incorrect results.
  if (body.metrics?.length > 10 && !body.dimensions?.length) {
    const parts: any[] = [];
    for (let i = 0; i < body.metrics.length; i += 10) {
      parts.push(await runReport(token, propertyId, { ...body, metrics: body.metrics.slice(i, i + 10) }));
    }
    const hasRows = parts.some(p => p.rows?.length);
    return {
      ...parts[0],
      metricHeaders: parts.flatMap(p => p.metricHeaders ?? []),
      rows: hasRows ? [{ metricValues: parts.flatMap(p => p.rows?.[0]?.metricValues ?? (p.metricHeaders ?? []).map(() => ({ value: "0" }))) }] : [],
      rowCount: hasRows ? 1 : 0,
    };
  }
  // Coalesce identical in-flight reports and back off once on a rate limit
  // (GA4 quota is per property; parallel dashboard loads otherwise burn it).
  const key = `${propertyId}:${JSON.stringify(body)}`;
  const pending = inFlightReports.get(key);
  if (pending) return pending;
  const job = (async () => {
    try {
      return await ga4Fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (!/rate limit/i.test(message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1200 + Math.floor(Math.random() * 800)));
      return await ga4Fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }
  })().finally(() => inFlightReports.delete(key));
  inFlightReports.set(key, job);
  return job;
}

function safeReport(token: string, propertyId: string, name: string, body: any, out: Record<string, any>, errors: string[]) {
  return runReport(token, propertyId, body)
    .then((r) => { out[name] = { dimensionHeaders: r.dimensionHeaders ?? [], metricHeaders: r.metricHeaders ?? [], rows: rowsToObjects(r), rowCount: r.rowCount ?? (r.rows?.length ?? 0), metadata: r.metadata ?? null }; })
    .catch((e) => { errors.push(`${name}: ${e instanceof Error ? e.message : "Could not load"}`); out[name] = null; });
}

function isGoogleSource(value: string) {
  const s = String(value || "").toLowerCase();
  return s.includes("google") || s.includes("youtube") || s.includes("gmail") || s.includes("adwords") || s === "cpc" || s.includes("paid search");
}

export async function getGa4DashboardReport(organizationId: string, userId: string | null, days = 30, refresh = false, detail: 'summary' | 'full' = 'full') {
  const normalizedDays = Math.max(1, Math.min(365, Math.floor(days)));
  const row = await withTenantTransaction(organizationId, userId, async (c) => (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='ga4'", [organizationId])).rows[0]);
  if (!row) return { connected: false, required: true, reportingAvailable: false, message: "Google Analytics is not connected. Connect it and grant read access to show GA4 data in the dashboard (required).", reports: {}, available: null, errors: [] as string[], capabilities: { googleConnectAvailable: true, readAccess: false } };
  let config: Record<string, any>;
  try { config = parseMarketingConfig("ga4", row.config) as Record<string, any>; }
  catch { return { connected: true, required: true, reportingAvailable: false, message: "Google account access may be connected, but your Google Analytics property details need to be saved. Add your Property number and Measurement ID, then check read access.", reports: {}, available: null, errors: ["Save Google Analytics property details"], capabilities: { readAccess: false, propertySelected: false } }; }
  let secrets: Record<string, string> = {};
  try { secrets = JSON.parse(decryptSecret(row.secrets_encrypted)); } catch { secrets = {}; }
  const propertyId = String(config.propertyId);
  const cacheKey = `ga4:report:${organizationId}:${propertyId}:${row.revision}:${normalizedDays}:${detail}:${new Date().toISOString().slice(0, 10)}`;
  const cached = refresh ? null : cacheGet<any>(cacheKey);
  if (cached) return { ...cached, cached: true, cache: { hit: true, ttlSeconds: Math.round(REPORT_TTL_MS / 1000) } };

  let accessToken: string;
  try { accessToken = await getAccessToken(config, secrets, `${organizationId}:${row.revision}`); }
  catch (e) { return { connected: true, required: true, reportingAvailable: false, propertyId: config.propertyId, measurementId: config.measurementId, message: e instanceof Error ? e.message : "Read access is required to show GA4 data in the dashboard.", reports: {}, available: null, errors: [e instanceof Error ? e.message : "Read access required"], capabilities: { readAccess: false, propertySelected: true } }; }

  const dateRange = { startDate: normalizedDays === 1 ? "today" : `${normalizedDays - 1}daysAgo`, endDate: "today" };
  const prevRange = { startDate: `${normalizedDays * 2 - 1}daysAgo`, endDate: `${normalizedDays}daysAgo` };
  const errors: string[] = [];
  const reports: Record<string, any> = {};
  let available: any = null;

  const metadataJob = (async () => { try {
    const metaKey = `ga4:meta:${organizationId}:${propertyId}`;
    available = cacheGet<any>(metaKey);
    if (!available && detail === 'full') {
      available = await ga4Fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}/metadata`, { headers: { authorization: `Bearer ${accessToken}` } });
      cacheSet(metaKey, available, META_TTL_MS);
    }
  } catch (e) { errors.push(`metadata: ${e instanceof Error ? e.message : "Could not load available metrics/dimensions"}`); } })();

  const overviewMetrics = ["totalUsers", "newUsers", "activeUsers", "sessions", "engagedSessions", "engagementRate", "averageSessionDuration", "screenPageViews", "screenPageViewsPerSession", "eventCount", "conversions", "totalRevenue"];
  const coreJobs = [
    safeReport(accessToken, propertyId, "overview", { dateRanges: [dateRange], metrics: overviewMetrics.map((name) => ({ name })) }, reports, errors),
    safeReport(accessToken, propertyId, "overviewPrevious", { dateRanges: [prevRange], metrics: overviewMetrics.map((name) => ({ name })) }, reports, errors),
    safeReport(accessToken, propertyId, "daily", { dateRanges: [dateRange], dimensions: [{ name: "date" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "screenPageViews" }, { name: "eventCount" }, { name: "conversions" }], orderBys: [{ dimension: { dimensionName: "date" } }] }, reports, errors),
    safeReport(accessToken, propertyId, "channels", { dateRanges: [dateRange], dimensions: [{ name: "sessionDefaultChannelGroup" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 30 }, reports, errors),
  ];
  await Promise.all(coreJobs);
  const detailJobs = detail === 'full' ? [
    safeReport(accessToken, propertyId, "events", { dateRanges: [dateRange], dimensions: [{ name: "eventName" }], metrics: [{ name: "eventCount" }, { name: "totalUsers" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "eventCount" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "pages", { dateRanges: [dateRange], dimensions: [{ name: "pagePath" }, { name: "pageTitle" }], metrics: [{ name: "screenPageViews" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "sources", { dateRanges: [dateRange], dimensions: [{ name: "sessionSource" }, { name: "sessionMedium" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "countries", { dateRanges: [dateRange], dimensions: [{ name: "country" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "totalUsers" }, desc: true }], limit: 30 }, reports, errors),
    safeReport(accessToken, propertyId, "devices", { dateRanges: [dateRange], dimensions: [{ name: "deviceCategory" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "totalUsers" }, desc: true }], limit: 20 }, reports, errors),
    safeReport(accessToken, propertyId, "landingPages", { dateRanges: [dateRange], dimensions: [{ name: "landingPagePlusQueryString" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 30 }, reports, errors),
    // Google/all-traffic focused additions
    safeReport(accessToken, propertyId, "firstUserAcquisition", { dateRanges: [dateRange], dimensions: [{ name: "firstUserSource" }, { name: "firstUserMedium" }, { name: "firstUserDefaultChannelGroup" }], metrics: [{ name: "newUsers" }, { name: "totalUsers" }, { name: "sessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "newUsers" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "campaigns", { dateRanges: [dateRange], dimensions: [{ name: "sessionCampaignName" }, { name: "sessionSourceMedium" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "googleAdsCampaigns", { dateRanges: [dateRange], dimensions: [{ name: "sessionGoogleAdsCampaignName" }, { name: "sessionSourceMedium" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "landingPageSourceMedium", { dateRanges: [dateRange], dimensions: [{ name: "landingPagePlusQueryString" }, { name: "sessionSource" }, { name: "sessionMedium" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 50 }, reports, errors),
  ] : [];
  await Promise.all(detailJobs);
  await metadataJob;

  const sourceRows = reports.sources?.rows ?? [];
  const googleTrafficSummary = detail === 'full' ? {
    rows: sourceRows.filter((r: any) => isGoogleSource(r.sessionSource) || isGoogleSource(r.sessionMedium)),
    note: "Filtered from GA4 source/medium report for rows that look like Google traffic. Use channels/sources for full context.",
  } : null;

  const availableMetrics = (available?.metrics ?? []).map((m: any) => ({ apiName: m.apiName, uiName: m.uiName, description: m.description, category: m.category, type: m.type }));
  const availableDimensions = (available?.dimensions ?? []).map((d: any) => ({ apiName: d.apiName, uiName: d.uiName, description: d.description, category: d.category }));

  const result = {
    connected: true,
    required: true,
    reportingAvailable: Boolean(reports.overview),
    propertyId,
    measurementId: config.measurementId,
    propertyDisplayName: config.propertyDisplayName ?? null,
    periodDays: normalizedDays,
    detailLevel: detail,
    dateRange,
    latestReportedDate: reports.daily?.rows?.at(-1)?.date ?? null,
    fetchedAt: new Date().toISOString(),
    cached: false,
    cache: { hit: false, ttlSeconds: Math.round(REPORT_TTL_MS / 1000) },
    reports: { ...reports, ...(googleTrafficSummary ? { googleTrafficSummary } : {}) },
    available: available ? { metrics: availableMetrics, dimensions: availableDimensions, metricCount: availableMetrics.length, dimensionCount: availableDimensions.length } : null,
    errors,
    capabilities: {
      readAccess: true,
      propertySelected: true,
      googleConnectAvailable: Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET),
      metadataExplorer: Boolean(available),
      searchConsoleAvailable: false,
      googleAdsReportingLive: false,
    },
    notes: [
      "Showing Google Analytics (GA4) report data for the connected property (read-only).",
      "Some reports may be unavailable for this property or API combination; unavailable reports are returned as null with per-report errors.",
      "GA4 data can be sampled, thresholded, or delayed depending on property settings and Google processing.",
      "Google Ads campaign details appear only when Google Ads is linked to GA4 and data is available.",
    ],
    note: "Showing Google Analytics (GA4) report data for the connected property (read-only). Metrics/dimensions listed are those available to this property via the GA4 API; standard report views are shown below.",
  };
  // Do not cache results that contain per-report errors (e.g. a transient 429)
  // for the full TTL — serve them once, then refetch.
  if (errors.length === 0) cacheSet(cacheKey, result);
  return result;
}
