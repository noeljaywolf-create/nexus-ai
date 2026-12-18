import { withTenantTransaction } from "../../db.js";
import type { AttentionQuery } from "./attention.schemas.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";

export interface AttentionItem {
  id: string;
  type: "conversation_handoff" | "conversation_needs_reply" | "lead_hot" | "conversation_stale" | "campaign_needs_attention";
  priority: "high" | "medium" | "low";
  entityType: "conversation" | "lead" | "campaign";
  entityId: string;
  title: string;
  reason: string;
  suggestedAction: string;
  assignedUserId?: string | null;
  assignedUserName?: string | null;
  sla?: { state: "ok" | "due_soon" | "overdue"; ageMinutes: number | null };
  metadata: Record<string, unknown>;
  updatedAt: string;
}

export interface AttentionQueue {
  generatedAt: string;
  summary: { total: number; high: number; medium: number; low: number };
  items: AttentionItem[];
}

function priorityRank(p: AttentionItem["priority"]): number {
  return p === "high" ? 0 : p === "medium" ? 1 : 2;
}

function slaFor(updatedAt: string | null, overdueMins: number, dueSoonMins: number): { state: "ok" | "due_soon" | "overdue"; ageMinutes: number | null } {
  if (!updatedAt) return { state: "ok", ageMinutes: null };
  const ageMinutes = Math.max(0, Math.floor((Date.now() - new Date(updatedAt).getTime()) / 60000));
  if (ageMinutes >= overdueMins) return { state: "overdue", ageMinutes };
  if (ageMinutes >= dueSoonMins) return { state: "due_soon", ageMinutes };
  return { state: "ok", ageMinutes };
}

