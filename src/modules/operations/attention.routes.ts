import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { attentionQuerySchema } from "./attention.schemas.js";
import { getAttentionQueue } from "./attention.service.js";

export async function attentionRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/operations/attention", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const query = attentionQuerySchema.parse(request.query);
    return { attention: await getAttentionQueue(request.orgId!, request.authUser!.id, query) };
  });
}
