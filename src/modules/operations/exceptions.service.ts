import { withTenantTransaction } from "../../db.js";
import type { ExceptionsQuery } from "./exceptions.schemas.js";
import { buildExceptionQueue, type ExceptionFact } from "./exceptions.model.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";
export type { ExceptionItem, ExceptionQueue } from "./exceptions.model.js";

// Explicit tenant predicates supplement RLS, including every lateral lookup and join.
// Each bucket fetches one extra row so truncation is visible. No bodies, provider
// errors, credentials, recipient numbers, or raw payloads are selected.
// Log-mode sends (provider_message_id LIKE 'log_%' on the message or its job,
// or messages.metadata->>'mode'='log') persist status='sent' but were never
// delivered: they must neither satisfy a reply (waiting) nor be treated as the
// latest real outbound outcome (lateral o).
export const exceptionFactsSql = `
WITH facts AS MATERIALIZED (
 SELECT c.id, c.status, c.automation_paused, am.user_id AS assigned_user_id,
   left(ct.name, 120) AS contact_name, c.updated_at, c.last_message_at,
   i.id AS inbound_id, i.created_at AS inbound_at,
   o.id AS outbound_id, o.created_at AS outbound_at,
   CASE WHEN o.status IN ('delivered','read') THEN o.status
        WHEN o.status = 'unknown' OR j.status = 'unknown' THEN 'unknown'
        WHEN j.status = 'failed' THEN 'failed' ELSE o.status END AS outbound_status,
   j.id AS job_id,
   (i.id IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM messages r WHERE r.organization_id = $1 AND r.conversation_id = c.id
       AND r.direction = 'outbound' AND r.status IN ('sent','delivered','read')
       AND (r.provider_message_id IS NULL OR r.provider_message_id NOT LIKE 'log_%')
       AND r.metadata->>'mode' IS DISTINCT FROM 'log'
       AND NOT EXISTS (
         SELECT 1 FROM outbound_jobs lj WHERE lj.organization_id = $1 AND lj.message_id = r.id
           AND lj.provider_message_id LIKE 'log_%'
       )
       AND (r.status IN ('delivered','read') OR NOT EXISTS (
         SELECT 1 FROM outbound_jobs rj WHERE rj.organization_id = $1 AND rj.message_id = r.id
           AND rj.status IN ('failed','unknown')
       ))
       AND r.created_at > i.created_at
   )) AS waiting
 FROM conversations c
 JOIN contacts ct ON ct.id = c.contact_id AND ct.organization_id = $1
 LEFT JOIN memberships am ON am.organization_id = $1 AND am.user_id = c.assigned_user_id
 LEFT JOIN LATERAL (
   SELECT m.id, m.created_at FROM messages m
   WHERE m.organization_id = $1 AND m.conversation_id = c.id AND m.direction = 'inbound'
   ORDER BY m.created_at DESC, m.id DESC LIMIT 1
 ) i ON true
 LEFT JOIN LATERAL (
   SELECT m.id, m.created_at, m.status FROM messages m
   WHERE m.organization_id = $1 AND m.conversation_id = c.id AND m.direction = 'outbound'
     AND (m.provider_message_id IS NULL OR m.provider_message_id NOT LIKE 'log_%')
     AND m.metadata->>'mode' IS DISTINCT FROM 'log'
     AND NOT EXISTS (
       SELECT 1 FROM outbound_jobs lj WHERE lj.organization_id = $1 AND lj.message_id = m.id
         AND lj.provider_message_id LIKE 'log_%'
     )
     AND (m.status IN ('sent','delivered','read','failed','unknown') OR EXISTS (
       SELECT 1 FROM outbound_jobs xj WHERE xj.organization_id = $1 AND xj.message_id = m.id
         AND xj.status IN ('failed','unknown')
     ))
   ORDER BY m.created_at DESC, m.id DESC LIMIT 1
 ) o ON true
 LEFT JOIN outbound_jobs j ON j.message_id = o.id AND j.organization_id = $1
  WHERE c.organization_id = $1 AND c.status IN ('open','pending','handoff')
    AND ($2::uuid IS NULL OR c.assigned_user_id = $2::uuid)
), candidates AS (
 (SELECT * FROM facts WHERE status = 'handoff' OR automation_paused
  ORDER BY updated_at ASC, id LIMIT 101)
 UNION
 (SELECT * FROM facts WHERE waiting ORDER BY inbound_at ASC, id LIMIT 101)
 UNION
 (SELECT * FROM facts WHERE outbound_status IN ('failed','unknown')
  ORDER BY outbound_at ASC, id LIMIT 101)
 UNION
 (SELECT * FROM facts WHERE assigned_user_id IS NULL OR last_message_at < now() - interval '24 hours'
  ORDER BY coalesce(last_message_at,updated_at) ASC, id LIMIT 101)
)
SELECT * FROM candidates LIMIT 404`;

export async function getExceptionQueue(organizationId: string, userId: string | null, query: ExceptionsQuery) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const cfg = await client.query(`SELECT sla_reply_due_minutes, sla_reply_overdue_minutes FROM ai_configs WHERE organization_id = $1 LIMIT 1`, [organizationId]);
    const result = await client.query<ExceptionFact>(exceptionFactsSql, [organizationId, agentId]);
    return buildExceptionQueue(result.rows, query, {
      replyDueMinutes: Number(cfg.rows[0]?.sla_reply_due_minutes ?? 30),
      replyOverdueMinutes: Number(cfg.rows[0]?.sla_reply_overdue_minutes ?? 120),
    }, new Date(), userId);
  });
}
