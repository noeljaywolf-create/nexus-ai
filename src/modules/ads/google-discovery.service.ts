import { withTenantTransaction } from "../../db.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";
import { badRequest, conflict, forbidden, notFound, rateLimited, serviceUnavailable } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { getGoogleAccessTokenFromSecrets } from "./google-oauth.service.js";
import { parseMarketingConfig } from "./marketing.schemas.js";

type CacheEntry = { expiresAt: number; value: any };
const cache = new Map<string, CacheEntry>();
const TTL_MS = 60_000;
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
function cacheDelPrefix(prefix: string) { for (const k of cache.keys()) if (k.startsWith(prefix)) cache.delete(k); }

async function googleJson(url: string, token: string, init: RequestInit = {}): Promise<any> {
  let response: Response;
  try { response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(15000), headers: { ...(init.headers || {}), authorization: `Bearer ${token}` } }); }
  catch { throw serviceUnavailable("Could not reach Google. Check your connection and try again."); }
  let body: any; try { body = await response.json(); } catch { body = {}; }
  if (!response.ok) {
    const code = body?.error?.status || body?.error?.code;
    const msg = body?.error?.message || "";
    if (response.status === 401 || code === "UNAUTHENTICATED") throw conflict("Google access expired or is not valid. Reconnect Google access and try again.");
    if (response.status === 403 || code === "PERMISSION_DENIED") throw forbidden(msg?.toLowerCase().includes("insufficient") ? "Additional Google permission is required. Reconnect Google access and approve the requested permission." : "Google denied access. Check account permissions and try again.");
    if (response.status === 429 || code === "RESOURCE_EXHAUSTED") throw rateLimited("Google rate limit reached. Please wait a moment and try again.");
    if (response.status >= 500) throw serviceUnavailable("Google is temporarily unavailable. Retry shortly.");
    // Expected provider/permission states are controlled 4xx, never 500.
    throw conflict(msg ? `Google error: ${String(msg).slice(0, 180)}` : "Could not read Google data.");
  }
  return body;
}

