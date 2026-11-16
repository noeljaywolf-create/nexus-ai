import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { inventoryItemSchema, listInventoryQuerySchema, updateInventoryItemSchema } from "./inventory.schemas.js";
import * as service from "./inventory.service.js";

export async function inventoryRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/inventory", { preHandler: [requirePermission("inventory:read")] }, async (request) => {
    const query = listInventoryQuerySchema.parse(request.query);
    return service.listInventory(request.orgId!, request.authUser!.id, query);
  });

  app.post("/inventory", { preHandler: [requirePermission("inventory:manage")] }, async (request, reply) => {
    const input = inventoryItemSchema.parse(request.body);
    const item = await service.createInventoryItem(request.orgId!, request.authUser!.id, input);
    return reply.code(201).send({ item });
  });

  app.get("/inventory/:id", { preHandler: [requirePermission("inventory:read")] }, async (request) => {
    const { id } = request.params as { id: string };
    return { item: await service.getInventoryItem(request.orgId!, request.authUser!.id, id) };
  });

  app.patch("/inventory/:id", { preHandler: [requirePermission("inventory:manage")] }, async (request) => {
    const { id } = request.params as { id: string };
    const input = updateInventoryItemSchema.parse(request.body);
    return { item: await service.updateInventoryItem(request.orgId!, request.authUser!.id, id, input) };
  });

  app.delete("/inventory/:id", { preHandler: [requirePermission("inventory:manage")] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    await service.deleteInventoryItem(request.orgId!, request.authUser!.id, id);
    return reply.code(204).send();
  });
}
