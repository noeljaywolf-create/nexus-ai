import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";
import type { CreateOpportunityInput, UpdateOpportunityInput } from "./sales.schemas.js";

export interface OpportunityDto {
  id: string;
  contactId: string | null;
  campaignId: string | null;
  conversationId: string | null;
  ownerUserId: string | null;
  title: string;
  stage: string;
  status: string;
  valueCents: number | null;
  currency: string;
  expectedCloseDate: string | null;
  source: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: Record<string, unknown>): OpportunityDto {
  return {
    id: row.id as string,
    contactId: (row.contact_id as string | null) ?? null,
    campaignId: (row.campaign_id as string | null) ?? null,
    conversationId: (row.conversation_id as string | null) ?? null,
    ownerUserId: (row.owner_user_id as string | null) ?? null,
    title: row.title as string,
    stage: row.stage as string,
    status: row.status as string,
    valueCents: row.value_cents == null ? null : Number(row.value_cents),
    currency: row.currency as string,
    expectedCloseDate: row.expected_close_date ? String(row.expected_close_date).slice(0, 10) : null,
    source: (row.source as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
    closedAt: row.closed_at ? (row.closed_at as Date).toISOString() : null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

async function assertRefs(client: any, orgId: string, input: { contactId?: string | null | undefined; campaignId?: string | null | undefined; conversationId?: string | null | undefined; ownerUserId?: string | null | undefined }) {
  if (input.contactId) {
    const r = await client.query("SELECT id FROM contacts WHERE id = $1 AND organization_id = $2", [input.contactId, orgId]);
    if (!r.rows[0]) throw notFound("Contact not found");
  }
  if (input.campaignId) {
    const r = await client.query("SELECT id FROM campaigns WHERE id = $1 AND organization_id = $2", [input.campaignId, orgId]);
    if (!r.rows[0]) throw notFound("Campaign not found");
  }
  if (input.conversationId) {
    const r = await client.query("SELECT id, contact_id, campaign_id FROM conversations WHERE id = $1 AND organization_id = $2", [input.conversationId, orgId]);
    if (!r.rows[0]) throw notFound("Conversation not found");
    if (input.contactId && input.contactId !== r.rows[0].contact_id) throw badRequest("Opportunity contact does not match conversation");
    if (input.campaignId && r.rows[0].campaign_id && input.campaignId !== r.rows[0].campaign_id) throw badRequest("Opportunity campaign does not match conversation");
  }
  if (input.ownerUserId) {
    const r = await client.query("SELECT user_id FROM memberships WHERE user_id = $1 AND organization_id = $2", [input.ownerUserId, orgId]);
    if (!r.rows[0]) throw badRequest("Owner must be a member of this organization");
  }
}

function normalizeStatus(stage: string, status: string) {
  if (stage === "won") return { stage, status: "won" };
  if (stage === "lost") return { stage, status: "lost" };
  if (stage === "closed") return { stage, status: status === "open" ? "closed" : status };
  if (status !== "open") return { stage, status: "open" };
  return { stage, status };
}

export async function createOpportunity(orgId: string, userId: string | null, input: CreateOpportunityInput): Promise<OpportunityDto> {
  return withTenantTransaction(orgId, userId, async (client) => {
    await assertRefs(client, orgId, input);
    const norm = normalizeStatus(input.stage ?? "new", input.status ?? "open");
    const closedAt = norm.status === "open" ? null : new Date();
    const { rows } = await client.query(
      `INSERT INTO opportunities (organization_id, contact_id, campaign_id, conversation_id, owner_user_id, title, stage, status, value_cents, currency, expected_close_date, source, notes, metadata, closed_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15)
       RETURNING *`,
      [orgId, input.contactId ?? null, input.campaignId ?? null, input.conversationId ?? null, input.ownerUserId ?? null, input.title.trim(), norm.stage, norm.status, input.valueCents ?? null, input.currency ?? "USD", input.expectedCloseDate ?? null, input.source ?? null, input.notes ?? null, JSON.stringify(input.metadata ?? {}), closedAt]
    );
    await recordAudit({ organizationId: orgId, actorUserId: userId, action: "sales.opportunity_created", resourceType: "opportunity", resourceId: rows[0].id, metadata: { stage: norm.stage, status: norm.status } }, client);
    return toDto(rows[0]);
  });
}

export async function listOpportunities(orgId: string, userId: string | null, q: { stage?: string | undefined; status?: string | undefined; contactId?: string | undefined; ownerUserId?: string | undefined; q?: string | undefined; limit: number; offset: number }) {
  return withTenantTransaction(orgId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, orgId, userId);
    const params: unknown[] = [];
    const where: string[] = [];
    if (agentId) {
      params.push(agentId);
      // Defense-in-depth: agents only see opportunities they own or tied to assigned conversations.
      where.push(`(owner_user_id = $${params.length} OR conversation_id IN (SELECT id FROM conversations WHERE organization_id = current_setting('app.current_org_id', true)::uuid AND assigned_user_id = $${params.length}))`);
    }
    if (q.stage) { params.push(q.stage); where.push(`stage = $${params.length}`); }
    if (q.status) { params.push(q.status); where.push(`status = $${params.length}`); }
    if (q.contactId) { params.push(q.contactId); where.push(`contact_id = $${params.length}`); }
    if (q.ownerUserId) { params.push(q.ownerUserId); where.push(`owner_user_id = $${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(title ILIKE $${params.length} OR COALESCE(notes,'') ILIKE $${params.length})`); }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM opportunities ${whereSql}`, params);
    params.push(q.limit, q.offset);
    const { rows } = await client.query(`SELECT * FROM opportunities ${whereSql} ORDER BY updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { opportunities: rows.map(toDto), total: count.rows[0].total as number };
  });
}

export async function getOpportunity(orgId: string, userId: string | null, id: string): Promise<OpportunityDto> {
  return withTenantTransaction(orgId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, orgId, userId);
    const params: unknown[] = [id];
    let scope = "";
    if (agentId) {
      params.push(agentId);
      scope = ` AND (owner_user_id = $2 OR conversation_id IN (SELECT id FROM conversations WHERE organization_id = current_setting('app.current_org_id', true)::uuid AND assigned_user_id = $2))`;
    }
    const { rows } = await client.query(`SELECT * FROM opportunities WHERE id = $1${scope}`, params);
    if (!rows[0]) throw notFound("Opportunity not found");
    return toDto(rows[0]);
  });
}

