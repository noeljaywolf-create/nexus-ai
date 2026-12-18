import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { inventoryItemSchema, listInventoryQuerySchema, updateInventoryItemSchema } from "./inventory.schemas.js";
import * as service from "./inventory.service.js";

const inventoryIdParamsSchema = z.object({ id: z.uuid() });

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

  app.post("/inventory/import", { preHandler: [requirePermission("inventory:manage")] }, async (request, reply) => {
    const input = z.object({ rows: z.array(z.record(z.string(), z.unknown())).max(500) }).parse(request.body);
    const result = await service.importInventoryItems(request.orgId!, request.authUser!.id, input.rows);
    return reply.code(201).send(result);
  });

  app.get("/inventory/:id", { preHandler: [requirePermission("inventory:read")] }, async (request) => {
    const { id } = inventoryIdParamsSchema.parse(request.params);
    return { item: await service.getInventoryItem(request.orgId!, request.authUser!.id, id) };
  });

  app.patch("/inventory/:id", { preHandler: [requirePermission("inventory:manage")] }, async (request) => {
    const { id } = inventoryIdParamsSchema.parse(request.params);
    const input = updateInventoryItemSchema.parse(request.body);
    return { item: await service.updateInventoryItem(request.orgId!, request.authUser!.id, id, input) };
  });

  app.delete("/inventory/:id", { preHandler: [requirePermission("inventory:manage")] }, async (request, reply) => {
    const { id } = inventoryIdParamsSchema.parse(request.params);
    await service.deleteInventoryItem(request.orgId!, request.authUser!.id, id);
    return reply.code(204).send();
  });
}
