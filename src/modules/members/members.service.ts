import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";

/**
 * Staff management for one organization. Role changes are the tenant's own
 * RBAC data, but they are guarded: the last owner can never be demoted or
 * removed (a workspace must always stay administrable), and every change is
 * audited. Route layer restricts this to owner/admin (member:update).
 */

export const ASSIGNABLE_ROLES = ["owner", "admin", "manager", "agent", "viewer"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export interface MemberDto {
  userId: string;
  fullName: string;
  email: string;
  role: string;
  joinedAt: string;
}

function mapMember(r: Record<string, unknown>): MemberDto {
  return {
    userId: r.user_id as string,
    fullName: (r.full_name as string) ?? "",
    email: (r.email as string) ?? "",
    role: r.role as string,
    joinedAt: (r.created_at as Date).toISOString(),
  };
}

export async function listMembers(organizationId: string, userId: string): Promise<{ members: MemberDto[] }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT m.user_id, m.role, m.created_at, u.full_name, u.email
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.organization_id = $1 ORDER BY m.role, u.email`,
      [organizationId],
    );
    return { members: rows.map(mapMember) };
  });
}

async function assertOwnerRemains(client: pg.PoolClient, organizationId: string, targetRole: string): Promise<void> {
  if (targetRole !== "owner") return;
  const { rows } = await client.query(`SELECT count(*)::int AS n FROM memberships WHERE organization_id = $1 AND role = 'owner'`, [organizationId]);
  if (Number(rows[0]?.n ?? 0) <= 1) {
    throw badRequest("The last owner cannot be removed or demoted; transfer ownership first.");
  }
}

/** Adds an EXISTING NEXUS user (by email) to this organization with a role. */
export async function addMember(organizationId: string, actorUserId: string, input: { email: string; role: AssignableRole }): Promise<MemberDto> {
  return withTenantTransaction(organizationId, actorUserId, async (client) => {
    const { rows: userRows } = await client.query(`SELECT id, full_name, email FROM users WHERE lower(email) = $1`, [input.email.toLowerCase().trim()]);
    const user = userRows[0];
    if (!user) throw notFound("No NEXUS account with that email. The person must register first; adding unknown accounts would create shadow users.");
    const existing = await client.query(`SELECT role FROM memberships WHERE organization_id = $1 AND user_id = $2`, [organizationId, user.id]);
    if (existing.rows[0]) throw badRequest(`This person is already a member (${existing.rows[0].role as string}). Change their role instead.`);
    const inserted = await client.query(
      `INSERT INTO memberships (organization_id, user_id, role) VALUES ($1,$2,$3) RETURNING user_id, role, created_at`,
      [organizationId, user.id, input.role],
    );
    await recordAudit({ organizationId, actorUserId, action: "member.added", resourceType: "membership", resourceId: user.id as string, metadata: { role: input.role } }, client);
    return mapMember({ ...inserted.rows[0], full_name: user.full_name, email: user.email });
  });
}

export async function updateMemberRole(organizationId: string, actorUserId: string, targetUserId: string, role: AssignableRole): Promise<MemberDto> {
  return withTenantTransaction(organizationId, actorUserId, async (client) => {
    const current = (await client.query(`SELECT role FROM memberships WHERE organization_id = $1 AND user_id = $2 FOR UPDATE`, [organizationId, targetUserId])).rows[0];
    if (!current) throw notFound("Member not found");
    if (current.role === "owner" && role !== "owner") await assertOwnerRemains(client, organizationId, "owner");
    const { rows } = await client.query(
      `UPDATE memberships SET role = $3 WHERE organization_id = $1 AND user_id = $2 RETURNING user_id, role, created_at`,
      [organizationId, targetUserId, role],
    );
    const user = (await client.query(`SELECT full_name, email FROM users WHERE id = $1`, [targetUserId])).rows[0];
    await recordAudit({ organizationId, actorUserId, action: "member.role_changed", resourceType: "membership", resourceId: targetUserId, metadata: { from: current.role as string, to: role } }, client);
    return mapMember({ ...rows[0], full_name: user?.full_name, email: user?.email });
  });
}

export async function removeMember(organizationId: string, actorUserId: string, targetUserId: string): Promise<{ removed: true }> {
  return withTenantTransaction(organizationId, actorUserId, async (client) => {
    const current = (await client.query(`SELECT role FROM memberships WHERE organization_id = $1 AND user_id = $2 FOR UPDATE`, [organizationId, targetUserId])).rows[0];
    if (!current) throw notFound("Member not found");
    await assertOwnerRemains(client, organizationId, current.role as string);
    await client.query(`DELETE FROM memberships WHERE organization_id = $1 AND user_id = $2`, [organizationId, targetUserId]);
    await recordAudit({ organizationId, actorUserId, action: "member.removed", resourceType: "membership", resourceId: targetUserId, metadata: { role: current.role as string } }, client);
    return { removed: true };
  });
}
