import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import Fastify from "fastify";
import { env } from "../../config/env.js";
import { generateOpaqueToken, hashToken } from "../../utils/tokens.js";
import { authRoutes } from "./auth.routes.js";
import { GOOGLE_STATE_COOKIE } from "./browser-session.js";
import { assertGoogleBrowserCallbackOrigin, validateGoogleCallbackState } from "./google.service.js";

function signedState(transport: "browser" | "api", nonce: string): string {
  const body = Buffer.from(JSON.stringify({ purpose: "login", nonce, transport, exp: Date.now() + 60_000 })).toString("base64url");
  const sig = createHmac("sha256", env.SECRETS_ENCRYPTION_KEY || env.JWT_SECRET).update(body).digest("base64url");
  return `${body}.${sig}`;
}

test("browser Google state requires its initiating nonce before provider exchange", () => {
  const nonce = generateOpaqueToken(32);
  const state = signedState("browser", hashToken(nonce));
  assert.equal(validateGoogleCallbackState(state, nonce), "browser");
  assert.throws(() => validateGoogleCallbackState(state), /not started in this browser/);
  assert.throws(() => validateGoogleCallbackState(state, generateOpaqueToken(32)), /not started in this browser/);
  assert.throws(() => validateGoogleCallbackState(`${state}tampered`, nonce));
  assert.equal(validateGoogleCallbackState(signedState("api", generateOpaqueToken(32))), "api");
  const callback = new URL("/api/v1/auth/google/callback", env.APP_PUBLIC_URL).toString();
  assert.doesNotThrow(() => assertGoogleBrowserCallbackOrigin(callback));
  assert.throws(() => assertGoogleBrowserCallbackOrigin("https://other.example/api/v1/auth/google/callback"), /same-origin OAuth callback/);
});

test("direct browser auth preHandler completes and rejects wrong Origin", async () => {
  const app = Fastify();
  app.register(authRoutes, { prefix: "/api/v1" });
  try {
    const route = "/api/v1/auth/browser/logout";
    const valid = await app.inject({ method: "POST", url: route, headers: { origin: new URL(env.APP_PUBLIC_URL).origin } });
    assert.equal(valid.statusCode, 200);
    assert.deepEqual(valid.json(), { ok: true });
    assert.match(String(valid.headers["set-cookie"]), /HttpOnly/);
    assert.doesNotMatch(String(valid.headers["set-cookie"]), /Domain=/i);
    const invalid = await app.inject({ method: "POST", url: route, headers: { origin: "https://untrusted.invalid" } });
    assert.equal(invalid.statusCode, 403);
  } finally {
    await app.close();
  }
});

test("Google callback rejects an unbound browser state without calling the provider", async () => {
  const app = Fastify();
  app.register(authRoutes, { prefix: "/api/v1" });
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async () => { providerCalls++; throw new Error("Provider must not be called"); };
  try {
    const nonce = generateOpaqueToken(32);
    const state = signedState("browser", hashToken(nonce));
    const response = await app.inject({ method: "GET", url: `/api/v1/auth/google/callback?code=mock&state=${encodeURIComponent(state)}`, headers: { cookie: `${GOOGLE_STATE_COOKIE}=${generateOpaqueToken(32)}` } });
    assert.equal(response.statusCode, 302);
    assert.match(String(response.headers.location), /\/login\?error=/);
    assert.match(String(response.headers["set-cookie"]), /Max-Age=0/);
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});
