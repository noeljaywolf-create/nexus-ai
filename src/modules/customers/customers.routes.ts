import type { FastifyInstance } from "fastify";
import { ZodError, z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { auditContext } from "../audit/audit.service.js";
import {
  createCustomerSchema,
  listCustomersQuerySchema,
  updateCustomerSchema,
} from "./customers.schemas.js";
import * as customersService from "./customers.service.js";

function zodDetails(error: ZodError) {
  return error.issues.map((i) => ({
    field: i.path.join("."),
    message: i.message,
  }));
}

const customerIdParamsSchema = z.object({ id: z.uuid() });

export async function customerRoutes(app: FastifyInstance): Promise<void> {
  // Every customer route requires a valid JWT + active org membership.
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get(
    "/customers",
    { preHandler: [requirePermission("customer:read")] },
    async (request, reply) => {
      const query = listCustomersQuerySchema.parse(request.query);
      const result = await customersService.listCustomers(
        request.orgId as string,
        request.authUser!.id,
        query,
      );
      return reply.send(result);
    },
  );

  app.get(
    "/customers/:id",
    { preHandler: [requirePermission("customer:read")] },
    async (request, reply) => {
      const { id } = customerIdParamsSchema.parse(request.params);
      const customer = await customersService.getCustomer(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.send({ customer });
    },
  );

  app.post(
    "/customers",
    { preHandler: [requirePermission("customer:create")] },
    async (request, reply) => {
      let input;
      try {
        input = createCustomerSchema.parse(request.body);
      } catch (error) {
        if (error instanceof ZodError) {
          return reply
            .code(400)
            .send({ error: "Validation failed", details: zodDetails(error) });
        }
        throw error;
      }

      const customer = await customersService.createCustomer(
        request.orgId as string,
        request.authUser!.id,
        input,
        auditContext(request),
      );
      return reply.code(201).send({ customer });
    },
  );

  // Must be registered before /customers/:id (literal path wins in Fastify, but keep it adjacent and explicit).
  app.post(
    "/customers/import",
    { preHandler: [requirePermission("customer:create")] },
    async (request, reply) => {
      const input = z.object({ rows: z.array(z.record(z.string(), z.unknown())).max(500) }).parse(request.body);
      return reply.code(201).send(await customersService.importCustomers(request.orgId as string, request.authUser!.id, input.rows));
    },
  );

  app.patch(
    "/customers/:id",
    { preHandler: [requirePermission("customer:update")] },
    async (request, reply) => {
      const { id } = customerIdParamsSchema.parse(request.params);
      let input;
      try {
        input = updateCustomerSchema.parse(request.body);
      } catch (error) {
        if (error instanceof ZodError) {
          return reply
            .code(400)
            .send({ error: "Validation failed", details: zodDetails(error) });
        }
        throw error;
      }

      const customer = await customersService.updateCustomer(
        request.orgId as string,
        request.authUser!.id,
        id,
        input,
        auditContext(request),
      );
      return reply.send({ customer });
    },
  );

  app.delete(
    "/customers/:id",
    { preHandler: [requirePermission("customer:delete")] },
    async (request, reply) => {
      const { id } = customerIdParamsSchema.parse(request.params);
      await customersService.deleteCustomer(
        request.orgId as string,
        request.authUser!.id,
        id,
        auditContext(request),
      );
      return reply.code(204).send();
    },
  );
}
