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
    "tracking:read",
    "conversation:read",
    "conversation:write",
    "whatsapp:manage",
    "ai:manage",
    "api_key:manage",
    "contact:read",
    "contact:consent",
    "inventory:read",
    "inventory:manage",
    "sales:read",
    "sales:manage",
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
    "tracking:read",
    "conversation:read",
    "conversation:write",
    "contact:read",
    "contact:consent",
    "inventory:read",
    "inventory:manage",
    "sales:read",
    "sales:manage",
  ],
  agent: [
    "contact:read",
    "customer:create",
    "customer:read",
    "customer:update",
    "campaign:read",
    "conversation:read",
    "conversation:write",
    "inventory:read",
    "sales:read",
  ],
  viewer: ["customer:read", "campaign:read", "conversation:read", "contact:read", "inventory:read", "sales:read"],
} as const;

export type Role = keyof typeof ROLE_PERMISSIONS;
export type Permission = string;

export function roleHasPermission(role: string, permission: Permission): boolean {
  const perms: readonly string[] | undefined =
    ROLE_PERMISSIONS[role as Role];
  if (!perms) return false;
  return perms.includes("*") || perms.includes(permission);
}
