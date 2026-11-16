import type pg from "pg";
import { pool } from "../../db.js";

export interface AuditInput {
  organizationId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType?: string;
  resourceId?: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * Writes one immutable audit event.
 *
 * Pass `client` when already inside withTenantTransaction so the audit
 * row commits/rolls back WITH the business change (no orphan audits).
 * Pass nothing for standalone events (login, logout, password reset).
 *
 * Never put passwords, tokens, or raw secrets in `metadata`.
 */
export async function recordAudit(
  input: AuditInput,
  client: pg.Pool | pg.PoolClient = pool,
): Promise<void> {
  await client.query(
    `INSERT INTO audit_events
       (organization_id, actor_user_id, action, resource_type,
        resource_id, metadata, ip_address, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      input.organizationId,
      input.actorUserId,
      input.action,
      input.resourceType ?? null,
      input.resourceId ?? null,
      JSON.stringify(input.metadata ?? {}),
      input.ipAddress ?? null,
      input.userAgent ?? null,
    ],
  );
}

/** Request metadata attached by routes for audit context. */
export function auditContext(request: {
  ip: string;
  headers: Record<string, unknown>;
}): { ipAddress: string; userAgent: string | null } {
  const ua = request.headers["user-agent"];
  return {
    ipAddress: request.ip,
    userAgent: typeof ua === "string" ? ua.slice(0, 500) : null,
  };
}
