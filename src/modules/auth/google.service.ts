import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { withTransaction } from "../../db.js";
import { badRequest } from "../../errors.js";
import { signAccessToken } from "../../utils/jwt.js";
import { recordAudit } from "../audit/audit.service.js";
import * as sessions from "./session.service.js";
import { listMemberships, type AuthResult } from "./auth.service.js";

type GoogleState = { purpose: "login"; nonce: string; exp: number; returnTo?: string };
type GoogleHandoff = { purpose: "google_handoff"; exp: number; nonce: string; result: AuthResult };

const signKey = () => env.SECRETS_ENCRYPTION_KEY || env.JWT_SECRET;
const b64url = (v: Buffer | string) => Buffer.from(v).toString("base64url");
const fromB64url = (s: string) => Buffer.from(s, "base64url").toString("utf8");

function signPayload(payload: unknown): string {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", signKey()).update(body).digest("base64url");
  return `${body}.${sig}`;
}
function verifyPayload<T extends { exp?: number; purpose?: string }>(raw: string, purpose: string): T {
  const [body, sig] = String(raw || "").split(".");
  if (!body || !sig) throw badRequest("Invalid or expired Google sign-in. Please try again.");
  const expected = createHmac("sha256", signKey()).update(body).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw badRequest("Invalid or expired Google sign-in. Please try again.");
  let parsed: T;
  try { parsed = JSON.parse(fromB64url(body)); } catch { throw badRequest("Invalid or expired Google sign-in. Please try again."); }
  if (parsed.purpose !== purpose || !parsed.exp || Date.now() > parsed.exp) throw badRequest("Google sign-in expired. Please try again.");
  return parsed;
}

export function googleAuthAvailable(): boolean {
  return Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
}

function isSafeHost(host: string) { return /^[a-z0-9.-]+(?::\d{2,5})?$/i.test(host) && !host.includes(".."); }
export function googleAuthRedirectUri(requestHost?: string, requestProtocol?: string): string {
  if (env.API_PUBLIC_URL) return new URL("/api/v1/auth/google/callback", env.API_PUBLIC_URL).toString();
  if (env.NODE_ENV === "production") throw badRequest("Google sign-in is not configured on this server.");
  const host = typeof requestHost === "string" && isSafeHost(requestHost.trim()) ? requestHost.trim() : `127.0.0.1:${env.PORT}`;
  const proto = requestProtocol === "https" ? "https" : "http";
  return `${proto}://${host}/api/v1/auth/google/callback`;
}

export function buildGoogleLoginUrl(input: { redirectUri: string; returnTo?: string }): string {
  if (!env.GOOGLE_OAUTH_CLIENT_ID) throw badRequest("Google sign-in is not set up on this server yet.");
  const payload: GoogleState = { purpose: "login", nonce: randomBytes(16).toString("hex"), exp: Date.now() + 10 * 60 * 1000 };
  if (input.returnTo) payload.returnTo = input.returnTo;
  const state = signPayload(payload);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_OAUTH_CLIENT_ID);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("access_type", "online");
  url.searchParams.set("prompt", "select_account");
  url.searchParams.set("state", state);
  return url.toString();
}

