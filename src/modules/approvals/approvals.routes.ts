import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { executeApprovedRequest } from "./approvals.executor.js";
import { automationPolicySchema, createApprovalRequestSchema, decisionSchema, evaluateActionSchema, listApprovalsQuerySchema } from "./approvals.schemas.js";
import { createApprovalRequest, decideApprovalRequest, evaluateAction, getApprovalRequest, getAutomationPolicy, listApprovalRequests, upsertAutomationPolicy } from "./approvals.service.js";

export async function approvalRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/automation/policy", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    return { policy: await getAutomationPolicy(request.orgId!, request.authUser!.id) };
  });

  app.put("/automation/policy", { preHandler: [requirePermission("conversation:write")] }, async (request) => {
    const input = automationPolicySchema.parse(request.body ?? {});
    return { policy: await upsertAutomationPolicy(request.orgId!, request.authUser!.id, input) };
  });

  app.post("/automation/evaluate", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const input = evaluateActionSchema.parse(request.body);
    return { evaluation: await evaluateAction(request.orgId!, request.authUser!.id, input) };
  });

  app.get("/approvals", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const query = listApprovalsQuerySchema.parse(request.query);
    return listApprovalRequests(request.orgId!, request.authUser!.id, query.status, query.limit, query.offset);
  });

  app.post("/approvals", { preHandler: [requirePermission("conversation:write")] }, async (request, reply) => {
    const input = createApprovalRequestSchema.parse(request.body);
    const created = await createApprovalRequest(request.orgId!, request.authUser!.id, input);
    return reply.code(201).send({ request: created });
  });

  app.get("/approvals/:id", { preHandler: [requirePermission("conversation:read")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return { request: await getApprovalRequest(request.orgId!, request.authUser!.id, id) };
  });

  app.post("/approvals/:id/approve", { preHandler: [requirePermission("conversation:write")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const input = z.object({ reason: z.string().max(1000).optional(), execute: z.boolean().optional() }).parse(request.body ?? {});
    const decided = await decideApprovalRequest(request.orgId!, request.authUser!.id, id, true, input.reason);
    if (input.execute === false) return { request: decided, executed: false };
    const executed = await executeApprovedRequest(request.orgId!, request.authUser!.id, id);
    return { ...executed, executed: true };
  });

  app.post("/approvals/:id/reject", { preHandler: [requirePermission("conversation:write")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const input = decisionSchema.parse(request.body ?? {});
    return { request: await decideApprovalRequest(request.orgId!, request.authUser!.id, id, false, input.reason) };
  });

  app.post("/approvals/:id/execute", { preHandler: [requirePermission("conversation:write")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const executed = await executeApprovedRequest(request.orgId!, request.authUser!.id, id);
    return { ...executed, executed: true };
  });
}
