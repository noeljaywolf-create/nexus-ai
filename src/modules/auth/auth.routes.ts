import type { FastifyInstance, FastifyRequest } from "fastify";
import { ZodError, z } from "zod";
import { env } from "../../config/env.js";
import { requireAuth } from "../../middleware/auth.js";
import { rateLimit } from "../../middleware/rate-limit.js";
import { auditContext } from "../audit/audit.service.js";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  updateProfileSchema,
  requestEmailChangeSchema,
  confirmEmailChangeSchema,
} from "./auth.schemas.js";
import * as authService from "./auth.service.js";
import * as googleAuth from "./google.service.js";
import { browserOnly, clearBrowserSession, clearGoogleStateCookie, GOOGLE_STATE_COOKIE, readBrowserCookie, REFRESH_COOKIE, setBrowserSession, setGoogleStateCookie } from "./browser-session.js";
import { badRequest } from "../../errors.js";
import { verifyAccessToken } from "../../utils/jwt.js";

function validationReply(
  reply: import("fastify").FastifyReply,
  error: ZodError,
) {
  return reply.code(400).send({
    error: "Validation failed",
    details: error.issues.map((i) => ({
      field: i.path.join("."),
      message: i.message,
    })),
  });
}

function emailRateLimitKey(prefix: string) {
  return (request: FastifyRequest): string | undefined => {
    const body = request.body as Record<string, unknown> | null | undefined;
    const raw =
      typeof body?.email === "string"
        ? body.email
        : typeof body?.newEmail === "string"
          ? body.newEmail
          : "";
    const email = raw.toLowerCase().trim();
    if (!email) return undefined;
    // Normalize key length to avoid unbounded memory from attacker-controlled input.
    return `${prefix}:email:${email.slice(0, 320)}`;
  };
}

/**
 * Auth rate limits are in-memory and per-process only (not distributed).
 * They slow brute-force/spraying but do NOT provide cross-instance guarantees.
 * TODO(security): enforce shared limits in Redis/load balancer before multi-instance deploy.
 */
const authCredentialLimit = rateLimit({ max: 10, windowMs: 60_000, key: emailRateLimitKey("auth-cred") });
const authRefreshLimit = rateLimit({ max: 30, windowMs: 60_000 });
const authGeneralLimit = rateLimit({ max: 20, windowMs: 60_000 });
const authSensitiveLimit = rateLimit({ max: 5, windowMs: 60_000, key: emailRateLimitKey("auth-sensitive") });

