import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";
import { resolveCampaign } from "./campaign.service.js";
import type { TrackingEventInput, TrackingEventType } from "./tracking.schemas.js";

export interface TrackingEventDto {
  id: string;
  eventType: string;
  campaignId: string | null;
  contactId: string | null;
  externalId: string | null;
  metadata: Record<string, unknown>;
  occurredAt: string;
  createdAt: string;
}

export interface IngestResult {
  event: TrackingEventDto | null;
  duplicate: boolean;
}

/** Maps a funnel event onto the lead pipeline stage it implies. */
const LEAD_STATUS_BY_EVENT: Partial<Record<TrackingEventType, string>> = {
  lead: "new",
  message_sent: "contacted",
  reply: "contacted",
  qualified: "qualified",
  handoff: "handoff",
  converted: "converted",
};

function toDto(row: Record<string, unknown>): TrackingEventDto {
  return {
    id: row.id as string,
    eventType: row.event_type as string,
    campaignId: (row.campaign_id as string | null) ?? null,
    contactId: (row.contact_id as string | null) ?? null,
    externalId: (row.external_id as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
    occurredAt: (row.occurred_at as Date).toISOString(),
    createdAt: (row.created_at as Date).toISOString(),
  };
}

interface ContactTarget {
  id: string;
  waId: string | null;
  phone: string | null;
  email: string | null;
}

async function resolveContact(
  client: pg.PoolClient,
  organizationId: string,
  input: TrackingEventInput,
): Promise<ContactTarget | null> {
  if (input.contactId) {
    const { rows } = await client.query(
      "SELECT id, wa_id, phone, email FROM contacts WHERE id = $1",
      [input.contactId],
    );
    const row = rows[0];
    if (!row) throw notFound("Contact not found");
    return {
      id: row.id as string,
      waId: (row.wa_id as string | null) ?? null,
      phone: (row.phone as string | null) ?? null,
      email: (row.email as string | null) ?? null,
    };
  }

  if (!input.waId && !input.phone && !input.email) return null;

  const waId = input.waId ?? null;
  const phone = input.phone ?? null;
  const email = input.email ?? null;

  if (waId) {
    const { rows } = await client.query(
      `INSERT INTO contacts (organization_id, wa_id, name, phone, email)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (organization_id, wa_id) DO UPDATE
         SET name = COALESCE(EXCLUDED.name, contacts.name),
             phone = COALESCE(contacts.phone, EXCLUDED.phone),
             email = COALESCE(contacts.email, EXCLUDED.email),
             updated_at = now()
       RETURNING id, wa_id, phone, email`,
      [organizationId, waId, input.contactName ?? null, phone, email],
    );
    const row = rows[0] as Record<string, unknown>;
    return {
      id: row.id as string,
      waId: (row.wa_id as string | null) ?? null,
      phone: (row.phone as string | null) ?? null,
      email: (row.email as string | null) ?? null,
    };
  }

  // No globally unique identity for phone/email, so reuse the first match
  // inside the tenant or create a new contact.
  const existing = await client.query(
    `SELECT id, wa_id, phone, email
     FROM contacts
     WHERE ($1::text IS NOT NULL AND phone = $1)
        OR ($2::text IS NOT NULL AND lower(email) = lower($2))
     ORDER BY created_at
     LIMIT 1`,
    [phone, email],
  );

  if (existing.rows[0]) {
    const row = existing.rows[0];
    return {
      id: row.id as string,
      waId: (row.wa_id as string | null) ?? null,
      phone: (row.phone as string | null) ?? null,
      email: (row.email as string | null) ?? null,
    };
  }

  const created = await client.query(
    `INSERT INTO contacts (organization_id, name, phone, email)
     VALUES ($1, $2, $3, $4)
     RETURNING id, wa_id, phone, email`,
    [organizationId, input.contactName ?? null, phone, email],
  );
  const row = created.rows[0] as Record<string, unknown>;
  return {
    id: row.id as string,
    waId: (row.wa_id as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
  };
}

async function upsertLeadFromEvent(
  client: pg.PoolClient,
  input: {
    organizationId: string;
    campaignId: string;
    contactId: string;
    eventType: TrackingEventType;
    score: number;
  },
): Promise<void> {
  const status = LEAD_STATUS_BY_EVENT[input.eventType];
  if (!status) return;

  await client.query(
    `INSERT INTO campaign_leads
       (organization_id, campaign_id, contact_id, status, score, source)
     VALUES ($1, $2, $3, $4, $5, 'tracking')
     ON CONFLICT (organization_id, campaign_id, contact_id) DO UPDATE
       SET status = CASE
             WHEN campaign_leads.status IN ('converted', 'lost')
               THEN campaign_leads.status
             ELSE EXCLUDED.status
           END,
           score = GREATEST(campaign_leads.score, EXCLUDED.score),
           updated_at = now()`,
    [
      input.organizationId,
      input.campaignId,
      input.contactId,
      status,
      input.score,
    ],
  );
}

/**
 * Ingests one marketing event. Idempotent when an externalId is supplied:
 * the unique (org, event_type, external_id) constraint means retries from a
 * third-party automation never inflate campaign stats.
 *
 * Runs with no user context because it is called by API keys and AI agents.
 */
export async function ingestTrackingEvent(
  organizationId: string,
  input: TrackingEventInput,
): Promise<IngestResult> {
  return withTenantTransaction(organizationId, null, async (client) => {
    const campaign = await resolveCampaign(
      client,
      input.campaignId ?? null,
      input.externalRef ?? null,
    );
    const contact = await resolveContact(client, organizationId, input);

    const metadata = { ...(input.metadata ?? {}) } as Record<string, unknown>;
    if (input.valueCents !== undefined) metadata.valueCents = input.valueCents;
    if (input.currency) metadata.currency = input.currency;

    const { rows } = await client.query(
      `INSERT INTO tracking_events
         (organization_id, campaign_id, contact_id, event_type, external_id,
          metadata, occurred_at)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()))
       ON CONFLICT (organization_id, event_type, external_id) DO NOTHING
       RETURNING id, event_type, campaign_id, contact_id, external_id,
                 metadata, occurred_at, created_at`,
      [
        organizationId,
        campaign?.id ?? null,
        contact?.id ?? null,
        input.eventType,
        input.externalId ?? null,
        JSON.stringify(metadata),
        input.occurredAt ?? null,
      ],
    );

    const row = rows[0];
    if (!row) return { event: null, duplicate: true };

    if (campaign && contact) {
      await upsertLeadFromEvent(client, {
        organizationId,
        campaignId: campaign.id,
        contactId: contact.id,
        eventType: input.eventType,
        score:
          input.score ??
          (input.eventType === "qualified"
            ? 75
            : input.eventType === "converted"
              ? 100
              : 0),
      });
    }

    return {
      event: toDto(row as Record<string, unknown>),
      duplicate: false,
    };
  });
}
