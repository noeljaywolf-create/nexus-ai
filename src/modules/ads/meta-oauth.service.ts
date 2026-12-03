import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { withTenantTransaction } from "../../db.js";
import { encryptSecret, decryptSecret } from "../../utils/crypto.js";
import { badRequest } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";

export type MetaOAuthProvider = "meta_ads";
type OAuthState = { orgId: string; userId: string; provider: MetaOAuthProvider; purpose: "connect" | "publish"; nonce: string; exp: number; returnTo?: string };

const signKey = () => env.SECRETS_ENCRYPTION_KEY || env.JWT_SECRET;
function b64url(buf: Buffer | string) { return Buffer.from(buf).toString("base64url"); }
function fromB64url(s: string) { return Buffer.from(s, "base64url").toString("utf8"); }

function isSafeHost(host: string) {
  return /^[a-z0-9.-]+(?::\d{2,5})?$/i.test(host) && !host.includes("..");
}

function useDedicatedMetaAdsApp() {
  return Boolean((env.META_ADS_APP_ID || "").trim() || (env.META_ADS_APP_SECRET || "").trim());
}
export function metaAppId() {
  const dedicated = (env.META_ADS_APP_ID || "").trim();
  if (dedicated) return dedicated;
  if (useDedicatedMetaAdsApp()) return "";
  return (env.WHATSAPP_APP_ID || "").trim();
}
export function metaAppSecret() {
  const dedicated = (env.META_ADS_APP_SECRET || "").trim();
  if (dedicated) return dedicated;
  if (useDedicatedMetaAdsApp()) return "";
  return (env.WHATSAPP_APP_SECRET || "").trim();
}
export function metaConnectAvailable() { return Boolean(metaAppId() && metaAppSecret()); }

export function metaRedirectUri(requestHost?: string, requestProtocol?: string) {
  if (env.API_PUBLIC_URL) return new URL("/api/v1/ads/oauth/meta/callback", env.API_PUBLIC_URL).toString();
  if (env.NODE_ENV === "production") throw badRequest("Meta Connect is not configured on this server. Contact your administrator.");
  const host = typeof requestHost === "string" && isSafeHost(requestHost.trim()) ? requestHost.trim() : `127.0.0.1:${env.PORT}`;
  const proto = requestProtocol === "https" ? "https" : "http";
  return `${proto}://${host}/api/v1/ads/oauth/meta/callback`;
}

