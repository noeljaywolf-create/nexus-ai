import type { FastifyReply, FastifyRequest } from "fastify";
import jwt from "jsonwebtoken";
import { env } from "../../config/env.js";
import { forbidden, unauthorized } from "../../errors.js";
import { verifyAccessToken } from "../../utils/jwt.js";
import type { AuthResult } from "./auth.service.js";

export const ACCESS_COOKIE = "nexus_access";
export const REFRESH_COOKIE = "nexus_refresh";
const ACCESS_PATH = "/api/v1";
const REFRESH_PATH = "/api/v1/auth/browser";
export const GOOGLE_STATE_COOKIE = "nexus_google_state";
const GOOGLE_STATE_PATH = "/api/v1/auth/google";

/** No proxy or request headers influence the browser's trusted origin. */
export function assertBrowserOrigin(request: FastifyRequest): void {
  const origin = request.headers.origin;
  const publicUrl = new URL(env.APP_PUBLIC_URL);
  // Allow exact match, or localhost origins in development
  if (typeof origin !== "string") {
    throw forbidden("Invalid or missing Origin");
  }
  const isLocalOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (origin !== publicUrl.origin && !isLocalOrigin) {
    // In production, require exact origin match; in development, allow localhost
    if (!(env.NODE_ENV !== "production" && isLocalOrigin)) {
      throw forbidden("Invalid or missing Origin");
    }
  }
}

export function secureCookies(): boolean {
  const app = new URL(env.APP_PUBLIC_URL);
  const api = env.API_PUBLIC_URL ? new URL(env.API_PUBLIC_URL) : undefined;
  // HTTP is only supported for a strictly local development browser/API.
  if (app.protocol !== "https:" && !(env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1"].includes(app.hostname))) {
    throw forbidden("Browser sessions require HTTPS");
  }
  if (api?.protocol === "http:" && !(app.protocol === "http:" && env.NODE_ENV !== "production" &&
    ["localhost", "127.0.0.1"].includes(api.hostname))) {
    throw forbidden("Browser sessions require HTTPS");
  }
  return app.protocol === "https:" || api?.protocol === "https:";
}

/** Reject duplicate names instead of silently choosing an attacker-controlled value. */
export function readBrowserCookie(request: FastifyRequest, name: string): string | undefined {
  const raw = request.headers.cookie;
  if (!raw) return undefined;
  let value: string | undefined;
  for (const part of raw.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    if (value !== undefined) throw unauthorized("Duplicate session cookie");
    value = part.slice(separator + 1).trim();
    if (!/^[A-Za-z0-9._-]+$/.test(value)) throw unauthorized("Invalid session cookie");
  }
  return value;
}

function cookie(name: string, value: string, path: string, maxAge: number, secure: boolean): string {
  return `${name}=${value}; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function setBrowserSession(reply: FastifyReply, result: Pick<AuthResult, "accessToken" | "refreshToken" | "refreshExpiresAt">): void {
  const secure = secureCookies();
  // API bearer tokens retain their configured lifetime; browser JWTs expire
  // after 15 minutes even if a cookie value is copied out of the browser.
  const user = verifyAccessToken(result.accessToken);
  const browserAccess = jwt.sign(
    { sub: user.id, email: user.email, sid: user.sessionId },
    env.JWT_SECRET,
    { issuer: "nexus-ai", expiresIn: "15m" },
  );
  const refreshAge = Math.max(0, Math.floor((new Date(result.refreshExpiresAt).getTime() - Date.now()) / 1000));
  reply.header("Cache-Control", "no-store");
  reply.header("Set-Cookie", [
    cookie(ACCESS_COOKIE, browserAccess, ACCESS_PATH, 15 * 60, secure),
    cookie(REFRESH_COOKIE, result.refreshToken, REFRESH_PATH, refreshAge, secure),
  ]);
}

export function clearBrowserSession(reply: FastifyReply): void {
  const secure = secureCookies();
  reply.header("Cache-Control", "no-store");
  reply.header("Set-Cookie", [
    cookie(ACCESS_COOKIE, "", ACCESS_PATH, 0, secure),
    cookie(REFRESH_COOKIE, "", REFRESH_PATH, 0, secure),
  ]);
}

export function setGoogleStateCookie(reply: FastifyReply, nonce: string): void {
  reply.header("Cache-Control", "no-store");
  reply.header("Set-Cookie", cookie(GOOGLE_STATE_COOKIE, nonce, GOOGLE_STATE_PATH, 10 * 60, secureCookies()));
}

export function clearGoogleStateCookie(reply: FastifyReply): void {
  reply.header("Cache-Control", "no-store");
  reply.header("Set-Cookie", cookie(GOOGLE_STATE_COOKIE, "", GOOGLE_STATE_PATH, 0, secureCookies()));
}

export async function browserOnly(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  reply.header("Cache-Control", "no-store");
  if (request.headers.authorization) throw unauthorized("Browser sessions do not accept Authorization");
  assertBrowserOrigin(request);
  secureCookies();
}
