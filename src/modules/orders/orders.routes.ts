import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createOrderSchema, listOrdersQuerySchema, updateOrderSchema } from "./orders.schemas.js";
import * as service from "./orders.service.js";

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/orders", { preHandler: [requirePermission("inventory:read")] }, async (request) => {
    const query = listOrdersQuerySchema.parse(request.query);
    return service.listOrders(request.orgId!, request.authUser!.id, query);
  });

  app.post("/orders", { preHandler: [requirePermission("inventory:manage")] }, async (request, reply) => {
    const input = createOrderSchema.parse(request.body);
    const key = request.headers["idempotency-key"];
    const order = await service.createOrder(request.orgId!, request.authUser!.id, input, typeof key === "string" ? key : undefined);
    return reply.code(201).send({ order });
  });

  app.get("/orders/:id", { preHandler: [requirePermission("inventory:read")] }, async (request) => {
    const { id } = request.params as { id: string };
    return { order: await service.getOrder(request.orgId!, request.authUser!.id, id) };
  });

  app.patch("/orders/:id", { preHandler: [requirePermission("inventory:manage")] }, async (request) => {
    const { id } = request.params as { id: string };
    const input = updateOrderSchema.parse(request.body);
    return { order: await service.updateOrder(request.orgId!, request.authUser!.id, id, input) };
  });
}