export function createOAuthState(payload: Omit<OAuthState, "nonce" | "exp">, ttlMs = 10 * 60 * 1000) {
  const state: OAuthState = { ...payload, nonce: randomBytes(16).toString("hex"), exp: Date.now() + ttlMs };
  const body = b64url(JSON.stringify(state));
  const sig = createHmac("sha256", signKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthState(raw: string): OAuthState {
  const [body, sig] = String(raw || "").split(".");
  if (!body || !sig) throw badRequest("Invalid or expired Meta connection request. Please try again.");
  const expected = createHmac("sha256", signKey()).update(body).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw badRequest("Invalid or expired Meta connection request. Please try again.");
  let state: OAuthState;
  try { state = JSON.parse(fromB64url(body)); } catch { throw badRequest("Invalid or expired Meta connection request. Please try again."); }
  if (!state?.orgId || !state?.userId || state.provider !== "meta_ads" || !["connect", "publish"].includes(state.purpose)) throw badRequest("Invalid Meta connection request. Please try again.");
  if (!state.exp || Date.now() > state.exp) throw badRequest("Meta connection request expired. Please try again.");
  return state;
}

export function scopeForMetaProvider(_provider: MetaOAuthProvider) {
  // Read-only reporting for now. No ads_management/publishing.
  return "ads_read";
}

export function buildMetaAuthUrl(input: { orgId: string; userId: string; redirectUri: string; returnTo?: string; purpose?: "connect" | "publish" }) {
  const appId = metaAppId();
  if (!appId) throw badRequest("Meta Connect is not set up on this server yet. A one-time platform setup is required.");
  const payload: Omit<OAuthState, "nonce" | "exp"> = { orgId: input.orgId, userId: input.userId, provider: "meta_ads", purpose: input.purpose ?? "connect" };
  if (input.returnTo) payload.returnTo = input.returnTo;
  const state = createOAuthState(payload);
  const url = new URL(`https://www.facebook.com/${env.WHATSAPP_API_VERSION}/dialog/oauth`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", payload.purpose === "publish" ? "ads_management,pages_manage_ads,pages_read_engagement,pages_show_list" : scopeForMetaProvider("meta_ads"));
  url.searchParams.set("state", state);
  return { url: url.toString(), state };
}

async function graphGet(path: string, params: Record<string, string>, bearer?: string) {
  const url = new URL(`https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url.toString(), { ...(bearer ? {headers:{authorization:`Bearer ${bearer}`}} : {}),redirect: "error", signal: AbortSignal.timeout(15000) });
  let body: any; try { body = await res.json(); } catch { body = {}; }
  return { ok: res.ok, status: res.status, body };
}

async function exchangeCode(code: string, redirectUri: string) {
  const appId = metaAppId(); const appSecret = metaAppSecret();
  if (!appId || !appSecret) throw badRequest("Meta Connect is not set up on this server yet.");
  const short = await graphGet("oauth/access_token", { client_id: appId, client_secret: appSecret, redirect_uri: redirectUri, code });
  if (!short.ok || typeof short.body?.access_token !== "string") {
    const msg = short.body?.error?.message || "Meta sign-in could not be completed. Please try again.";
    throw badRequest(String(msg).slice(0, 300));
  }
  // Exchange for long-lived token when possible. If this fails, keep short-lived token.
  const long = await graphGet("oauth/access_token", { grant_type: "fb_exchange_token", client_id: appId, client_secret: appSecret, fb_exchange_token: short.body.access_token });
  const accessToken = long.ok && typeof long.body?.access_token === "string" ? long.body.access_token : short.body.access_token;
  return { accessToken, expiresIn: long.body?.expires_in ?? short.body?.expires_in ?? null };
}

export async function completeMetaConnect(input: { code: string; state: string; redirectUri: string }) {
  const state = verifyOAuthState(input.state);
  const tokens = await exchangeCode(input.code, input.redirectUri);
  if (state.purpose === "publish") {
    const permissions = await graphGet("me/permissions", {}, tokens.accessToken);
    const granted = new Set((permissions.body?.data ?? []).filter((x: any) => x.status === "granted").map((x: any) => x.permission));
    if (!permissions.ok || !["ads_management", "pages_manage_ads", "pages_read_engagement", "pages_show_list"].every(p => granted.has(p)))
      throw badRequest("Meta has not granted all required ad publishing and Page permissions; no publishing token was stored");
  }
  await withTenantTransaction(state.orgId, state.userId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${state.orgId}:marketing:meta_ads`]);
    const old = (await client.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads' FOR UPDATE", [state.orgId])).rows[0];
    let secrets: Record<string, string> = {};
    try { if (old?.secrets_encrypted) secrets = JSON.parse(decryptSecret(old.secrets_encrypted)); } catch { secrets = {}; }
    secrets[state.purpose === "publish" ? "publishingAccessToken" : "accessToken"] = tokens.accessToken;
    const existingConfig = old?.config && typeof old.config === "object" ? old.config : {};
    const config = { mappings: [], ...existingConfig,
      ...(state.purpose === "publish" ? { publishingTokenExpiresAt: typeof tokens.expiresIn === 'number' ? new Date(Date.now() + tokens.expiresIn * 1000).toISOString() : null } : {}) };
    const { rows } = await client.query(`INSERT INTO marketing_integrations (organization_id,provider,config,secrets_encrypted) VALUES ($1,'meta_ads',$2,$3)
      ON CONFLICT (organization_id,provider) DO UPDATE SET config=EXCLUDED.config,secrets_encrypted=$3, revision=marketing_integrations.revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now() RETURNING *`, [state.orgId, JSON.stringify(config), encryptSecret(JSON.stringify(secrets))]);
    await recordAudit({ organizationId: state.orgId, actorUserId: state.userId, action: state.purpose === 'publish' ? 'marketing.meta_publish_authorized' : 'marketing.meta_connected', resourceType: "marketing_integration", metadata: { provider: "meta_ads", revision: rows[0].revision, via: "oauth", purpose: state.purpose } }, client);
  });
  return state;
}

export function safeReturnTo(value: unknown, fallback = "/ads/configuration") {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s || s.length > 2048) return fallback;
  if (!s.startsWith("/") || s.startsWith("//")) return fallback;
  if (s.includes("\\") || /[\u0000-\u001f\u007f]/.test(s)) return fallback;
  if (/^\/%2f/i.test(s)) return fallback;
  try {
    const url = new URL(s, "https://nexus.local");
    if (url.origin !== "https://nexus.local") return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch { return fallback; }
}
