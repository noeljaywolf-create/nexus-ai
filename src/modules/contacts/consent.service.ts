import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { cancelUnsent } from "../whatsapp/conversation-controls.js";
import { z } from "zod";

export const consentSchema = z.object({
  status: z.enum(["opted_in", "opted_out"]),
  reason: z.string().trim().min(3).max(500),
  evidence: z.string().trim().min(3).max(1000).optional(),
}).refine((input) => input.status !== "opted_in" || Boolean(input.evidence), {
  path: ["evidence"], message: "Restoring consent requires recorded evidence",
});

export async function recordConsent(client: pg.PoolClient, input: {
  organizationId: string; contactId: string; userId: string | null;
  status: "opted_in" | "opted_out"; source: "manual" | "whatsapp_stop";
  reason: string; evidence?: string | undefined; eventKey?: string | undefined;
}): Promise<void> {
  const contact = await client.query("SELECT id FROM contacts WHERE id = $1 AND organization_id = $2 FOR NO KEY UPDATE", [input.contactId, input.organizationId]);
  if (!contact.rows[0]) throw notFound("Contact not found");
  const event = await client.query(
    `INSERT INTO contact_consent_events (organization_id, contact_id, actor_user_id, status, source, reason, evidence, event_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (organization_id, event_key) DO NOTHING RETURNING id`,
    [input.organizationId, input.contactId, input.userId, input.status, input.source, input.reason, input.evidence ?? null, input.eventKey ?? null],
  );
  if (!event.rows[0]) return;
  await client.query("UPDATE contacts SET consent_status = $2, opt_out = ($2 = 'opted_out'), updated_at = now() WHERE id = $1 AND organization_id = $3", [input.contactId, input.status, input.organizationId]);
  if (input.status === "opted_out") await cancelUnsent(client, { contactId: input.contactId }, false, "CONTACT_OPTED_OUT");
  await recordAudit({ organizationId: input.organizationId, actorUserId: input.userId, action: "contact.consent_changed",
    resourceType: "contact", resourceId: input.contactId,
    metadata: { status: input.status, source: input.source, consentEventId: event.rows[0].id } }, client);
}

async function readConsent(client: pg.PoolClient, organizationId: string, contactId: string) {
  const contact = await client.query("SELECT consent_status, opt_out FROM contacts WHERE id = $1 AND organization_id = $2", [contactId, organizationId]);
  if (!contact.rows[0]) throw notFound("Contact not found");
  const events = await client.query(
    `SELECT id, status, source, reason, evidence, actor_user_id AS "actorUserId", created_at AS "createdAt"
     FROM contact_consent_events WHERE contact_id = $1 AND organization_id = $2 ORDER BY created_at DESC, id DESC LIMIT 100`, [contactId, organizationId],
  );
  return { contactId, status: contact.rows[0].consent_status as string, optOut: contact.rows[0].opt_out as boolean, events: events.rows };
}

export async function getConsent(organizationId: string, userId: string, contactId: string) {
  return withTenantTransaction(organizationId, userId, (client) => readConsent(client, organizationId, contactId));
}

export async function updateConsent(organizationId: string, userId: string, contactId: string, input: z.infer<typeof consentSchema>) {
  const validated = consentSchema.parse(input);
  return withTenantTransaction(organizationId, userId, async (client) => {
    await recordConsent(client, { organizationId, userId, contactId, ...validated, source: "manual" });
    return readConsent(client, organizationId, contactId);
  });
}
