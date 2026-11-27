import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { attentionQuerySchema } from "./attention.schemas.js";
import { getAttentionQueue } from "./attention.service.js";
import { exceptionsQuerySchema } from "./exceptions.schemas.js";
import { getExceptionQueue } from "./exceptions.service.js";

export async function attentionRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/operations/attention", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const query = attentionQuerySchema.parse(request.query);
    return { attention: await getAttentionQueue(request.orgId!, request.authUser!.id, query) };
  });

  app.get("/operations/exceptions", { preHandler: [requirePermission("conversation:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const query = exceptionsQuerySchema.parse(request.query);
    return { exceptions: await getExceptionQueue(request.orgId!, request.authUser!.id, query) };
  });
}