export async function updateOpportunity(orgId: string, userId: string | null, id: string, input: UpdateOpportunityInput): Promise<OpportunityDto> {
  return withTenantTransaction(orgId, userId, async (client) => {
    const existing = await client.query("SELECT * FROM opportunities WHERE id = $1 FOR UPDATE", [id]);
    if (!existing.rows[0]) throw notFound("Opportunity not found");
    const current = existing.rows[0];
    const merged = {
      contactId: input.contactId === undefined ? current.contact_id : input.contactId,
      campaignId: input.campaignId === undefined ? current.campaign_id : input.campaignId,
      conversationId: input.conversationId === undefined ? current.conversation_id : input.conversationId,
      ownerUserId: input.ownerUserId === undefined ? current.owner_user_id : input.ownerUserId,
    };
    await assertRefs(client, orgId, merged);
    const stage = input.stage ?? current.stage;
    const status = input.status ?? current.status;
    const norm = normalizeStatus(stage, status);
    const closedAt = norm.status === "open" ? null : (current.closed_at ?? new Date());
    const { rows } = await client.query(
      `UPDATE opportunities SET contact_id=$2,campaign_id=$3,conversation_id=$4,owner_user_id=$5,title=$6,stage=$7,status=$8,value_cents=$9,currency=$10,expected_close_date=$11,source=$12,notes=$13,metadata=$14::jsonb,closed_at=$15,updated_at=now()
       WHERE id=$1 RETURNING *`,
      [id, merged.contactId, merged.campaignId, merged.conversationId, merged.ownerUserId, input.title?.trim() ?? current.title, norm.stage, norm.status, input.valueCents === undefined ? current.value_cents : input.valueCents, input.currency ?? current.currency, input.expectedCloseDate === undefined ? current.expected_close_date : input.expectedCloseDate, input.source === undefined ? current.source : input.source, input.notes === undefined ? current.notes : input.notes, JSON.stringify(input.metadata === undefined ? current.metadata : input.metadata), closedAt]
    );
    await recordAudit({ organizationId: orgId, actorUserId: userId, action: "sales.opportunity_updated", resourceType: "opportunity", resourceId: id, metadata: { stage: norm.stage, status: norm.status } }, client);
    return toDto(rows[0]);
  });
}
