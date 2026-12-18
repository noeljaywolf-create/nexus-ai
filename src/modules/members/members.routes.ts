import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { ASSIGNABLE_ROLES, addMember, listMembers, removeMember, updateMemberRole } from "./members.service.js";

const roleSchema = z.enum(ASSIGNABLE_ROLES);
const memberParams = z.object({ userId: z.uuid() });

/**
 * Staff management for the active organization. Owner/admin only
 * (member:update); role changes are guarded by the last-owner rule in the
 * service and fully audited.
 */
export async function memberRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/members", { preHandler: [requirePermission("member:update")] }, async (request) =>
    listMembers(request.orgId!, request.authUser!.id));

  app.post("/members", { preHandler: [requirePermission("member:update")] }, async (request, reply) => {
    const input = z.object({ email: z.email().max(320), role: roleSchema }).parse(request.body);
    return reply.code(201).send({ member: await addMember(request.orgId!, request.authUser!.id, input) });
  });

  app.patch("/members/:userId", { preHandler: [requirePermission("member:update")] }, async (request) => {
    const { userId } = memberParams.parse(request.params);
    const { role } = z.object({ role: roleSchema }).parse(request.body);
    return { member: await updateMemberRole(request.orgId!, request.authUser!.id, userId, role) };
  });

  app.delete("/members/:userId", { preHandler: [requirePermission("member:update")] }, async (request, reply) => {
    const { userId } = memberParams.parse(request.params);
    await removeMember(request.orgId!, request.authUser!.id, userId);
    return reply.code(204).send();
  });
}
