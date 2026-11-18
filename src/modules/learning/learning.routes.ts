import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createFeedbackSchema, createKnowledgeItemSchema, listFeedbackQuerySchema, listKnowledgeQuerySchema, requestKnowledgeApprovalSchema } from "./learning.schemas.js";
import { archiveKnowledgeItem, createFeedback, createKnowledgeItem, listFeedback, listKnowledgeItems, rejectKnowledgeItem, requestKnowledgeApproval } from "./learning.service.js";

export async function learningRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/learning/feedback", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const q = listFeedbackQuerySchema.parse(request.query ?? {});
    return listFeedback(request.orgId!, request.authUser!.id, q);
  });

  app.post("/learning/feedback", { preHandler: [requirePermission("conversation:write")] }, async (request, reply) => {
    const input = createFeedbackSchema.parse(request.body ?? {});
    return reply.code(201).send({ item: await createFeedback(request.orgId!, request.authUser!.id, input) });
  });

  app.get("/learning/knowledge", { preHandler: [requirePermission("ai:manage")] }, async (request) => {
    const q = listKnowledgeQuerySchema.parse(request.query ?? {});
    return listKnowledgeItems(request.orgId!, request.authUser!.id, q);
  });

  app.post("/learning/knowledge", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const input = createKnowledgeItemSchema.parse(request.body ?? {});
    return reply.code(201).send(await createKnowledgeItem(request.orgId!, request.authUser!.id, input));
  });

  app.post("/learning/knowledge/:id/request-approval", { preHandler: [requirePermission("ai:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = requestKnowledgeApprovalSchema.parse(request.body ?? {});
    return requestKnowledgeApproval(request.orgId!, request.authUser!.id, id, input.reason);
  });

  app.post("/learning/knowledge/:id/archive", { preHandler: [requirePermission("ai:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return { item: await archiveKnowledgeItem(request.orgId!, request.authUser!.id, id) };
  });

  app.post("/learning/knowledge/:id/reject", { preHandler: [requirePermission("ai:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = requestKnowledgeApprovalSchema.parse(request.body ?? {});
    return { item: await rejectKnowledgeItem(request.orgId!, request.authUser!.id, id, input.reason) };
  });
}
