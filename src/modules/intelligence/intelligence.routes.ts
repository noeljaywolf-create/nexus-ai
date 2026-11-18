import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createIntelItemSchema, listIntelQuerySchema } from "./intelligence.schemas.js";
import { createIntelItem, deleteIntelItem, listIntelItems } from "./intelligence.service.js";

export async function intelligenceRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/intelligence/items", { preHandler: [requirePermission("tracking:read")] }, async (request) => {
    const q = listIntelQuerySchema.parse(request.query ?? {});
    return listIntelItems(request.orgId!, request.authUser!.id, q);
  });

  app.post("/intelligence/items", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => {
    const input = createIntelItemSchema.parse(request.body ?? {});
    return reply.code(201).send({ item: await createIntelItem(request.orgId!, request.authUser!.id, input) });
  });

  app.delete("/intelligence/items/:id", { preHandler: [requirePermission("campaign:create")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return deleteIntelItem(request.orgId!, request.authUser!.id, id);
  });
}
