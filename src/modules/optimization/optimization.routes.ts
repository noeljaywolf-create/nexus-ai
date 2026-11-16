import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { getOptimizationReport } from "./optimization.service.js";

export async function optimizationRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);
  app.get("/optimization/report", { preHandler: [requirePermission("tracking:read")] }, async (request) => ({ report: await getOptimizationReport(request.orgId!, request.authUser!.id) }));
}