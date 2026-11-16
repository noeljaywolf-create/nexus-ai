import type pg from "pg";
import { notFound } from "../../errors.js";

/** Consistent contact -> conversation -> job ordering, allowing FK key shares. */
export async function lockConversation(client: pg.PoolClient, conversationId: string): Promise<void> {
  const identity = await client.query("SELECT contact_id FROM conversations WHERE id = $1", [conversationId]);
  if (!identity.rows[0]) throw notFound("Conversation not found");
  await client.query("SELECT id FROM contacts WHERE id = $1 FOR NO KEY UPDATE", [identity.rows[0].contact_id]);
  const row = await client.query("SELECT id FROM conversations WHERE id = $1 FOR NO KEY UPDATE", [conversationId]);
  if (!row.rows[0]) throw notFound("Conversation not found");
}

/** Never cancel sending/unknown jobs: their external outcome may already exist. */
export async function cancelUnsent(
  client: pg.PoolClient,
  scope: { contactId: string } | { conversationId: string },
  aiOnly: boolean,
  reason: string,
): Promise<void> {
  const contactScope = "contactId" in scope;
  const changed = await client.query(
    `UPDATE outbound_jobs j SET status = 'cancelled', lease_token = NULL, leased_until = NULL,
       last_error = $2, updated_at = now()
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE j.message_id = m.id AND ${contactScope ? "c.contact_id" : "c.id"} = $1
       AND (NOT $3::boolean OR m.sender = 'ai') AND j.status IN ('pending', 'retry', 'claimed')
     RETURNING j.message_id`,
    [contactScope ? scope.contactId : scope.conversationId, reason, aiOnly],
  );
  if (changed.rows.length) {
    await client.query("UPDATE messages SET status = 'cancelled' WHERE id = ANY($1::uuid[]) AND status = 'queued'", [changed.rows.map((row) => row.message_id)]);
  }
}
