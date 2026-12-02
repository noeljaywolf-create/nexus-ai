import { withTenantTransaction } from "../../db.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";
import { dueFollowUps, handoffs, lastCustomerExchange, needsReply } from "../whatsapp/inbox-queries.js";

export async function getInboxCounts(organizationId: string, userId: string) {
  return withTenantTransaction(organizationId, userId, async client => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const { rows } = await client.query(
      `SELECT count(*)::int AS "all",
              count(*) FILTER (WHERE c.assigned_user_id = $2)::int AS mine,
              count(*) FILTER (WHERE c.assigned_user_id IS NULL)::int AS unassigned,
              count(*) FILTER (WHERE ${needsReply})::int AS "needs-reply",
              count(*) FILTER (WHERE ${handoffs})::int AS handoffs,
              count(*) FILTER (WHERE ${dueFollowUps})::int AS "follow-ups"
       FROM conversations c ${lastCustomerExchange}
       WHERE c.channel = 'whatsapp' AND ($1::uuid IS NULL OR c.assigned_user_id = $1)`,
      [agentId, userId],
    );
    return rows[0];
  });
}

export async function getWhatsAppPerformance(organizationId: string, userId: string, days: number, canReadOrders: boolean) {
  return withTenantTransaction(organizationId, userId, async client => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const { rows } = await client.query<{ day: string; count: number }>(
      `WITH periods AS (
         SELECT generate_series(
           (now() AT TIME ZONE 'UTC')::date - ($2::int - 1),
           (now() AT TIME ZONE 'UTC')::date, interval '1 day'
         )::date AS day
       ), daily AS (
         SELECT (c.created_at AT TIME ZONE 'UTC')::date AS day, count(*)::int AS count
         FROM conversations c
         WHERE c.channel = 'whatsapp' AND ($1::uuid IS NULL OR c.assigned_user_id = $1)
           AND c.created_at >= (((now() AT TIME ZONE 'UTC')::date - ($2::int - 1))::timestamp AT TIME ZONE 'UTC')
         GROUP BY 1
       )
       SELECT periods.day::text AS day, coalesce(daily.count, 0) AS count
       FROM periods LEFT JOIN daily USING (day) ORDER BY periods.day`,
      [agentId, days],
    );

    const orders = canReadOrders ? (await client.query<{ currency: string; count: number; totalCents: string }>(
      `SELECT o.currency, count(*)::int AS count, sum(o.total_cents)::text AS "totalCents"
       FROM orders o JOIN conversations c ON c.id = o.conversation_id
       WHERE c.channel = 'whatsapp' AND ($1::uuid IS NULL OR c.assigned_user_id = $1)
         AND o.status IN ('pending','paid','fulfilled')
         AND coalesce(o.placed_at, o.created_at) >= (((now() AT TIME ZONE 'UTC')::date - ($2::int - 1))::timestamp AT TIME ZONE 'UTC')
         AND coalesce(o.placed_at, o.created_at) <= now()
       GROUP BY o.currency ORDER BY o.currency`,
      [agentId, days],
    )).rows : null;
    return { activity: rows, conversations: rows.reduce((sum, row) => sum + row.count, 0), orders };
  });
}

export async function getWorkspaceActivity(organizationId: string, userId: string, canReadOrders: boolean) {
  return withTenantTransaction(organizationId, userId, async client => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const { rows } = await client.query(
      `WITH visible AS (
        SELECT c.id, coalesce(ct.name, ct.phone, ct.wa_id, 'Contact') AS customer
        FROM conversations c JOIN contacts ct ON ct.id = c.contact_id
        WHERE c.channel = 'whatsapp' AND ($1::uuid IS NULL OR c.assigned_user_id = $1)
      ), activity AS (
         (SELECT m.id, v.customer, CASE WHEN m.direction = 'inbound' THEN 'Message received'
                WHEN m.status = 'sent' AND (m.metadata->>'mode' = 'log' OR left(m.provider_message_id, 4) = 'log_') THEN 'Reply recorded (not delivered)'
                ELSE 'Outbound reply' END AS event,
                CASE WHEN m.direction = 'outbound' AND m.status = 'sent'
                  AND (m.metadata->>'mode' = 'log' OR left(m.provider_message_id, 4) = 'log_') THEN 'recorded' ELSE m.status END AS status,
                m.created_at AS "time", 'conversation' AS kind, v.id AS target
         FROM messages m JOIN visible v ON v.id = m.conversation_id
         WHERE m.type <> 'note' AND m.status <> 'draft' ORDER BY m.created_at DESC, m.id DESC LIMIT 10)
        UNION ALL
        (SELECT o.id, v.customer, 'Order recorded', o.status, o.created_at, 'order', o.id
         FROM orders o JOIN visible v ON v.id = o.conversation_id
         WHERE $2::boolean ORDER BY o.created_at DESC, o.id DESC LIMIT 10)
        UNION ALL
        (SELECT a.id, v.customer, 'Approval requested', a.status, a.created_at, 'approval', a.id
         FROM approval_requests a JOIN visible v ON a.resource_type = 'conversation' AND v.id = a.resource_id
         ORDER BY a.created_at DESC, a.id DESC LIMIT 10)
      )
      SELECT * FROM activity ORDER BY "time" DESC, id DESC LIMIT 10`,
      [agentId, canReadOrders],
    );
    return { items: rows };
  });
}
