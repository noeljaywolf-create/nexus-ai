// A draft or internal note does not answer a customer. A failed or unknown
// outbound attempt leaves the original inbound message in need of attention.
// Log-mode sends (provider_message_id LIKE 'log_%' or metadata.mode='log')
// persist status='sent' but were never delivered, so they must not become the
// last exchange / hide a needs-reply conversation. Null-safe: queued outbound
// rows have no provider_message_id yet and still count as the last exchange.
export const lastCustomerExchange = `
  LEFT JOIN LATERAL (
    SELECT m.direction, m.body, m.created_at
    FROM messages m
    WHERE m.conversation_id = c.id AND m.type <> 'note'
      AND (m.direction = 'inbound' OR (m.status IN ('queued','sent','delivered','read')
        AND (m.provider_message_id IS NULL OR m.provider_message_id NOT LIKE 'log_%')
        AND m.metadata->>'mode' IS DISTINCT FROM 'log'))
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
  ) exchange ON true
`;

export const needsReply = "c.status IN ('open','pending','handoff') AND exchange.direction = 'inbound'";
export const handoffs = "c.status = 'handoff' AND c.automation_paused";
export const dueFollowUps = "c.status IN ('open','pending','handoff') AND c.next_followup_at <= now()";
