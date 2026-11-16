import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createChannelAccountSchema, sendChannelMessageSchema } from "./channels.schemas.js";
import { createChannelAccount, listChannelAccounts, sendChannelMessage } from "./channels.service.js";

export async function channelRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/channels/accounts", { preHandler: [requirePermission("conversation:read")] }, async (request) => listChannelAccounts(request.orgId!, request.authUser!.id));
  app.post("/channels/accounts", { preHandler: [requirePermission("conversation:write")] }, async (request, reply) => {
    const input = createChannelAccountSchema.parse(request.body);
    const account = await createChannelAccount(request.orgId!, request.authUser!.id, input);
    return reply.code(201).send({ account });
  });
  app.post("/channels/send", { preHandler: [requirePermission("conversation:write")] }, async (request, reply) => {
    const input = sendChannelMessageSchema.parse(request.body);
    return reply.code(201).send(await sendChannelMessage(request.orgId!, request.authUser!.id, input));
  });
}