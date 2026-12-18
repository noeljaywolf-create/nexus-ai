import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { dbRateLimit } from "../../middleware/db-rate-limit.js";
import { cancelWebsiteInspection, getWebsiteInspection, listWebsiteInspections, requestWebsiteInspection } from "./website.service.js";

export async function websiteRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);
  const orgKey = (request: { orgId?: string }) => (request.orgId ? `org:${request.orgId}` : undefined);
  // Crawls make many outbound requests: cap starts per workspace.
  const startLimit = dbRateLimit({ max: 6, windowMs: 10 * 60_000, key: orgKey });
  const idSchema = z.object({ id: z.uuid() });

  app.post("/website/inspections", { preHandler: [requirePermission("campaign:read"), startLimit] }, async (request, reply) => {
    const input = z.object({ url: z.string().trim().min(4).max(2048) }).parse(request.body ?? {});
    reply.code(202);
    return { inspection: await requestWebsiteInspection(request.orgId!, request.authUser!.id, input) };
  });

  app.get("/website/inspections", { preHandler: [requirePermission("campaign:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20) }).parse(request.query ?? {});
    return listWebsiteInspections(request.orgId!, request.authUser!.id, limit);
  });

  app.get("/website/inspections/:id", { preHandler: [requirePermission("campaign:read")] }, async (request, reply) => {
    const { id } = idSchema.parse(request.params);
    reply.header("Cache-Control", "no-store");
    return getWebsiteInspection(request.orgId!, request.authUser!.id, id);
  });

  app.post("/website/inspections/:id/cancel", { preHandler: [requirePermission("campaign:read")] }, async (request) => {
    const { id } = idSchema.parse(request.params);
    return { inspection: await cancelWebsiteInspection(request.orgId!, request.authUser!.id, id) };
  });
}