async function exchangeCode(code: string, redirectUri: string): Promise<{ access_token?: string; id_token?: string }> {
  if (!env.GOOGLE_OAUTH_CLIENT_ID || !env.GOOGLE_OAUTH_CLIENT_SECRET) throw badRequest("Google sign-in is not set up on this server yet.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_OAUTH_CLIENT_ID, client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  let body: any; try { body = await res.json(); } catch { body = {}; }
  if (!res.ok) throw badRequest("Google sign-in could not be completed. Please try again.");
  return body;
}

async function fetchGoogleProfile(accessToken: string): Promise<{ sub: string; email: string; emailVerified: boolean; name: string }> {
  const res = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${accessToken}` }, redirect: "error", signal: AbortSignal.timeout(15000) });
  let body: any; try { body = await res.json(); } catch { body = {}; }
  if (!res.ok || typeof body?.sub !== "string" || typeof body?.email !== "string") throw badRequest("Google sign-in could not be completed. Please try again.");
  const fallbackName = String(body.email).split("@")[0] || "User";
  return { sub: body.sub, email: String(body.email).toLowerCase().trim(), emailVerified: body.email_verified === true, name: typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 200) : fallbackName.slice(0, 200) };
}

async function buildResult(userId: string, email: string, fullName: string, client: any, audit?: { ipAddress: string; userAgent: string | null }): Promise<AuthResult> {
  const session = await sessions.createSession(userId, client);
  const memberships = await listMemberships(userId, client);
  try { await recordAudit({ organizationId: null, actorUserId: userId, action: "auth.login_google", metadata: { method: "google" }, ...audit }, client); } catch { /* audit must not block login */ }
  return { accessToken: signAccessToken({ sub: userId, email, sid: session.sessionId }), refreshToken: session.refreshToken, refreshExpiresAt: session.refreshExpiresAt.toISOString(), user: { id: userId, fullName, email }, memberships };
}

export async function completeGoogleLogin(input: { code: string; state: string; redirectUri: string }, audit?: { ipAddress: string; userAgent: string | null }): Promise<{ handoff: string; returnTo: string }> {
  const state = verifyPayload<GoogleState>(input.state, "login");
  const tokens = await exchangeCode(input.code, input.redirectUri);
  if (!tokens.access_token) throw badRequest("Google sign-in could not be completed. Please try again.");
  const profile = await fetchGoogleProfile(tokens.access_token);
  if (!profile.emailVerified) throw badRequest("Your Google email must be verified before you can sign in with Google.");

  const result = await withTransaction(async (client) => {
    // Link by verified Google email. Existing password accounts can also sign in with Google.
    const existing = await client.query("SELECT id, full_name, email FROM users WHERE lower(email) = $1 FOR UPDATE", [profile.email]);
    const user = existing.rows[0];
    if (user) {
      return buildResult(user.id as string, user.email as string, user.full_name as string, client, audit);
    }

    // No account yet: create a user + default workspace for a smooth sign-in.
    const userId = randomUUID();
    const orgId = randomUUID();
    const orgName = `${profile.name}'s Workspace`.slice(0, 200);
    await client.query("INSERT INTO users (id, full_name, email, password_hash) VALUES ($1,$2,$3,$4)", [userId, profile.name, profile.email, "GOOGLE_OAUTH_NO_PASSWORD"]);
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    await client.query("INSERT INTO organizations (id, name) VALUES ($1,$2)", [orgId, orgName]);
    await client.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1,$2,'owner')", [orgId, userId]);
    try { await recordAudit({ organizationId: orgId, actorUserId: userId, action: "auth.register_google", resourceType: "organization", resourceId: orgId, metadata: { method: "google" }, ...audit }, client); } catch { /* ignore */ }
    const session = await sessions.createSession(userId, client);
    return { accessToken: signAccessToken({ sub: userId, email: profile.email, sid: session.sessionId }), refreshToken: session.refreshToken, refreshExpiresAt: session.refreshExpiresAt.toISOString(), user: { id: userId, fullName: profile.name, email: profile.email }, memberships: [{ organizationId: orgId, organizationName: orgName, role: "owner" }] } satisfies AuthResult;
  });

  const handoff = signPayload({ purpose: "google_handoff", exp: Date.now() + 60_000, nonce: randomBytes(16).toString("hex"), result } satisfies GoogleHandoff);
  const returnTo = typeof state.returnTo === "string" && state.returnTo.startsWith("/") && !state.returnTo.startsWith("//") ? state.returnTo : "/dashboard";
  return { handoff, returnTo };
}

export function exchangeGoogleHandoff(code: string): AuthResult {
  const payload = verifyPayload<GoogleHandoff>(code, "google_handoff");
  if (!payload.result?.accessToken || !payload.result?.refreshToken) throw badRequest("Invalid or expired Google sign-in. Please try again.");
  return payload.result;
}
