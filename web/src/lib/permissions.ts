/**
 * UI permission mirror (convenience only).
 *
 * The backend (src/rbac/permissions.ts) is the single authority; this mirror
 * exists so navigation does not show controls a role cannot use. It must stay
 * in sync manually and only affects visibility, never access.
 */
export const ROLE_PERMISSIONS: Record<string, readonly string[]> = {
  owner: ["*"],
  admin: [
    "customer:create", "customer:read", "customer:update", "customer:delete", "member:invite", "member:update",
    "audit:read", "campaign:create", "campaign:read", "campaign:update", "campaign:delete", "tracking:read",
    "conversation:read", "conversation:write", "whatsapp:manage", "ai:manage", "ai:use", "api_key:manage",
    "integration:manage", "contact:read", "contact:consent", "inventory:read", "inventory:manage",
    "order:read", "order:create", "order:update", "sales:read", "sales:manage", "approval:read", "approval:manage",
  ],
  manager: [
    "customer:create", "customer:read", "customer:update", "customer:delete", "audit:read",
    "campaign:create", "campaign:read", "campaign:update", "campaign:delete", "tracking:read",
    "conversation:read", "conversation:write", "ai:use", "contact:read", "contact:consent",
    "inventory:read", "inventory:manage", "order:read", "order:create", "order:update",
    "sales:read", "sales:manage", "approval:read", "approval:manage",
  ],
  agent: [
    "contact:read", "customer:create", "customer:read", "customer:update", "campaign:read",
    "conversation:read", "conversation:write", "ai:use", "inventory:read", "order:read", "sales:read",
  ],
  viewer: ["customer:read", "campaign:read", "conversation:read", "contact:read", "inventory:read", "order:read", "sales:read"],
};

export function roleCan(role: string | null | undefined, permission: string): boolean {
  if (!role) return false;
  const permissions = ROLE_PERMISSIONS[role];
  if (!permissions) return false;
  return permissions.includes("*") || permissions.includes(permission);
}
