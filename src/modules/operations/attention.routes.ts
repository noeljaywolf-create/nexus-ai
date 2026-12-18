import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { roleHasPermission } from "../../rbac/permissions.js";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { attentionQuerySchema } from "./attention.schemas.js";
import { getAttentionQueue } from "./attention.service.js";
import { exceptionsQuerySchema } from "./exceptions.schemas.js";
import { getExceptionQueue } from "./exceptions.service.js";
import { getInboxCounts, getWhatsAppPerformance, getWorkspaceActivity } from "./workspace-overview.service.js";
import { getCommandCenter } from "./command-center.service.js";
import { getSystemHealth } from "./system-health.service.js";

export async function attentionRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/operations/inbox-counts", { preHandler: [requirePermission("conversation:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return getInboxCounts(request.orgId!, request.authUser!.id);
  });

  app.get("/operations/command-center", { preHandler: [requirePermission("conversation:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return getCommandCenter(request.orgId!, request.authUser!.id, request.membershipRole!);
  });

  app.get("/operations/whatsapp-performance", { preHandler: [requirePermission("conversation:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) }).parse(request.query);
    return getWhatsAppPerformance(request.orgId!, request.authUser!.id, days, roleHasPermission(request.membershipRole!, "order:read"));
  });

  app.get("/operations/workspace-activity", { preHandler: [requirePermission("conversation:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return getWorkspaceActivity(request.orgId!, request.authUser!.id, roleHasPermission(request.membershipRole!, "order:read"));
  });

  // Operational health for owners/admins: queue depths, stuck work, budget
  // utilization and actionable alerts. Tenant-scoped (RLS inside).
  app.get("/operations/health", { preHandler: [requirePermission("audit:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    return { health: await getSystemHealth(request.orgId!, request.authUser!.id) };
  });

  app.get("/operations/attention", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const query = attentionQuerySchema.parse(request.query);
    return { attention: await getAttentionQueue(request.orgId!, request.authUser!.id, query) };
  });

  app.get("/operations/exceptions", { preHandler: [requirePermission("conversation:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const query = exceptionsQuerySchema.parse(request.query);
    return { exceptions: await getExceptionQueue(request.orgId!, request.authUser!.id, query) };
  });
}
