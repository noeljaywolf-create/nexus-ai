import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { withTenantTransaction } from "../../db.js";
import { encryptSecret, decryptSecret } from "../../utils/crypto.js";
import { badRequest, conflict, rateLimited, serviceUnavailable } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";

export type GoogleOAuthProvider = "ga4" | "search_console" | "google_ads";
type OAuthState = { orgId: string; userId: string; provider: GoogleOAuthProvider; purpose: "connect"; nonce: string; exp: number; returnTo?: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const signKey = () => env.SECRETS_ENCRYPTION_KEY || env.JWT_SECRET;

function b64url(buf: Buffer | string) { return Buffer.from(buf).toString("base64url"); }
function fromB64url(s: string) { return Buffer.from(s, "base64url").toString("utf8"); }

export function googleConnectAvailable() {
  return Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
}

function isSafeHost(host: string) {
  return /^[a-z0-9.-]+(?::\d{2,5})?$/i.test(host) && !host.includes("..");
}

export function googleRedirectUri(requestHost?: string, requestProtocol?: string) {
  if (env.GOOGLE_OAUTH_REDIRECT_URI) return env.GOOGLE_OAUTH_REDIRECT_URI;
  if (env.API_PUBLIC_URL) return new URL("/api/v1/ads/oauth/google/callback", env.API_PUBLIC_URL).toString();
  // Dev-only fallback. Never trust request host/protocol in production.
  if (env.NODE_ENV === "production") {
    throw badRequest("Google Connect is not configured on this server. Contact your administrator.");
  }
  const host = typeof requestHost === "string" && isSafeHost(requestHost.trim()) ? requestHost.trim() : `127.0.0.1:${env.PORT}`;
  const proto = requestProtocol === "https" ? "https" : "http";
  return `${proto}://${host}/api/v1/ads/oauth/google/callback`;
}

export function createOAuthState(payload: Omit<OAuthState, "nonce" | "exp">, ttlMs = 10 * 60 * 1000) {
  const state: OAuthState = { ...payload, nonce: randomBytes(16).toString("hex"), exp: Date.now() + ttlMs };
  const body = b64url(JSON.stringify(state));
  const sig = createHmac("sha256", signKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthState(raw: string): OAuthState {
  const [body, sig] = String(raw || "").split(".");
  if (!body || !sig) throw badRequest("Invalid or expired Google connection request. Please try again.");
  const expected = createHmac("sha256", signKey()).update(body).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw badRequest("Invalid or expired Google connection request. Please try again.");
  let state: OAuthState;
  try { state = JSON.parse(fromB64url(body)); } catch { throw badRequest("Invalid or expired Google connection request. Please try again."); }
  if (!state?.orgId || !state?.userId || !["ga4", "search_console", "google_ads"].includes(state.provider) || state.purpose !== "connect") throw badRequest("Invalid Google connection request. Please try again.");
  if (!state.exp || Date.now() > state.exp) throw badRequest("Google connection request expired. Please try again.");
  return state;
}

export function scopeForGoogleProvider(provider: GoogleOAuthProvider) {
  return provider === "google_ads" ? "https://www.googleapis.com/auth/adwords" : provider === "search_console"
    ? "https://www.googleapis.com/auth/webmasters.readonly"
    : "https://www.googleapis.com/auth/analytics.readonly";
}

export function buildGoogleAuthUrl(input: { orgId: string; userId: string; redirectUri: string; returnTo?: string; provider?: GoogleOAuthProvider }) {
  if (!env.GOOGLE_OAUTH_CLIENT_ID) throw badRequest("Google Connect is not set up on this server yet. A one-time platform setup is required.");
  const provider = input.provider ?? "ga4";
  const payload: Omit<OAuthState, "nonce" | "exp"> = { orgId: input.orgId, userId: input.userId, provider, purpose: "connect" };
  if (input.returnTo) payload.returnTo = input.returnTo;
  const state = createOAuthState(payload);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopeForGoogleProvider(provider));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return { url: url.toString(), state };
}

async function exchangeCode(code: string, redirectUri: string) {
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) throw badRequest("Google Connect is not set up on this server yet.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
      redirect_uri: redirectUri, grant_type: "authorization_code",
    }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  let body: any; try { body = await res.json(); } catch { body = {}; }
  if (!res.ok) {
    const err = body?.error || "oauth_error";
    if (err === "invalid_client") throw badRequest("Google rejected NEXUS's app credentials. The platform administrator must check that the client ID and client secret belong to the same Web application OAuth client, then restart the API.");
    if (err === "redirect_uri_mismatch") throw badRequest("The Google callback URL does not match NEXUS's configured URL. The platform administrator must update the OAuth client's authorized redirect URI.");
    if (err === "invalid_grant") throw badRequest("Google sign-in could not be completed (code expired or already used). Please try connecting again.");
    throw badRequest("Google sign-in could not be completed. Please try again.");
  }
  return body as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; token_type?: string };
}

