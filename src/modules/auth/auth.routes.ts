import type { FastifyInstance } from "fastify";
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

/** Tight limit on credential endpoints: slows password guessing. */
const authRateLimit = rateLimit({ max: 20, windowMs: 60_000 });

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/auth/register",
    { preHandler: [authRateLimit] },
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
    { preHandler: [authRateLimit] },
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
    { preHandler: [authRateLimit] },
    async (request, reply) => {
      const input = refreshSchema.parse(request.body);
      const result = await authService.refresh(input);
      return reply.send(result);
    },
  );

  app.post(
    "/auth/logout",
    { preHandler: [authRateLimit] },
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
    { preHandler: [requireAuth, authRateLimit] },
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
    { preHandler: [authRateLimit] },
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
    { preHandler: [authRateLimit] },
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
  app.post("/auth/email-change/request", { preHandler: [requireAuth, authRateLimit] }, async (request, reply) => {
    const input = requestEmailChangeSchema.parse(request.body);
    reply.header("Cache-Control", "no-store");
    return reply.send(await authService.requestEmailChange(request.authUser!.id, input, auditContext(request)));
  });
  app.post("/auth/email-change/confirm", { preHandler: [authRateLimit] }, async (request, reply) => {
    const { token } = confirmEmailChangeSchema.parse(request.body);
    reply.header("Cache-Control", "no-store");
    await authService.confirmEmailChange(token, auditContext(request));
    return reply.send({ ok: true });
  });

  app.get("/auth/google/start", { preHandler: [authRateLimit] }, async (request, reply) => {
    const query = z.object({ returnTo: z.string().optional() }).parse(request.query ?? {});
    const redirectUri = googleAuth.googleAuthRedirectUri(request.headers.host, request.protocol);
    const url = googleAuth.buildGoogleLoginUrl({ redirectUri, ...(query.returnTo ? { returnTo: query.returnTo } : {}) });
    return reply.send({ url });
  });

  app.get("/auth/google/callback", async (request, reply) => {
    const query = z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }).parse(request.query ?? {});
    const appBase = env.APP_PUBLIC_URL.replace(/\/$/, "");
    if (query.error || !query.code || !query.state) {
      return reply.redirect(`${appBase}/login?error=${encodeURIComponent("Google sign-in was cancelled or failed. Please try again.")}`);
    }
    try {
      const redirectUri = googleAuth.googleAuthRedirectUri(request.headers.host, request.protocol);
      const { handoff, returnTo } = await googleAuth.completeGoogleLogin({ code: query.code, state: query.state, redirectUri }, auditContext(request));
      return reply.redirect(`${appBase}/auth/google/callback#handoff=${encodeURIComponent(handoff)}&returnTo=${encodeURIComponent(returnTo)}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Google sign-in could not be completed. Please try again.";
      return reply.redirect(`${appBase}/login?error=${encodeURIComponent(message)}`);
    }
  });

  app.post("/auth/google/exchange", { preHandler: [authRateLimit] }, async (request, reply) => {
    const { code } = z.object({ code: z.string().min(10).max(20000) }).parse(request.body ?? {});
    reply.header("Cache-Control", "no-store");
    return reply.send(googleAuth.exchangeGoogleHandoff(code));
  });
}
