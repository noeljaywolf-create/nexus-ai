import type { FastifyReply, FastifyRequest } from "fastify";
import { forbidden, unauthorized } from "../errors.js";
import { verifyAccessToken } from "../utils/jwt.js";
import { pool } from "../db.js";
import { ACCESS_COOKIE, assertBrowserOrigin, readBrowserCookie } from "../modules/auth/browser-session.js";

export interface AuthUser {
  id: string;
  email: string;
  sessionId: string;
}

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the preHandler hooks below. */
    authUser?: AuthUser;
    orgId?: string;
    membershipRole?: string;
  }
}

/** Validates either a Bearer JWT or browser access cookie, never both. */
export async function requireAuth(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const header = request.headers.authorization;
  const browserToken = readBrowserCookie(request, ACCESS_COOKIE);
  if (header && browserToken) throw unauthorized("Conflicting credentials");
  if (header && !header.startsWith("Bearer ")) throw unauthorized("Invalid Authorization header");
  const token = header ? header.slice("Bearer ".length) : browserToken;
  if (!token) throw unauthorized("Missing authentication token");
  if (browserToken && !["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    assertBrowserOrigin(request);
  }
  let user: AuthUser;
  try {
    user = verifyAccessToken(token);
  } catch {
    throw unauthorized("Invalid or expired token");
  }
  const session = await pool.query(
    `SELECT id FROM sessions WHERE id = $1 AND user_id = $2
       AND revoked_at IS NULL AND expires_at > now()`,
    [user.sessionId, user.id],
  );
  if (!session.rows[0]) throw unauthorized("Invalid or expired session");
  request.authUser = user;
}

/**
 * Requires an active membership in the org named by the X-Org-Id header.
 * Must run AFTER requireAuth.
 *
 * Every tenant-scoped handler reads the org from req.orgId — never from
 * the request body — so a client cannot cross tenants by forging an id.
 */
export async function requireOrgMembership(
  request: FastifyRequest,
  _reply: FastifyReply,
): Promise<void> {
  const user = request.authUser;
  if (!user) throw unauthorized();

  const header = request.headers["x-org-id"];
  const orgId = Array.isArray(header) ? header[0] : header;
  if (!orgId) {
    throw forbidden("X-Org-Id header is required");
  }

  // Membership lookup runs on the app pool. Because memberships has RLS
  // and we are not in a tenant transaction yet, this specific check query
  // needs to run with the owner-free path — we therefore query through a
  // dedicated non-RLS helper: memberships policy uses app.current_org_id,
  // so we set it just for this verification transaction.
  const { withTenantTransaction } = await import("../db.js");
  const role = await withTenantTransaction(orgId, user.id, async (client) => {
    const { rows } = await client.query(
      `SELECT role FROM memberships
       WHERE organization_id = $1 AND user_id = $2`,
      [orgId, user.id],
    );
    return rows[0]?.role as string | undefined;
  });

  if (!role) {
    // Security telemetry: a valid user presenting another org's id is either a
    // client bug or an attack. Audited under the claimed org (visible to that
    // org's owners) with no other tenant data; failure must not change the 403.
    try {
      const { recordAudit } = await import("../modules/audit/audit.service.js");
      await withTenantTransaction(orgId, user.id, async (client) => {
        await recordAudit({ organizationId: orgId, actorUserId: user.id, action: "security.cross_tenant_denied", resourceType: "organization", metadata: { endpoint: request.routeOptions?.url ?? request.url.split("?")[0] ?? "" } }, client);
      });
    } catch { /* never block the denial on telemetry */ }
    // Do not reveal whether the org exists.
    throw forbidden("Not a member of this organization");
  }

  request.orgId = orgId;
  request.membershipRole = role;
}