export async function completeGoogleConnect(input: { code: string; state: string; redirectUri: string }) {
  const state = verifyOAuthState(input.state);
  const tokens = await exchangeCode(input.code, input.redirectUri);
  if (state.provider === 'google_ads' && !tokens.scope?.split(/\s+/).includes(scopeForGoogleProvider(state.provider)))
    throw badRequest('Google did not grant the requested access. No connection was saved. Reconnect and review consent.');
  const refreshToken = tokens.refresh_token;
  if (!refreshToken) {
    // Can happen if user previously consented without prompt=consent honored in some cases; ask to retry.
    throw badRequest("Google did not provide ongoing access. Please try Connect with Google again and approve access.");
  }
  await withTenantTransaction(state.orgId, state.userId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${state.orgId}:marketing:${state.provider}`]);
    const old = (await client.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider=$2 FOR UPDATE", [state.orgId, state.provider])).rows[0];
    let secrets: Record<string, string> = {};
    try { if (old?.secrets_encrypted) secrets = JSON.parse(decryptSecret(old.secrets_encrypted)); } catch { secrets = {}; }
    secrets.refreshToken = refreshToken;
    if (tokens.access_token) secrets.accessToken = tokens.access_token; // temporary convenience
    // keep existing config if present; require property/site details to be saved for full use
    const existingConfig = old?.config && typeof old.config === "object" ? old.config : {};
    const config = { mappings: [], ...existingConfig };
    const { rows } = await client.query(`INSERT INTO marketing_integrations (organization_id,provider,config,secrets_encrypted) VALUES ($1,$2,$3,$4)
      ON CONFLICT (organization_id,provider) DO UPDATE SET config=EXCLUDED.config,secrets_encrypted=$4, revision=marketing_integrations.revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now() RETURNING *`, [state.orgId, state.provider, JSON.stringify(config), encryptSecret(JSON.stringify(secrets))]);
    await recordAudit({ organizationId: state.orgId, actorUserId: state.userId, action: "marketing.google_connected", resourceType: "marketing_integration", metadata: { provider: state.provider, revision: rows[0].revision, via: "oauth", scope: tokens.scope ?? scopeForGoogleProvider(state.provider) } }, client);
  });
  return state;
}

export function safeReturnTo(value: unknown, fallback = "/ads/configuration") {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s || s.length > 2048) return fallback;
  if (!s.startsWith("/") || s.startsWith("//")) return fallback;
  if (s.includes("\\") || /[\u0000-\u001f\u007f]/.test(s)) return fallback;
  // Prevent protocol-relative or encoded-slash tricks from being interpreted oddly by browsers.
  if (/^\/%2f/i.test(s)) return fallback;
  try {
    const url = new URL(s, "https://nexus.local");
    if (url.origin !== "https://nexus.local") return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}

export async function getGoogleAccessTokenFromSecrets(config: Record<string, any>, secrets: Record<string, string>): Promise<string> {
  const clientId = (config?.clientId || env.GOOGLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (secrets?.clientSecret || env.GOOGLE_OAUTH_CLIENT_SECRET || "").trim();
  const refreshToken = (secrets?.refreshToken || "").trim();
  if (clientId && clientSecret && refreshToken) {
    let res: Response;
    try {
      res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw serviceUnavailable("Google token service is temporarily unreachable. Retry shortly; reconnection is not required.");
    }
    let body: any; try { body = await res.json(); } catch { body = {}; }
    if (!res.ok) {
      const err = body?.error || "";
      if (err === "invalid_grant") throw conflict("Google access expired or was revoked. Reconnect Google access to continue.");
      if (err === "invalid_client") throw conflict("Google OAuth app credentials were rejected. Ask the platform operator to review the app configuration.");
      if (res.status === 429) throw rateLimited("Google token service rate limit reached. Retry shortly.");
      if (res.status >= 500) throw serviceUnavailable("Google token service is temporarily unavailable. Retry shortly; reconnection is not required yet.");
      throw conflict("Could not refresh Google access. Check the connection or OAuth app settings before reconnecting.");
    }
    if (typeof body?.access_token !== "string" || !body.access_token) throw conflict("Google access could not be refreshed. Reconnect Google access and try again.");
    return body.access_token;
  }
  if (secrets?.accessToken) return secrets.accessToken;
  // Expected connection state, not an internal fault: no read access granted.
  throw conflict("Google read access is required. Connect Google access first.", "GOOGLE_ACCESS_REQUIRED");
}
