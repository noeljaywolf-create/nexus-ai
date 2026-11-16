import { z } from "zod";
import { withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";

export const searchContactsQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type SearchContactsQuery = z.infer<typeof searchContactsQuerySchema>;

export interface ContactDto {
  id: string;
  name: string | null;
  waId: string | null;
  phone: string | null;
  email: string | null;
  tags: string[];
  optOut: boolean;
  consentStatus: string;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: Record<string, unknown>): ContactDto {
  return {
    id: row.id as string,
    name: (row.name as string | null) ?? null,
    waId: (row.wa_id as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    tags: (row.tags as string[] | null) ?? [],
    optOut: Boolean(row.opt_out),
    consentStatus: row.consent_status as string,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

export async function searchContacts(
  organizationId: string,
  userId: string | null,
  query: SearchContactsQuery,
): Promise<{ contacts: ContactDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    let where = "";
    if (query.search) {
      params.push(`%${query.search}%`);
      where = `WHERE name ILIKE $1 OR phone ILIKE $1 OR wa_id ILIKE $1 OR email ILIKE $1`;
    }

    const count = await client.query(
      `SELECT count(*)::int AS total FROM contacts ${where}`,
      params,
    );

    params.push(query.limit, query.offset);
    const { rows } = await client.query(
      `SELECT * FROM contacts ${where}
       ORDER BY updated_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      contacts: rows.map(toDto),
      total: count.rows[0].total as number,
    };
  });
}

export interface ContactJourney {
  contact: ContactDto;
  attribution: { confidence: "high" | "medium" | "low" | "none"; signals: string[] };
  summary: { conversations: number; leads: number; orders: number; trackingEvents: number; revenueCents: number };
  timeline: Array<{ type: string; at: string; data: Record<string, unknown> }>;
}

export async function getContactJourney(organizationId: string, userId: string | null, contactId: string): Promise<ContactJourney> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const c = await client.query("SELECT * FROM contacts WHERE id = $1", [contactId]);
    if (!c.rows[0]) throw notFound("Contact not found");
    const contact = toDto(c.rows[0] as Record<string, unknown>);

    const convs = await client.query(`SELECT id, channel, status, campaign_id, last_message_at, created_at, updated_at FROM conversations WHERE contact_id = $1 ORDER BY updated_at DESC`, [contactId]);
    const leads = await client.query(`SELECT l.id, l.campaign_id, l.conversation_id, l.status, l.score, l.source, l.created_at, l.updated_at, c.name AS campaign_name
                 FROM campaign_leads l JOIN campaigns c ON c.id = l.campaign_id WHERE l.contact_id = $1 ORDER BY l.updated_at DESC`, [contactId]);
    const orders = await client.query(`SELECT id, campaign_id, conversation_id, lead_id, status, currency, total_cents, external_id, created_at, updated_at, placed_at
                 FROM orders WHERE contact_id = $1 ORDER BY created_at DESC`, [contactId]);
    const events = await client.query(`SELECT id, campaign_id, event_type, external_id, metadata, occurred_at, created_at
                 FROM tracking_events WHERE contact_id = $1 ORDER BY occurred_at DESC, created_at DESC LIMIT 200`, [contactId]);

    const timeline: Array<{ type: string; at: string; data: Record<string, unknown> }> = [];
    for (const row of events.rows) timeline.push({ type: `tracking.${row.event_type}`, at: (row.occurred_at as Date).toISOString(), data: { id: row.id, campaignId: row.campaign_id, externalId: row.external_id, metadata: row.metadata ?? {} } });
    for (const row of orders.rows) timeline.push({ type: "order", at: (row.created_at as Date).toISOString(), data: { id: row.id, status: row.status, totalCents: Number(row.total_cents), campaignId: row.campaign_id, conversationId: row.conversation_id, leadId: row.lead_id } });
    for (const row of leads.rows) timeline.push({ type: "lead", at: (row.updated_at as Date).toISOString(), data: { id: row.id, campaignId: row.campaign_id, campaignName: row.campaign_name, status: row.status, score: row.score, source: row.source } });
    for (const row of convs.rows) timeline.push({ type: "conversation", at: (row.updated_at as Date).toISOString(), data: { id: row.id, channel: row.channel, status: row.status, campaignId: row.campaign_id, lastMessageAt: row.last_message_at } });
    timeline.sort((a, b) => b.at.localeCompare(a.at));

    const revenueCents = orders.rows.filter((o) => ["paid","fulfilled"].includes(o.status as string)).reduce((s, o) => s + Number(o.total_cents), 0)
      - orders.rows.filter((o) => ["cancelled","refunded"].includes(o.status as string) && ["paid","fulfilled"].includes((o.status as string))).length * 0; // net approximation handled via tracking; show gross settled minus cancelled? keep simple
    const netRevenueCents = events.rows.reduce((sum, r) => {
      if (r.event_type === "converted") return sum + Number((r.metadata as any)?.valueCents ?? (r.metadata as any)?.revenueCents ?? 0);
      if (r.event_type === "refunded") return sum - Number((r.metadata as any)?.valueCents ?? (r.metadata as any)?.revenueCents ?? 0);
      return sum;
    }, 0);

    const signals: string[] = [];
    let confidence: "high" | "medium" | "low" | "none" = "none";
    const linkedOrders = orders.rows.filter((o) => o.campaign_id || o.conversation_id || o.lead_id).length;
    const campaignEvents = events.rows.filter((e) => e.campaign_id).length;
    if (linkedOrders > 0 && leads.rows.length > 0) { confidence = "high"; signals.push("orders linked to campaign/lead/conversation context", "contact has campaign lead records"); }
    else if (linkedOrders > 0 || (campaignEvents > 0 && leads.rows.length > 0)) { confidence = "medium"; signals.push(linkedOrders > 0 ? "orders have attribution context" : "campaign events and leads present"); }
    else if (events.rows.length > 0 || convs.rows.length > 0) { confidence = "low"; signals.push("activity exists but direct campaign/order attribution is limited"); }
    else { signals.push("no attributed activity yet"); }

    return {
      contact,
      attribution: { confidence, signals },
      summary: { conversations: convs.rows.length, leads: leads.rows.length, orders: orders.rows.length, trackingEvents: events.rows.length, revenueCents: Math.max(0, netRevenueCents) },
      timeline: timeline.slice(0, 100),
    };
  });
}
