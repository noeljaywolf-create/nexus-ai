import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { getOptimizationReport } from "./optimization.service.js";
import { getGa4DashboardReport } from "../ads/ga4-reports.service.js";

export async function optimizationRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);
  app.get("/optimization/report", { preHandler: [requirePermission("tracking:read")] }, async (request) => ({ report: await getOptimizationReport(request.orgId!, request.authUser!.id) }));
  app.get("/analytics/ga4", { preHandler: [requirePermission("tracking:read")] }, async (request) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }).parse(request.query ?? {});
    return { ga4: await getGa4DashboardReport(request.orgId!, request.authUser!.id, q.days) };
  });
}