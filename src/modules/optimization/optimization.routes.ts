import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { getOptimizationReport } from "./optimization.service.js";
import { getGa4DashboardReport } from "../ads/ga4-reports.service.js";
import { getSearchConsoleReport } from "../ads/search-console.service.js";
import { getAnalysisAiSummary } from "./analysis-summary.service.js";

export async function optimizationRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);
  app.get("/optimization/report", { preHandler: [requirePermission("tracking:read")] }, async (request, reply) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30), refresh: z.enum(['true','false']).default('false'), external: z.enum(['true','false']).default('true') }).parse(request.query ?? {});
    reply.header('Cache-Control','no-store');
    return { report: await getOptimizationReport(request.orgId!, request.authUser!.id, q.days, q.refresh === 'true', q.external === 'true') };
  });
  app.get("/analytics/ga4", { preHandler: [requirePermission("tracking:read")] }, async (request, reply) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(30), refresh: z.enum(['true','false']).default('false'), detail: z.enum(['summary','full']).default('full') }).parse(request.query ?? {});
    reply.header('Cache-Control','no-store');
    return { ga4: await getGa4DashboardReport(request.orgId!, request.authUser!.id, q.days, q.refresh === 'true', q.detail) };
  });
  app.get("/analytics/search-console", { preHandler: [requirePermission("tracking:read")] }, async (request) => {
    const q = z.object({ days: z.coerce.number().int().min(1).max(365).default(28) }).parse(request.query ?? {});
    return { searchConsole: await getSearchConsoleReport(request.orgId!, request.authUser!.id, q.days) };
  });
  // Contextual AI summary over server-computed facts only. The client chooses
  // source/period/an optional question — never numbers — and any AI draft
  // citing a number absent from the verified facts is rejected (see service).
  app.post("/analytics/ai-summary", { preHandler: [requirePermission("tracking:read")] }, async (request, reply) => {
    const body = z.object({
      source: z.enum(["ga4", "searchConsole", "metaAds", "workspace"]),
      days: z.coerce.number().int().min(1).max(365).default(30),
      question: z.string().trim().max(500).optional(),
    }).parse(request.body ?? {});
    reply.header('Cache-Control', 'no-store');
    return await getAnalysisAiSummary(request.orgId!, request.authUser!.id, body, {
      ipAddress: request.ip ?? null,
      userAgent: request.headers["user-agent"] ?? null,
    });
  });
}
