import type pg from "pg";
import { forbidden, notFound } from "../../errors.js";

/** API-key calls have no member identity; their separate scopes govern access. */
export async function agentIdForConversationAccess(
  client: pg.PoolClient, organizationId: string, userId: string | null,
): Promise<string | null> {
  if (userId === null) return null;
  const { rows } = await client.query(
    "SELECT role FROM memberships WHERE organization_id = $1 AND user_id = $2",
    [organizationId, userId],
  );
  if (!rows[0]) throw forbidden("Not a member of this organization");
  return rows[0].role === "agent" ? userId : null;
}

/** Call within the tenant transaction, after the conversation lock for mutations.
 * A share lock keeps assignment stable through reads (including media and assist).
 */
export async function assertConversationAccess(
  client: pg.PoolClient, organizationId: string, userId: string | null, conversationId: string,
): Promise<void> {
  const agentId = await agentIdForConversationAccess(client, organizationId, userId);
  const { rows } = await client.query(
    `SELECT id FROM conversations WHERE id = $1
       ${agentId ? "AND assigned_user_id = $2" : ""} FOR SHARE`,
    agentId ? [conversationId, agentId] : [conversationId],
  );
  if (!rows[0]) throw notFound("Conversation not found");
}
