// A draft or internal note does not answer a customer. A failed or unknown
// outbound attempt leaves the original inbound message in need of attention.
export const lastCustomerExchange = `
  LEFT JOIN LATERAL (
    SELECT m.direction, m.body, m.created_at
    FROM messages m
    WHERE m.conversation_id = c.id AND m.type <> 'note'
      AND (m.direction = 'inbound' OR m.status IN ('queued','sent','delivered','read'))
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
  ) exchange ON true
`;

export const needsReply = "c.status IN ('open','pending','handoff') AND exchange.direction = 'inbound'";
export const handoffs = "c.status = 'handoff' AND c.automation_paused";
export const dueFollowUps = "c.status IN ('open','pending','handoff') AND c.next_followup_at <= now()";