async function getGa4Token(organizationId: string, userId: string | null) {
  const row = await withTenantTransaction(organizationId, userId, async (c) => (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='ga4'", [organizationId])).rows[0]);
  if (!row) throw notFound("Connect Google Analytics first.");
  let secrets: Record<string, string> = {};
  try { secrets = JSON.parse(decryptSecret(row.secrets_encrypted)); } catch { secrets = {}; }
  const config = (row.config && typeof row.config === "object") ? row.config as Record<string, any> : {};
  const token = await getGoogleAccessTokenFromSecrets(config, secrets);
  return { row, config, secrets, token };
}

async function listDataStreams(token: string, propertyName: string) {
  // propertyName like properties/123
  const out: any[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < 5; i++) {
    const url = new URL(`https://analyticsadmin.googleapis.com/v1beta/${propertyName}/dataStreams`);
    url.searchParams.set("pageSize", "200");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const body = await googleJson(url.toString(), token);
    for (const s of body?.dataStreams ?? []) {
      out.push({
        name: s.name ?? null,
        displayName: s.displayName ?? null,
        type: s.type ?? null,
        measurementId: s.webStreamData?.measurementId ?? null,
        defaultUri: s.webStreamData?.defaultUri ?? null,
        streamId: typeof s.name === "string" ? s.name.split("/").pop() : null,
      });
    }
    pageToken = body?.nextPageToken || undefined;
    if (!pageToken) break;
  }
  return out;
}

export async function listGa4Properties(organizationId: string, userId: string | null, options?: { includeStreams?: boolean }) {
  const includeStreams = options?.includeStreams !== false;
  const cacheKey = `ga4:props:${organizationId}:${includeStreams ? 1 : 0}`;
  const cached = cacheGet<any>(cacheKey);
  if (cached) return { ...cached, cached: true };
  const { token } = await getGa4Token(organizationId, userId);
  const accounts: any[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < 10; i++) {
    const url = new URL("https://analyticsadmin.googleapis.com/v1beta/accountSummaries");
    url.searchParams.set("pageSize", "200");
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const body = await googleJson(url.toString(), token);
    for (const a of body?.accountSummaries ?? []) {
      const accountId = String(a.account || "").replace(/^accounts\//, "") || null;
      const properties = [] as any[];
      for (const p of a.propertySummaries ?? []) {
        const propertyName = String(p.property || "");
        const propertyId = propertyName.replace(/^properties\//, "") || null;
        properties.push({
          property: propertyName,
          propertyId,
          displayName: p.displayName ?? null,
          propertyType: p.propertyType ?? null,
          parent: p.parent ?? null,
        });
      }
      accounts.push({
        account: a.account ?? null,
        accountId,
        displayName: a.displayName ?? null,
        properties,
      });
    }
    pageToken = body?.nextPageToken || undefined;
    if (!pageToken) break;
  }

  // Fetch streams for properties (bounded). This makes selection low-stress.
  if (includeStreams) {
    const allProps = accounts.flatMap((a) => a.properties.map((p: any) => ({ account: a, property: p })));
    const limit = 50; // avoid excessive calls; enough for most orgs
    const slice = allProps.slice(0, limit);
    await Promise.all(slice.map(async ({ property }) => {
      if (!property.property) return;
      try { property.dataStreams = await listDataStreams(token, property.property); }
      catch (e: any) { property.dataStreams = []; property.dataStreamsError = e?.message || "Could not load data streams."; }
      // convenience: first web measurement id
      const web = (property.dataStreams || []).find((s: any) => s.type === "WEB_DATA_STREAM" && s.measurementId);
      property.measurementId = web?.measurementId ?? (property.dataStreams || []).find((s: any) => s.measurementId)?.measurementId ?? null;
    }));
    if (allProps.length > limit) {
      for (const { property } of allProps.slice(limit)) { property.dataStreams = []; property.dataStreamsOmitted = true; }
    }
  }

  const result = {
    connected: true,
    provider: "ga4",
    fetchedAt: new Date().toISOString(),
    accounts,
    propertyCount: accounts.reduce((n, a) => n + a.properties.length, 0),
    note: "Read-only Google Analytics properties accessible by the connected Google account. Select a property to save its details.",
  };
  cacheSet(cacheKey, result);
  return { ...result, cached: false };
}

export async function selectGa4Property(organizationId: string, userId: string, input: { propertyId: string; measurementId?: string | undefined; displayName?: string | undefined; accountDisplayName?: string | undefined }) {
  const propertyId = String(input.propertyId || "").replace(/^properties\//, "").trim();
  if (!/^\d{1,30}$/.test(propertyId)) throw badRequest("Select a valid Google Analytics property.");
  const measurementId = String(input.measurementId || "").trim().toUpperCase();
  if (measurementId && !/^G-[A-Z0-9]+$/.test(measurementId)) throw badRequest("Use a valid GA4 measurement ID (G-...).");

  return withTenantTransaction(organizationId, userId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${organizationId}:marketing:ga4`]);
    const old = (await client.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='ga4' FOR UPDATE", [organizationId])).rows[0];
    if (!old) throw notFound("Connect Google Analytics first, then select a property.");
    let secrets: Record<string, string> = {};
    try { secrets = JSON.parse(decryptSecret(old.secrets_encrypted)); } catch { secrets = {}; }
    const existingConfig = (old.config && typeof old.config === "object") ? { ...(old.config as Record<string, any>) } : {};
    const nextConfig: Record<string, any> = {
      ...existingConfig,
      propertyId,
      ...(measurementId ? { measurementId } : {}),
      ...(input.displayName ? { propertyDisplayName: String(input.displayName).trim().slice(0, 300) } : {}),
      ...(input.accountDisplayName ? { accountDisplayName: String(input.accountDisplayName).trim().slice(0, 300) } : {}),
    };
    // Ensure mappings exists as schema expects
    if (!Array.isArray(nextConfig.mappings)) nextConfig.mappings = [];
    // Validate with schema (preserves existing fields, enforces formats)
    const parsed = parseMarketingConfig("ga4", nextConfig) as Record<string, any>;
    const { rows } = await client.query(`INSERT INTO marketing_integrations (organization_id,provider,config,secrets_encrypted) VALUES ($1,'ga4',$2,$3)
      ON CONFLICT (organization_id,provider) DO UPDATE SET config=$2, secrets_encrypted=$3, revision=marketing_integrations.revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now() RETURNING *`, [organizationId, JSON.stringify(parsed), encryptSecret(JSON.stringify(secrets))]);
    await recordAudit({ organizationId, actorUserId: userId, action: "marketing.ga4_property_selected", resourceType: "marketing_integration", metadata: { provider: "ga4", propertyId, hasMeasurementId: Boolean(measurementId), revision: rows[0].revision } }, client);
    cacheDelPrefix(`ga4:props:${organizationId}:`);
    cacheDelPrefix(`ga4:report:${organizationId}:`);
    return { ok: true, provider: "ga4", propertyId, measurementId: parsed.measurementId ?? null, propertyDisplayName: parsed.propertyDisplayName ?? null, accountDisplayName: parsed.accountDisplayName ?? null, revision: rows[0].revision };
  });
}