import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { env } from "../../config/env.js";
import * as accountsService from "./whatsapp.accounts.js";
import { connectAccountSchema } from "./whatsapp.schemas.js";

export async function whatsappRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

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
      const { id } = request.params as { id: string };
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
      return reply.send({
        sendMode: env.WHATSAPP_SEND_MODE === "live" ? "live" : "log",
        serviceWindowHours: env.WHATSAPP_SERVICE_WINDOW_HOURS,
        webhook: {
          verifyTokenConfigured: Boolean(env.WHATSAPP_VERIFY_TOKEN),
          appSecretConfigured: Boolean(env.WHATSAPP_APP_SECRET),
          appIdConfigured: Boolean(env.WHATSAPP_APP_ID),
          expectedPath: "/webhooks/whatsapp",
        },
        accounts: { total: accounts.length, active: active.length, verified: verified.length },
        notes: [
          env.WHATSAPP_SEND_MODE === "live"
            ? "Live mode: outbound/inbound WhatsApp delivery depends on valid credentials, verified webhook subscription, and approved templates (outside 24h window)."
            : "Log/test mode: messages are not delivered to WhatsApp. Switch to live mode with proper Meta app/webhook configuration for real messaging.",
          "Inbound messages appear in Inbox only when Meta webhooks are correctly configured and reachable.",
          "Outside the 24-hour customer service window, use approved templates to contact customers.",
        ],
      });
    },
  );
}