export async function getAttentionQueue(organizationId: string, userId: string | null, query: AttentionQuery): Promise<AttentionQueue> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const cfg = await client.query(`SELECT sla_reply_due_minutes, sla_reply_overdue_minutes, sla_handoff_overdue_minutes FROM ai_configs WHERE organization_id = $1`, [organizationId]);
    const replyDue = Number(cfg.rows[0]?.sla_reply_due_minutes ?? 30);
    const replyOverdue = Number(cfg.rows[0]?.sla_reply_overdue_minutes ?? 120);
    const handoffOverdue = Number(cfg.rows[0]?.sla_handoff_overdue_minutes ?? 60);
    const items: AttentionItem[] = [];

    const handoffs = await client.query(
      `SELECT c.id, c.status, c.updated_at, c.last_message_at, c.assigned_user_id, u.full_name AS assigned_user_name, ct.name, ct.phone, cp.name AS campaign_name
       FROM conversations c
       JOIN contacts ct ON ct.id = c.contact_id
       LEFT JOIN campaigns cp ON cp.id = c.campaign_id
       LEFT JOIN users u ON u.id = c.assigned_user_id
        WHERE c.status = 'handoff' AND c.automation_paused = true
          AND c.organization_id = $1
          AND ($2::uuid IS NULL OR c.assigned_user_id = $2::uuid)
        ORDER BY c.updated_at DESC LIMIT 25`,
      [organizationId, agentId],
    );
    for (const row of handoffs.rows) {
      const updatedAt = (row.updated_at as Date).toISOString();
      const sla = slaFor(updatedAt, handoffOverdue, Math.max(1, Math.floor(handoffOverdue / 2)));
      const assignedUserId = (row.assigned_user_id as string | null) ?? null;
      items.push({
        id: `conversation:${row.id}:handoff`,
        type: "conversation_handoff",
        priority: sla.state === "overdue" && !assignedUserId ? "high" : "high",
        entityType: "conversation",
        entityId: row.id as string,
        title: `Handoff pending: ${row.name ?? row.phone ?? "Contact"}`,
        reason: sla.state === "overdue" ? "Conversation is paused for human handling and handoff SLA is overdue." : "Conversation is paused for human handling and AI will not auto-resume.",
        suggestedAction: !assignedUserId ? "Assign an owner, review context, reply to the contact, then explicitly resume AI if appropriate." : "Review context, reply to the contact, then explicitly resume AI if appropriate.",
        assignedUserId,
        assignedUserName: (row.assigned_user_name as string | null) ?? null,
        sla,
        metadata: { campaignName: row.campaign_name ?? null, status: row.status, escalated: sla.state === "overdue" && !assignedUserId },
        updatedAt,
      });
    }

    const needsReply = await client.query(
      `SELECT c.id, c.status, c.updated_at, c.last_message_at, c.assigned_user_id, u.full_name AS assigned_user_name, ct.name, ct.phone, lm.direction, lm.body
       FROM conversations c
       JOIN contacts ct ON ct.id = c.contact_id
       LEFT JOIN users u ON u.id = c.assigned_user_id
       LEFT JOIN LATERAL (
         SELECT direction, body FROM messages m
          WHERE m.conversation_id = c.id
            AND m.status NOT IN ('draft','cancelled')
            AND NOT (m.direction = 'outbound' AND (m.provider_message_id LIKE 'log_%' OR m.metadata->>'mode' = 'log'))
          ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) lm ON true
        WHERE c.status IN ('open','pending') AND lm.direction = 'inbound'
          AND c.organization_id = $1
          AND ($2::uuid IS NULL OR c.assigned_user_id = $2::uuid)
        ORDER BY c.last_message_at DESC NULLS LAST LIMIT 25`,
      [organizationId, agentId],
    );
    for (const row of needsReply.rows) {
      const updatedAt = (row.last_message_at as Date ?? row.updated_at as Date).toISOString();
      const sla = slaFor(updatedAt, replyOverdue, replyDue);
      const assignedUserId = (row.assigned_user_id as string | null) ?? null;
      items.push({
        id: `conversation:${row.id}:reply`,
        type: "conversation_needs_reply",
        priority: sla.state === "overdue" ? "high" : "high",
        entityType: "conversation",
        entityId: row.id as string,
        title: `Needs reply: ${row.name ?? row.phone ?? "Contact"}`,
        reason: sla.state === "overdue" ? "Latest message is inbound and reply SLA is overdue." : sla.state === "due_soon" ? "Latest message is inbound and reply SLA is due soon." : "Latest message is inbound and no follow-up response has been recorded.",
        suggestedAction: !assignedUserId && sla.state !== "ok" ? "Assign an owner and send a helpful reply or approved template within policy." : "Send a helpful reply or approved template within the service window; qualify intent and next steps.",
        assignedUserId,
        assignedUserName: (row.assigned_user_name as string | null) ?? null,
        sla,
        metadata: { lastPreview: row.body ?? null, escalated: sla.state === "overdue" && !assignedUserId },
        updatedAt,
      });
    }

    const hotLeads = await client.query(
      `SELECT l.id, l.status, l.score, l.updated_at, ct.name, ct.phone, c.name AS campaign_name, l.campaign_id, l.conversation_id
       FROM campaign_leads l
       JOIN contacts ct ON ct.id = l.contact_id
       JOIN campaigns c ON c.id = l.campaign_id
        WHERE l.status IN ('qualified','contacted','new') AND l.score >= 70
          AND l.organization_id = $1 AND c.organization_id = $1
          AND ($2::uuid IS NULL OR l.conversation_id IS NULL OR EXISTS (
            SELECT 1 FROM conversations cv WHERE cv.id = l.conversation_id
              AND cv.organization_id = l.organization_id AND cv.assigned_user_id = $2::uuid))
        ORDER BY l.score DESC, l.updated_at DESC LIMIT 25`,
      [organizationId, agentId],
    );
    for (const row of hotLeads.rows) {
      items.push({
        id: `lead:${row.id}:hot`,
        type: "lead_hot",
        priority: row.score >= 85 ? "high" : "medium",
        entityType: "lead",
        entityId: row.id as string,
        title: `Hot lead: ${row.name ?? row.phone ?? "Contact"}`,
        reason: `Lead score ${row.score} in ${row.campaign_name} is high and not yet converted.`,
        suggestedAction: "Prioritize follow-up, confirm needs/pricing/availability, and move toward conversion or scheduled handoff.",
        metadata: { campaignId: row.campaign_id, campaignName: row.campaign_name, conversationId: row.conversation_id, score: row.score, status: row.status },
        updatedAt: (row.updated_at as Date).toISOString(),
      });
    }

    const stale = await client.query(
      `SELECT c.id, c.updated_at, c.last_message_at, c.assigned_user_id, u.full_name AS assigned_user_name, ct.name, ct.phone
       FROM conversations c
       JOIN contacts ct ON ct.id = c.contact_id
       LEFT JOIN users u ON u.id = c.assigned_user_id
        WHERE c.status = 'open' AND c.last_message_at < now() - interval '24 hours'
          AND c.organization_id = $1
          AND ($2::uuid IS NULL OR c.assigned_user_id = $2::uuid)
        ORDER BY c.last_message_at ASC NULLS LAST LIMIT 20`,
      [organizationId, agentId],
    );
    for (const row of stale.rows) {
      const updatedAt = (row.last_message_at as Date ?? row.updated_at as Date).toISOString();
      items.push({
        id: `conversation:${row.id}:stale`,
        type: "conversation_stale",
        priority: "medium",
        entityType: "conversation",
        entityId: row.id as string,
        title: `Stale conversation: ${row.name ?? row.phone ?? "Contact"}`,
        reason: "Open conversation has had no recent activity for over 24 hours.",
        suggestedAction: "Check if the contact needs help; if the service window is open send a follow-up, otherwise use an approved template or close.",
        assignedUserId: (row.assigned_user_id as string | null) ?? null,
        assignedUserName: (row.assigned_user_name as string | null) ?? null,
        sla: slaFor(updatedAt, 2880, 1440),
        metadata: {},
        updatedAt,
      });
    }

    const weakCampaigns = await client.query(
      `SELECT c.id, c.name, c.status, c.updated_at,
         (SELECT count(*)::int FROM campaign_leads l WHERE l.campaign_id = c.id) AS leads,
         (SELECT count(*)::int FROM campaign_leads l WHERE l.campaign_id = c.id AND l.status = 'converted') AS converted
       FROM campaigns c
       WHERE c.status = 'active' AND c.organization_id = $1
       ORDER BY c.updated_at DESC LIMIT 50`,
      [organizationId],
    );
    for (const row of weakCampaigns.rows) {
      const leads = Number(row.leads);
      const converted = Number(row.converted);
      if (leads >= 5 && converted === 0) {
        items.push({
          id: `campaign:${row.id}:attention`,
          type: "campaign_needs_attention",
          priority: "medium",
          entityType: "campaign",
          entityId: row.id as string,
          title: `Campaign needs attention: ${row.name}`,
          reason: `Active campaign has ${leads} leads but no conversions recorded.`,
          suggestedAction: "Review campaign insights, messaging/offer, response speed, and ROI/spend tracking; test improvements.",
          metadata: { leads, converted, status: row.status },
          updatedAt: (row.updated_at as Date).toISOString(),
        });
      }
    }

    const dedup = new Map<string, AttentionItem>();
    for (const item of items) if (!dedup.has(item.id)) dedup.set(item.id, item);
    const sorted = [...dedup.values()].sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || b.updatedAt.localeCompare(a.updatedAt));
    const limited = sorted.slice(0, query.limit);
    const summary = { total: limited.length, high: limited.filter((i) => i.priority === "high").length, medium: limited.filter((i) => i.priority === "medium").length, low: limited.filter((i) => i.priority === "low").length };
    return { generatedAt: new Date().toISOString(), summary, items: limited };
  });
}
