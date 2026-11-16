import type { FastifyReply, FastifyRequest } from "fastify";
import { forbidden, unauthorized } from "../errors.js";
import { roleHasPermission } from "../rbac/permissions.js";

/**
 * Requires req.membershipRole (set by requireOrgMembership) to grant
 * `permission`. Must run AFTER requireAuth + requireOrgMembership.
 *
 * Example:
 *   app.post("/customers", {
 *     preHandler: [requireAuth, requireOrgMembership, requirePermission("customer:create")]
 *   }, handler)
 */
export function requirePermission(permission: string) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const role = request.membershipRole;
    if (!role) {
      // requireOrgMembership did not run — treat as unauthenticated context.
      throw unauthorized();
    }
    if (!roleHasPermission(role, permission)) {
      throw forbidden(`Role "${role}" is not allowed to perform this action`);
    }
  };
}
