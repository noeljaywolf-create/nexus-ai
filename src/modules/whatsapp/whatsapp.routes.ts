import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { env } from "../../config/env.js";
import * as accountsService from "./whatsapp.accounts.js";
import { connectAccountSchema } from "./whatsapp.schemas.js";
import { z } from "zod";
import { forbidden } from "../../errors.js";
import { getWhatsappSetupSafe, publicWhatsappSetup, saveWhatsappSetup, whatsappSetupSchema } from "./whatsapp.setup.js";
import { traceWhatsappAccount } from "./whatsapp.diagnostics.js";
import { getWhatsappControls, platformLiveAvailable, saveWhatsappControls } from './whatsapp.controls.js';
import { completeEmbeddedSignup, embeddedSignupAvailable } from "./meta-embedded-signup.service.js";

export async function whatsappRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  const setupAdmin = async (request: any) => {
    if (!["owner", "admin"].includes(request.membershipRole)) throw forbidden("Only workspace owners and admins can configure the Meta app");
  };
  app.get('/whatsapp/controls', {preHandler: [requirePermission('whatsapp:manage'), setupAdmin]}, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const controls = await getWhatsappControls(request.orgId!);
    // Informational only: broken stored WhatsApp secrets must not fail controls reads.
    let secretError = false;
    try { secretError = (await getWhatsappSetupSafe(request.orgId!)).secretError; } catch { secretError = false; }
    return {controls: {...controls, secretError}, platformLiveAvailable: await platformLiveAvailable(), secretError};
  });
  app.put('/whatsapp/controls', {preHandler: [requirePermission('whatsapp:manage'), setupAdmin]}, async (request, reply) => {
    const input = z.object({sendMode:z.enum(['log','live']), receiveEnabled:z.boolean()}).strict().parse(request.body);
    reply.header('Cache-Control', 'no-store');
    return {controls: await saveWhatsappControls(request.orgId!, request.authUser!.id, input), platformLiveAvailable: await platformLiveAvailable()};
  });
  // Safe, non-secret effective mode for everyone allowed to read conversations.
  // The environment log switch overrides even a stale workspace live setting.
  app.get('/whatsapp/delivery-mode', {preHandler: [requirePermission('conversation:read')]}, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const controls = await getWhatsappControls(request.orgId!);
    return {sendMode: controls.sendMode};
  });
  app.get("/whatsapp/setup", { preHandler: [requirePermission("whatsapp:manage"), setupAdmin] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { setup: await publicWhatsappSetup(request.orgId!) };
  });
  app.put("/whatsapp/setup", { preHandler: [requirePermission("whatsapp:manage"), setupAdmin] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { setup: await saveWhatsappSetup(request.orgId!, request.authUser!.id, whatsappSetupSchema.parse(request.body)) };
  });

  app.get("/whatsapp/embedded-signup/config", { preHandler: [requirePermission("whatsapp:manage"), setupAdmin] }, async (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return {
      available: embeddedSignupAvailable(),
      appId: env.WHATSAPP_APP_ID ?? null,
      configId: env.META_EMBEDDED_SIGNUP_CONFIG_ID ?? null,
      graphApiVersion: env.WHATSAPP_API_VERSION,
      // Frontend uses FB.login; no secret exposed.
    };
  });

  app.post("/whatsapp/embedded-signup/complete", { preHandler: [requirePermission("whatsapp:manage"), setupAdmin] }, async (request, reply) => {
    const body = z.object({
      code: z.string().min(1),
      wabaId: z.string().regex(/^\d{1,30}$/),
      phoneNumberId: z.string().regex(/^\d{1,30}$/),
      redirectUri: z.string().url().optional(),
    }).strict().parse(request.body);
    reply.header("Cache-Control", "no-store");
    return await completeEmbeddedSignup(request.orgId!, request.authUser!.id, body);
  });
  app.post("/whatsapp/accounts/:id/verify", { preHandler: [requirePermission("whatsapp:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return { account: await accountsService.verifyAccount(request.orgId!, request.authUser!.id, id) };
  });

  app.get("/whatsapp/accounts/:id/trace", { preHandler: [requirePermission("whatsapp:manage")] }, async (request, reply) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    reply.header("Cache-Control", "no-store");
    return { trace: await traceWhatsappAccount(request.orgId!, request.authUser!.id, id) };
  });

  app.get(
    "/whatsapp/accounts",
    { preHandler: [requirePermission("whatsapp:manage")] },
    async (request, reply) => {
      const accounts = await accountsService.listAccounts(
        request.orgId as string,
        request.authUser!.id,
      );
      return reply.send({ accounts });
    },
  );

  app.post(
    "/whatsapp/accounts",
    { preHandler: [requirePermission("whatsapp:manage")] },
    async (request, reply) => {
      const input = connectAccountSchema.parse(request.body);
      const account = await accountsService.connectAccount(
        request.orgId as string,
        request.authUser!.id,
        input,
      );
      return reply.code(201).send({ account });
    },
  );

  app.delete(
    "/whatsapp/accounts/:id",
    { preHandler: [requirePermission("whatsapp:manage")] },
    async (request, reply) => {
      const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
      await accountsService.removeAccount(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.code(204).send();
    },
  );

  // Non-secret health/troubleshooting hints for operators (no credentials/tokens exposed).
  app.get(
    "/whatsapp/health",
    { preHandler: [requirePermission("whatsapp:manage")] },
    async (request, reply) => {
      const accounts = await accountsService.listAccounts(request.orgId as string, request.authUser!.id);
      const verified = accounts.filter((a: any) => a.verified);
      const active = accounts.filter((a: any) => a.status === "active");
      const setup = await getWhatsappSetupSafe(request.orgId!);
      const controls = await getWhatsappControls(request.orgId!);
      return reply.send({
        sendMode: controls.sendMode,
        platformLiveAvailable: await platformLiveAvailable(),
        activatedForWorkspace: controls.liveEnabledAt !== null && controls.sendMode === 'live',
        receiveEnabled: controls.receiveEnabled,
        secretError: Boolean(setup.secretError),
        serviceWindowHours: env.WHATSAPP_SERVICE_WINDOW_HOURS,
        webhook: {
          verifyTokenConfigured: Boolean(setup.verifyToken),
          hasVerifyToken: Boolean(setup.verifyToken),
          appSecretConfigured: Boolean(setup.appSecret),
          hasAppSecret: Boolean(setup.appSecret),
          secretError: Boolean(setup.secretError),
          appIdConfigured: Boolean(setup.appId),
          expectedPath: setup.source === "workspace" ? `/webhooks/whatsapp/${request.orgId!}` : "/webhooks/whatsapp",
        },
        accounts: { total: accounts.length, active: active.length, verified: verified.length },
        notes: [
          controls.sendMode === "live"
            ? "Live mode: outbound/inbound WhatsApp delivery depends on valid credentials, verified webhook subscription, and approved templates (outside 24h window)."
            : "Log/test mode: messages are not delivered to WhatsApp. Switch to live mode with proper Meta app/webhook configuration for real messaging.",
          "Inbound messages appear in Inbox only when Meta webhooks are correctly configured and reachable.",
          "Outside the 24-hour customer service window, use approved templates to contact customers.",
        ],
      });
    },
  );
}
