import { withTenantTransaction } from "../../db.js";
import { decryptSecret } from "../../utils/crypto.js";
import { parseMarketingConfig } from "./marketing.schemas.js";
import { env } from "../../config/env.js";

type Ga4Row = { dimensionValues?: Array<{ value?: string }>; metricValues?: Array<{ value?: string }> };

async function ga4Fetch(url: string, init: RequestInit): Promise<any> {
  let response: Response;
  try { response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000) }); }
  catch { throw new Error("Could not reach Google Analytics. Check your internet connection and try again."); }
  let body: any;
  try { body = await response.json(); } catch { throw new Error("Google Analytics returned an unreadable response."); }
  if (!response.ok) {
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

async function getAccessToken(config: Record<string, any>, secrets: Record<string, string>): Promise<string> {
  const clientId = (config.clientId || env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (secrets.clientSecret || env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  const refreshToken = (secrets.refreshToken || "").trim();
  if (clientId && clientSecret && refreshToken) {
    const auth = await ga4Fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    });
    if (typeof auth?.access_token !== "string" || !auth.access_token) throw new Error("Google sign-in details could not be used. Read access is required to show GA4 data in the dashboard.");
    return auth.access_token;
  }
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
  return ga4Fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}:runReport`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function safeReport(token: string, propertyId: string, name: string, body: any, out: Record<string, any>, errors: string[]) {
  return runReport(token, propertyId, body)
    .then((r) => { out[name] = { dimensionHeaders: r.dimensionHeaders ?? [], metricHeaders: r.metricHeaders ?? [], rows: rowsToObjects(r), rowCount: r.rowCount ?? (r.rows?.length ?? 0), metadata: r.metadata ?? null }; })
    .catch((e) => { errors.push(`${name}: ${e instanceof Error ? e.message : "Could not load"}`); out[name] = null; });
}

export async function getGa4DashboardReport(organizationId: string, userId: string | null, days = 30) {
  const row = await withTenantTransaction(organizationId, userId, async (c) => (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='ga4'", [organizationId])).rows[0]);
  if (!row) return { connected: false, required: true, message: "Google Analytics is not connected. Connect it and grant read access to show GA4 data in the dashboard (required).", reports: {}, available: null, errors: [] as string[] };
  let config: Record<string, any>;
  try { config = parseMarketingConfig("ga4", row.config) as Record<string, any>; }
  catch { return { connected: true, required: true, message: "Google account access may be connected, but your Google Analytics property details need to be saved. Add your Property number and Measurement ID, then check read access.", reports: {}, available: null, errors: ["Save Google Analytics property details"] }; }
  let secrets: Record<string, string> = {};
  try { secrets = JSON.parse(decryptSecret(row.secrets_encrypted)); } catch { secrets = {}; }
  let accessToken: string;
  try { accessToken = await getAccessToken(config, secrets); }
  catch (e) { return { connected: true, required: true, propertyId: config.propertyId, measurementId: config.measurementId, message: e instanceof Error ? e.message : "Read access is required to show GA4 data in the dashboard.", reports: {}, available: null, errors: [e instanceof Error ? e.message : "Read access required"] }; }

  const propertyId = String(config.propertyId);
  const dateRange = { startDate: `${Math.max(1, Math.min(365, days))}daysAgo`, endDate: "today" };
  const prevRange = { startDate: `${Math.max(2, Math.min(365, days)) * 2}daysAgo`, endDate: `${Math.max(1, Math.min(365, days)) + 1}daysAgo` };
  const errors: string[] = [];
  const reports: Record<string, any> = {};
  let available: any = null;

  try {
    available = await ga4Fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${propertyId}/metadata`, { headers: { authorization: `Bearer ${accessToken}` } });
  } catch (e) { errors.push(`metadata: ${e instanceof Error ? e.message : "Could not load available metrics/dimensions"}`); }

  const overviewMetrics = ["totalUsers", "newUsers", "activeUsers", "sessions", "engagedSessions", "engagementRate", "averageSessionDuration", "screenPageViews", "screenPageViewsPerSession", "eventCount", "conversions", "totalRevenue"];
  const jobs = [
    safeReport(accessToken, propertyId, "overview", { dateRanges: [dateRange], metrics: overviewMetrics.map((name) => ({ name })) }, reports, errors),
    safeReport(accessToken, propertyId, "overviewPrevious", { dateRanges: [prevRange], metrics: overviewMetrics.map((name) => ({ name })) }, reports, errors),
    safeReport(accessToken, propertyId, "daily", { dateRanges: [dateRange], dimensions: [{ name: "date" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "screenPageViews" }, { name: "eventCount" }, { name: "conversions" }], orderBys: [{ dimension: { dimensionName: "date" } }] }, reports, errors),
    safeReport(accessToken, propertyId, "events", { dateRanges: [dateRange], dimensions: [{ name: "eventName" }], metrics: [{ name: "eventCount" }, { name: "totalUsers" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "eventCount" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "pages", { dateRanges: [dateRange], dimensions: [{ name: "pagePath" }, { name: "pageTitle" }], metrics: [{ name: "screenPageViews" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }], limit: 50 }, reports, errors),
    safeReport(accessToken, propertyId, "channels", { dateRanges: [dateRange], dimensions: [{ name: "sessionDefaultChannelGroup" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 30 }, reports, errors),
    safeReport(accessToken, propertyId, "sources", { dateRanges: [dateRange], dimensions: [{ name: "sessionSource" }, { name: "sessionMedium" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "conversions" }, { name: "totalRevenue" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 30 }, reports, errors),
    safeReport(accessToken, propertyId, "countries", { dateRanges: [dateRange], dimensions: [{ name: "country" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "totalUsers" }, desc: true }], limit: 30 }, reports, errors),
    safeReport(accessToken, propertyId, "devices", { dateRanges: [dateRange], dimensions: [{ name: "deviceCategory" }], metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "totalUsers" }, desc: true }], limit: 20 }, reports, errors),
    safeReport(accessToken, propertyId, "landingPages", { dateRanges: [dateRange], dimensions: [{ name: "landingPagePlusQueryString" }], metrics: [{ name: "sessions" }, { name: "totalUsers" }, { name: "engagedSessions" }, { name: "conversions" }], orderBys: [{ metric: { metricName: "sessions" }, desc: true }], limit: 30 }, reports, errors),
  ];
  await Promise.all(jobs);

  const availableMetrics = (available?.metrics ?? []).map((m: any) => ({ apiName: m.apiName, uiName: m.uiName, description: m.description, category: m.category, type: m.type }));
  const availableDimensions = (available?.dimensions ?? []).map((d: any) => ({ apiName: d.apiName, uiName: d.uiName, description: d.description, category: d.category }));

  return {
    connected: true,
    required: true,
    propertyId,
    measurementId: config.measurementId,
    periodDays: days,
    fetchedAt: new Date().toISOString(),
    reports,
    available: available ? { metrics: availableMetrics, dimensions: availableDimensions, metricCount: availableMetrics.length, dimensionCount: availableDimensions.length } : null,
    errors,
    note: "Showing Google Analytics (GA4) report data for the connected property (read-only). Metrics/dimensions listed are those available to this property via the GA4 API; standard report views are shown below.",
  };
}
