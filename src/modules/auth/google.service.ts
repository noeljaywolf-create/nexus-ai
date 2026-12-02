import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env.js";
import { withTransaction } from "../../db.js";
import { badRequest, forbidden } from "../../errors.js";
import { signAccessToken } from "../../utils/jwt.js";
import { generateOpaqueToken, hashToken } from "../../utils/tokens.js";
import { recordAudit } from "../audit/audit.service.js";
import * as sessions from "./session.service.js";
import { listMemberships, type AuthResult } from "./auth.service.js";

type GoogleState = { purpose: "login"; nonce: string; exp: number; returnTo?: string; transport: "browser" | "api" };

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
  if (env.NODE_ENV === "production") throw badRequest("Configure API_PUBLIC_URL to the same origin as APP_PUBLIC_URL for browser Google sign-in.");
  const host = typeof requestHost === "string" && isSafeHost(requestHost.trim()) ? requestHost.trim() : `127.0.0.1:${env.PORT}`;
  const proto = requestProtocol === "https" ? "https" : "http";
  return `${proto}://${host}/api/v1/auth/google/callback`;
}

export function assertGoogleBrowserCallbackOrigin(redirectUri: string): void {
  if (new URL(redirectUri).origin !== new URL(env.APP_PUBLIC_URL).origin) {
    throw badRequest("Browser Google sign-in requires a same-origin OAuth callback. Set API_PUBLIC_URL to APP_PUBLIC_URL's origin and proxy /api/v1/auth/google/callback there; cross-origin callbacks require a separate secure design.");
  }
}

export function buildGoogleLoginUrl(input: { redirectUri: string; returnTo?: string; transport?: "browser" | "api" }): { url: string; browserNonce?: string } {
  if (!env.GOOGLE_OAUTH_CLIENT_ID) throw badRequest("Google sign-in is not set up on this server yet.");
  const browserNonce = input.transport !== "api" ? generateOpaqueToken(32) : undefined;
  const payload: GoogleState = { purpose: "login", nonce: browserNonce ? hashToken(browserNonce) : randomBytes(32).toString("hex"), exp: Date.now() + 10 * 60 * 1000, transport: input.transport ?? "browser" };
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
  return browserNonce ? { url: url.toString(), browserNonce } : { url: url.toString() };
}

/** Called before the OAuth code is sent to Google. The raw nonce is never in state. */
export function validateGoogleCallbackState(rawState: string, browserNonce?: string): "browser" | "api" {
  const state = verifyPayload<GoogleState>(rawState, "login");
  if (state.transport !== "browser" && state.transport !== "api") throw badRequest("Invalid Google sign-in state");
  if (state.transport === "api") return "api";
  if (!browserNonce || !/^[A-Za-z0-9_-]{43}$/.test(browserNonce) || !/^[a-f0-9]{64}$/.test(state.nonce)) {
    throw forbidden("Google sign-in was not started in this browser");
  }
  const actual = Buffer.from(hashToken(browserNonce), "hex");
  const expected = Buffer.from(state.nonce, "hex");
  if (!timingSafeEqual(actual, expected)) throw forbidden("Google sign-in was not started in this browser");
  return "browser";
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

export async function completeGoogleLogin(input: { code: string; state: string; redirectUri: string }, audit?: { ipAddress: string; userAgent: string | null }): Promise<{ handoff: string; returnTo: string }> {
  const state = verifyPayload<GoogleState>(input.state, "login");
  const tokens = await exchangeCode(input.code, input.redirectUri);
  if (!tokens.access_token) throw badRequest("Google sign-in could not be completed. Please try again.");
  const profile = await fetchGoogleProfile(tokens.access_token);
  if (!profile.emailVerified) throw badRequest("Your Google email must be verified before you can sign in with Google.");

  const handoff = generateOpaqueToken(32);
  await withTransaction(async (client) => {
    // Link by verified Google email. Existing password accounts can also sign in with Google.
    // SECURITY TRADEOFF: auto-linking by verified email is convenient but means a compromised
    // Google account can access an existing local account with the same verified email.
    // We log/audit the event; a stronger flow would require explicit user confirmation or
    // a prior linked-provider record. Changing this flow may break UX, so it is deferred.
    const existing = await client.query("SELECT id, full_name, email FROM users WHERE lower(email) = $1 FOR UPDATE", [profile.email]);
    const user = existing.rows[0];
    if (user) {
      console.warn(JSON.stringify({
        event: "auth.google_auto_link",
        userId: user.id,
        email: profile.email,
        googleSub: profile.sub,
      }));
      try {
        await recordAudit({
          organizationId: null,
          actorUserId: user.id as string,
          action: "auth.google_auto_link",
          metadata: { method: "google", googleSub: profile.sub, email: profile.email },
          ...audit,
        }, client);
      } catch { /* audit must not block login */ }
      await client.query("INSERT INTO google_login_handoffs (token_hash, user_id, transport, expires_at) VALUES ($1, $2, $3, now() + interval '60 seconds')", [hashToken(handoff), user.id, state.transport]);
      return;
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
    await client.query("INSERT INTO google_login_handoffs (token_hash, user_id, transport, expires_at) VALUES ($1, $2, $3, now() + interval '60 seconds')", [hashToken(handoff), userId, state.transport]);
  });

  const returnTo = typeof state.returnTo === "string" && state.returnTo.startsWith("/") && !state.returnTo.startsWith("//") ? state.returnTo : "/dashboard";
  return { handoff, returnTo };
}

export async function exchangeGoogleHandoff(code: string, transport: "browser" | "api"): Promise<AuthResult> {
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE google_login_handoffs SET consumed_at = now()
       WHERE token_hash = $1 AND transport = $2 AND consumed_at IS NULL AND expires_at > clock_timestamp()
       RETURNING user_id`,
      [hashToken(code), transport],
    );
    const userId = rows[0]?.user_id as string | undefined;
    if (!userId) throw badRequest("Invalid or expired Google sign-in. Please try again.");
    const userRows = await client.query("SELECT email, full_name FROM users WHERE id = $1 FOR UPDATE", [userId]);
    const user = userRows.rows[0];
    if (!user) throw badRequest("Invalid or expired Google sign-in. Please try again.");
    const session = await sessions.createSession(userId, client);
    const memberships = await listMemberships(userId, client);
    try { await recordAudit({ organizationId: null, actorUserId: userId, action: "auth.login_google", metadata: { method: "google" } }, client); } catch { /* audit must not block login */ }
    return {
      accessToken: signAccessToken({ sub: userId, email: user.email as string, sid: session.sessionId }),
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt.toISOString(),
      user: { id: userId, fullName: user.full_name as string, email: user.email as string },
      memberships,
    };
  });
}
