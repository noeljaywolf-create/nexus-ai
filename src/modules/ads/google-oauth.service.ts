import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { withTenantTransaction } from "../../db.js";
import { encryptSecret, decryptSecret } from "../../utils/crypto.js";
import { badRequest, forbidden } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";

type OAuthState = { orgId: string; userId: string; provider: "ga4"; purpose: "connect"; nonce: string; exp: number; returnTo?: string };

const signKey = () => env.SECRETS_ENCRYPTION_KEY || env.JWT_SECRET;

function b64url(buf: Buffer | string) { return Buffer.from(buf).toString("base64url"); }
function fromB64url(s: string) { return Buffer.from(s, "base64url").toString("utf8"); }

export function googleConnectAvailable() {
  return Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
}

export function googleRedirectUri(requestHost?: string, requestProtocol?: string) {
  if (env.GOOGLE_OAUTH_REDIRECT_URI) return env.GOOGLE_OAUTH_REDIRECT_URI;
  if (env.API_PUBLIC_URL) return new URL("/api/v1/ads/oauth/google/callback", env.API_PUBLIC_URL).toString();
  // dev fallback
  const host = requestHost || `127.0.0.1:${env.PORT}`;
  const proto = requestProtocol || "http";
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
  if (!state?.orgId || !state?.userId || state.provider !== "ga4" || state.purpose !== "connect") throw badRequest("Invalid Google connection request. Please try again.");
  if (!state.exp || Date.now() > state.exp) throw badRequest("Google connection request expired. Please try again.");
  return state;
}

export function buildGoogleAuthUrl(input: { orgId: string; userId: string; redirectUri: string; returnTo?: string }) {
  if (!env.GOOGLE_OAUTH_CLIENT_ID) throw badRequest("Google Connect is not set up on this server yet. A one-time platform setup is required.");
  const payload: Omit<OAuthState, "nonce" | "exp"> = { orgId: input.orgId, userId: input.userId, provider: "ga4", purpose: "connect" };
  if (input.returnTo) payload.returnTo = input.returnTo;
  const state = createOAuthState(payload);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "https://www.googleapis.com/auth/analytics.readonly");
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
    if (err === "invalid_grant") throw badRequest("Google sign-in could not be completed (code expired or already used). Please try connecting again.");
    throw badRequest("Google sign-in could not be completed. Please try again.");
  }
  return body as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; token_type?: string };
}

export async function completeGoogleConnect(input: { code: string; state: string; redirectUri: string }) {
  const state = verifyOAuthState(input.state);
  const tokens = await exchangeCode(input.code, input.redirectUri);
  const refreshToken = tokens.refresh_token;
  if (!refreshToken) {
    // Can happen if user previously consented without prompt=consent honored in some cases; ask to retry.
    throw badRequest("Google did not provide ongoing access. Please try Connect with Google again and approve access.");
  }
  await withTenantTransaction(state.orgId, state.userId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${state.orgId}:marketing:ga4`]);
    const old = (await client.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='ga4' FOR UPDATE", [state.orgId])).rows[0];
    let secrets: Record<string, string> = {};
    try { if (old?.secrets_encrypted) secrets = JSON.parse(decryptSecret(old.secrets_encrypted)); } catch { secrets = {}; }
    secrets.refreshToken = refreshToken;
    if (tokens.access_token) secrets.accessToken = tokens.access_token; // temporary convenience
    // keep existing config if present; require property details to be saved for full use, but we can still store auth
    const existingConfig = old?.config && typeof old.config === "object" ? old.config : {};
    const config = { mappings: [], ...existingConfig };
    const { rows } = await client.query(`INSERT INTO marketing_integrations (organization_id,provider,config,secrets_encrypted) VALUES ($1,'ga4',$2,$3)
      ON CONFLICT (organization_id,provider) DO UPDATE SET secrets_encrypted=$3, revision=marketing_integrations.revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now() RETURNING *`, [state.orgId, JSON.stringify(config), encryptSecret(JSON.stringify(secrets))]);
    await recordAudit({ organizationId: state.orgId, actorUserId: state.userId, action: "marketing.google_connected", resourceType: "marketing_integration", metadata: { provider: "ga4", revision: rows[0].revision, via: "oauth" } }, client);
  });
  return state;
}

export function safeReturnTo(value: unknown, fallback = "/ads/configuration") {
  const s = typeof value === "string" ? value : "";
  if (!s.startsWith("/") || s.startsWith("//")) return fallback;
  return s;
}
