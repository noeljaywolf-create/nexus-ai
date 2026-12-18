/**
 * Role-Based Access Control.
 *
 * Roles are fixed membership roles stored in memberships.role.
 * Permissions are string capabilities checked at the route layer.
 *
 * This is the single source of truth for "what can each role do".
 * When we add a mutating endpoint, we add a permission here and
 * attach requirePermission(...) to the route.
 */

export const ROLE_PERMISSIONS = {
  owner: ["*"],
  admin: [
    "customer:create",
    "customer:read",
    "customer:update",
    "customer:delete",
    "member:invite",
    "member:update",
    "audit:read",
    "campaign:create",
    "campaign:read",
    "campaign:update",
    "campaign:delete",
    "tracking:read",
    "conversation:read",
    "conversation:write",
    "whatsapp:manage",
    "ai:manage",
    "ai:use",
    "api_key:manage",
    "integration:manage",
    "contact:read",
    "contact:consent",
    "inventory:read",
    "inventory:manage",
    "order:read",
    "order:create",
    "order:update",
    "sales:read",
    "sales:manage",
    "approval:read",
    "approval:manage",
  ],
  manager: [
    "customer:create",
    "customer:read",
    "customer:update",
    "customer:delete",
    "audit:read",
    "campaign:create",
    "campaign:read",
    "campaign:update",
    "campaign:delete",
    "tracking:read",
    "conversation:read",
    "conversation:write",
    "ai:use",
    "contact:read",
    "contact:consent",
    "inventory:read",
    "inventory:manage",
    "order:read",
    "order:create",
    "order:update",
    "sales:read",
    "sales:manage",
    "approval:read",
    "approval:manage",
  ],
  agent: [
    "contact:read",
    "customer:create",
    "customer:read",
    "customer:update",
    "campaign:read",
    "conversation:read",
    "conversation:write",
    "ai:use",
    "inventory:read",
    "order:read",
    "sales:read",
  ],
  viewer: ["customer:read", "campaign:read", "conversation:read", "contact:read", "inventory:read", "order:read", "sales:read"],
} as const;

export type Role = keyof typeof ROLE_PERMISSIONS;
export type Permission = string;

export function roleHasPermission(role: string, permission: Permission): boolean {
  const perms: readonly string[] | undefined =
    ROLE_PERMISSIONS[role as Role];
  if (!perms) return false;
  return perms.includes("*") || perms.includes(permission);
}
