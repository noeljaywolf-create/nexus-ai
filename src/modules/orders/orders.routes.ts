import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createOrderSchema, listOrdersQuerySchema, updateOrderSchema } from "./orders.schemas.js";
import * as service from "./orders.service.js";

const orderIdParamsSchema = z.object({ id: z.uuid() });

export async function orderRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/orders", { preHandler: [requirePermission("order:read")] }, async (request) => {
    const query = listOrdersQuerySchema.parse(request.query);
    return service.listOrders(request.orgId!, request.authUser!.id, query);
  });

  app.post("/orders", { preHandler: [requirePermission("order:create")] }, async (request, reply) => {
    const input = createOrderSchema.parse(request.body);
    const key = request.headers["idempotency-key"];
    const order = await service.createOrder(request.orgId!, request.authUser!.id, input, typeof key === "string" ? key : undefined);
    return reply.code(201).send({ order });
  });

  app.get("/orders/:id", { preHandler: [requirePermission("order:read")] }, async (request) => {
    const { id } = orderIdParamsSchema.parse(request.params);
    return { order: await service.getOrder(request.orgId!, request.authUser!.id, id) };
  });

  app.patch("/orders/:id", { preHandler: [requirePermission("order:update")] }, async (request) => {
    const { id } = orderIdParamsSchema.parse(request.params);
    const input = updateOrderSchema.parse(request.body);
    return { order: await service.updateOrder(request.orgId!, request.authUser!.id, id, input) };
  });
}