export async function authRoutes(app: FastifyInstance): Promise<void> {
  const browserCredentials = { preHandler: [browserOnly, authCredentialLimit] };
  const browserRefresh = { preHandler: [browserOnly, authRefreshLimit] };
  const browserLogout = { preHandler: [browserOnly, authGeneralLimit] };
  app.post("/auth/browser/register", browserCredentials, async (request, reply) => {
    const result = await authService.register(registerSchema.parse(request.body), auditContext(request));
    setBrowserSession(reply, result);
    return reply.code(201).send({ user: result.user, memberships: result.memberships });
  });

  app.post("/auth/browser/login", browserCredentials, async (request, reply) => {
    const result = await authService.login(loginSchema.parse(request.body), auditContext(request));
    setBrowserSession(reply, result);
    return reply.send({ user: result.user, memberships: result.memberships });
  });

  app.post("/auth/browser/google/exchange", browserCredentials, async (request, reply) => {
    const { code } = z.object({ code: z.string().min(10).max(20000) }).parse(request.body ?? {});
    const result = await googleAuth.exchangeGoogleHandoff(code, "browser");
    setBrowserSession(reply, result);
    return reply.send({ user: result.user, memberships: result.memberships });
  });

  app.post("/auth/browser/refresh", browserRefresh, async (request, reply) => {
    if (request.body && Object.keys(request.body).length) throw badRequest("Browser refresh accepts cookies only");
    const token = readBrowserCookie(request, REFRESH_COOKIE);
    if (!token) return reply.code(401).send({ error: "Missing refresh cookie" });
    const result = await authService.refresh({ refreshToken: token });
    const me = await authService.getMe(verifyAccessToken(result.accessToken).id);
    setBrowserSession(reply, result);
    return reply.send({ user: { id: me.id, fullName: me.fullName, email: me.email }, memberships: me.memberships });
  });

  app.post("/auth/browser/logout", browserLogout, async (request, reply) => {
    if (request.body && Object.keys(request.body).length) throw badRequest("Browser logout accepts cookies only");
    const token = readBrowserCookie(request, REFRESH_COOKIE);
    if (token) await authService.logout({ refreshToken: token }, auditContext(request));
    clearBrowserSession(reply);
    return reply.send({ ok: true });
  });

  app.get("/auth/browser/me", { preHandler: [
    (request, reply, done) => { reply.header("Cache-Control", "no-store"); done(); },
    requireAuth,
  ] }, async (request, reply) => {
    const me = await authService.getMe(request.authUser!.id);
    return reply.send({ user: { id: me.id, fullName: me.fullName, email: me.email }, memberships: me.memberships });
  });

  app.post(
    "/auth/register",
    { preHandler: [authCredentialLimit] },
    async (request, reply) => {
      let input;
      try {
        input = registerSchema.parse(request.body);
      } catch (error) {
        if (error instanceof ZodError) {
          return validationReply(reply, error);
        }
        throw error;
      }
      const result = await authService.register(input, auditContext(request));
      return reply.code(201).send(result);
    },
  );

  app.post(
    "/auth/login",
    { preHandler: [authCredentialLimit] },
    async (request, reply) => {
      let input;
      try {
        input = loginSchema.parse(request.body);
      } catch (error) {
        if (error instanceof ZodError) {
          return validationReply(reply, error);
        }
        throw error;
      }
      const result = await authService.login(input, auditContext(request));
      return reply.send(result);
    },
  );

  app.post(
    "/auth/refresh",
    { preHandler: [authRefreshLimit] },
    async (request, reply) => {
      const input = refreshSchema.parse(request.body);
      const result = await authService.refresh(input);
      return reply.send(result);
    },
  );

  app.post(
    "/auth/logout",
    { preHandler: [authGeneralLimit] },
    async (request, reply) => {
      const input = logoutSchema.parse(request.body);
      await authService.logout(input, auditContext(request));
      // Always 200: clients must be able to clear state even if the
      // token was already dead.
      return reply.send({ ok: true });
    },
  );

  app.post(
    "/auth/change-password",
    { preHandler: [requireAuth, authSensitiveLimit] },
    async (request, reply) => {
      const input = changePasswordSchema.parse(request.body);
      await authService.changePassword(
        request.authUser!.id,
        request.authUser!.sessionId,
        input,
        auditContext(request),
      );
      return reply.send({ ok: true });
    },
  );

  app.post(
    "/auth/forgot-password",
    { preHandler: [authCredentialLimit] },
    async (request, reply) => {
      const input = forgotPasswordSchema.parse(request.body);
      const result = await authService.forgotPassword(
        input,
        auditContext(request),
      );
      return reply.send(result);
    },
  );

  app.post(
    "/auth/reset-password",
    { preHandler: [authSensitiveLimit] },
    async (request, reply) => {
      const input = resetPasswordSchema.parse(request.body);
      await authService.resetPassword(input, auditContext(request));
      return reply.send({ ok: true });
    },
  );

  app.get(
    "/auth/me",
    { preHandler: [requireAuth] },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const user = request.authUser;
      if (!user) return reply.code(401).send({ error: "Unauthorized" });
      const me = await authService.getMe(user.id);
      return reply.send(me);
    },
  );
  app.patch("/auth/me", { preHandler: [requireAuth] }, async (request, reply) => {
    const input = updateProfileSchema.parse(request.body);
    const user = await authService.updateProfile(request.authUser!.id, input, auditContext(request));
    return reply.send({ user });
  });
  app.post("/auth/email-change/request", { preHandler: [requireAuth, authSensitiveLimit] }, async (request, reply) => {
    const input = requestEmailChangeSchema.parse(request.body);
    reply.header("Cache-Control", "no-store");
    return reply.send(await authService.requestEmailChange(request.authUser!.id, input, auditContext(request)));
  });
  app.post("/auth/email-change/confirm", { preHandler: [authSensitiveLimit] }, async (request, reply) => {
    const { token } = confirmEmailChangeSchema.parse(request.body);
    reply.header("Cache-Control", "no-store");
    await authService.confirmEmailChange(token, auditContext(request));
    return reply.send({ ok: true });
  });

  app.get("/auth/google/start", { preHandler: [authGeneralLimit] }, async (request, reply) => {
    const query = z.object({ returnTo: z.string().optional(), transport: z.enum(["browser", "api"]).optional() }).parse(request.query ?? {});
    const redirectUri = googleAuth.googleAuthRedirectUri(request.headers.host, request.protocol);
    if (query.transport !== "api") googleAuth.assertGoogleBrowserCallbackOrigin(redirectUri);
    const { url, browserNonce } = googleAuth.buildGoogleLoginUrl({ redirectUri, ...(query.returnTo ? { returnTo: query.returnTo } : {}), transport: query.transport ?? "browser" });
    if (browserNonce) setGoogleStateCookie(reply, browserNonce);
    reply.header("Cache-Control", "no-store");
    return reply.send({ url });
  });

  app.get("/auth/google/callback", async (request, reply) => {
    const query = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(request.query ?? {});
    const appBase = env.APP_PUBLIC_URL.replace(/\/$/, "");
    reply.header("Cache-Control", "no-store");
    let browserNonce: string | undefined;
    try { browserNonce = readBrowserCookie(request, GOOGLE_STATE_COOKIE); }
    catch { /* malformed or duplicate nonce cookies must fail validation */ }
    if (request.headers.cookie?.split(";").some((part) => part.trim().startsWith(`${GOOGLE_STATE_COOKIE}=`))) {
      clearGoogleStateCookie(reply);
    }
    if (query.error || !query.code || !query.state) {
      return reply.redirect(`${appBase}/login?error=${encodeURIComponent("Google sign-in was cancelled or failed. Please try again.")}`);
    }
    try {
      const transport = googleAuth.validateGoogleCallbackState(query.state, browserNonce);
      const redirectUri = googleAuth.googleAuthRedirectUri(request.headers.host, request.protocol);
      if (transport === "browser") googleAuth.assertGoogleBrowserCallbackOrigin(redirectUri);
      const { handoff, returnTo } = await googleAuth.completeGoogleLogin({ code: query.code, state: query.state, redirectUri }, auditContext(request));
      return reply.redirect(`${appBase}/auth/google/callback#handoff=${encodeURIComponent(handoff)}&returnTo=${encodeURIComponent(returnTo)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Google sign-in could not be completed. Please try again.";
      return reply.redirect(`${appBase}/login?error=${encodeURIComponent(message)}`);
    }
  });

  app.post("/auth/google/exchange", { preHandler: [authCredentialLimit] }, async (request, reply) => {
    const { code } = z.object({ code: z.string().min(10).max(20000) }).parse(request.body ?? {});
    reply.header("Cache-Control", "no-store");
    return reply.send(await googleAuth.exchangeGoogleHandoff(code, "api"));
  });
}
