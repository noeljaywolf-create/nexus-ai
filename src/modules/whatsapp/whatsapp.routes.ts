import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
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
}
