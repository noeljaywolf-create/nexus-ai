import { createHash, randomInt } from "node:crypto";
import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, conflict, forbidden, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";
import type { CreateQuoteInput, UpdateQuoteInput } from "./sales.schemas.js";

export interface QuoteItemDto {
  id: string;
  inventoryItemId: string | null;
  description: string;
  sku: string | null;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  metadata: Record<string, unknown>;
}
export interface QuoteDto {
  id: string;
  opportunityId: string | null;
  contactId: string | null;
  conversationId: string | null;
  createdByUserId: string | null;
  approvalRequestId: string | null;
  quoteNumber: string;
  status: string;
  currency: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  validUntil: string | null;
  notes: string | null;
  terms: string | null;
  sentAt: string | null;
  acceptedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  items: QuoteItemDto[];
}

function toItem(row: Record<string, unknown>): QuoteItemDto {
  return {
    id: row.id as string,
    inventoryItemId: (row.inventory_item_id as string | null) ?? null,
    description: row.description as string,
    sku: (row.sku as string | null) ?? null,
    quantity: Number(row.quantity),
    unitPriceCents: Number(row.unit_price_cents),
    lineTotalCents: Number(row.line_total_cents),
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
  };
}
function toDto(row: Record<string, unknown>, items: QuoteItemDto[]): QuoteDto {
  return {
    id: row.id as string,
    opportunityId: (row.opportunity_id as string | null) ?? null,
    contactId: (row.contact_id as string | null) ?? null,
    conversationId: (row.conversation_id as string | null) ?? null,
    createdByUserId: (row.created_by_user_id as string | null) ?? null,
    approvalRequestId: (row.approval_request_id as string | null) ?? null,
    quoteNumber: row.quote_number as string,
    status: row.status as string,
    currency: row.currency as string,
    subtotalCents: Number(row.subtotal_cents),
    taxCents: Number(row.tax_cents),
    totalCents: Number(row.total_cents),
    validUntil: row.valid_until ? String(row.valid_until).slice(0, 10) : null,
    notes: (row.notes as string | null) ?? null,
    terms: (row.terms as string | null) ?? null,
    sentAt: row.sent_at ? (row.sent_at as Date).toISOString() : null,
    acceptedAt: row.accepted_at ? (row.accepted_at as Date).toISOString() : null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
    items,
  };
}

async function loadItems(client: pg.PoolClient, quoteId: string): Promise<QuoteItemDto[]> {
  const { rows } = await client.query("SELECT * FROM quote_items WHERE quote_id = $1 ORDER BY created_at, id", [quoteId]);
  return rows.map(toItem);
}

function quoteNumber() {
  const d = new Date();
  const ymd = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `Q-${ymd}-${String(randomInt(0, 10000)).padStart(4, "0")}`;
}

async function resolveRefs(client: pg.PoolClient, orgId: string, input: { opportunityId?: string | null | undefined; contactId?: string | null | undefined; conversationId?: string | null | undefined }) {
  let opportunityId = input.opportunityId ?? null;
  let contactId = input.contactId ?? null;
  let conversationId = input.conversationId ?? null;
  if (opportunityId) {
    const { rows } = await client.query("SELECT id, contact_id, campaign_id, conversation_id FROM opportunities WHERE id=$1 AND organization_id=$2", [opportunityId, orgId]);
    if (!rows[0]) throw notFound("Opportunity not found");
    if (contactId && rows[0].contact_id && contactId !== rows[0].contact_id) throw badRequest("Quote contact does not match opportunity");
    if (conversationId && rows[0].conversation_id && conversationId !== rows[0].conversation_id) throw badRequest("Quote conversation does not match opportunity");
    contactId = contactId ?? (rows[0].contact_id as string | null);
    conversationId = conversationId ?? (rows[0].conversation_id as string | null);
  }
  if (conversationId) {
    const { rows } = await client.query("SELECT id, contact_id FROM conversations WHERE id=$1 AND organization_id=$2", [conversationId, orgId]);
    if (!rows[0]) throw notFound("Conversation not found");
    if (contactId && contactId !== rows[0].contact_id) throw badRequest("Quote contact does not match conversation");
    contactId = rows[0].contact_id as string;
  }
  if (contactId) {
    const { rows } = await client.query("SELECT id FROM contacts WHERE id=$1 AND organization_id=$2", [contactId, orgId]);
    if (!rows[0]) throw notFound("Contact not found");
  }
  return { opportunityId, contactId, conversationId };
}

async function normalizeItems(client: pg.PoolClient, items: CreateQuoteInput["items"]) {
  const normalized = [];
  for (const item of items) {
    let description = item.description.trim();
    let sku = item.sku ?? null;
    let unitPriceCents = item.unitPriceCents;
    if (item.inventoryItemId) {
      const inv = await client.query("SELECT id, name, sku, price_cents, status FROM inventory_items WHERE id=$1", [item.inventoryItemId]);
      const row = inv.rows[0];
      if (!row) throw notFound("Inventory item not found");
      if (row.status === "archived") throw badRequest("Archived inventory item cannot be quoted");
      description = description || row.name;
      sku = sku ?? row.sku ?? null;
      if (item.unitPriceCents == null && row.price_cents != null) unitPriceCents = Number(row.price_cents);
    }
    const lineTotalCents = item.quantity * unitPriceCents;
    normalized.push({ ...item, description, sku, unitPriceCents, lineTotalCents });
  }
  return normalized;
}

function totals(items: Array<{ lineTotalCents: number }>, taxCents: number) {
  const subtotalCents = items.reduce((s, i) => s + i.lineTotalCents, 0);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

export async function createQuote(orgId: string, userId: string | null, input: CreateQuoteInput): Promise<QuoteDto> {
  return withTenantTransaction(orgId, userId, async (client) => {
    const refs = await resolveRefs(client, orgId, input);
    const items = await normalizeItems(client, input.items);
    const t = totals(items, input.taxCents ?? 0);
    for (let attempt = 0; attempt < 5; attempt++) {
      const qn = quoteNumber();
      try {
        const { rows } = await client.query(
          `INSERT INTO quotes (organization_id, opportunity_id, contact_id, conversation_id, created_by_user_id, quote_number, status, currency, subtotal_cents, tax_cents, total_cents, valid_until, notes, terms, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$14::jsonb) RETURNING *`,
          [orgId, refs.opportunityId, refs.contactId, refs.conversationId, userId, qn, input.currency ?? "USD", t.subtotalCents, t.taxCents, t.totalCents, input.validUntil ?? null, input.notes ?? null, input.terms ?? null, JSON.stringify(input.metadata ?? {})]
        );
        const quote = rows[0];
        for (const item of items) {
          await client.query(
            `INSERT INTO quote_items (organization_id, quote_id, inventory_item_id, description, sku, quantity, unit_price_cents, line_total_cents, metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
            [orgId, quote.id, item.inventoryItemId ?? null, item.description, item.sku ?? null, item.quantity, item.unitPriceCents, item.lineTotalCents, JSON.stringify(item.metadata ?? {})]
          );
        }
        await recordAudit({ organizationId: orgId, actorUserId: userId, action: "sales.quote_created", resourceType: "quote", resourceId: quote.id, metadata: { quoteNumber: qn, totalCents: t.totalCents } }, client);
        return toDto(quote, await loadItems(client, quote.id));
      } catch (e: any) {
        if (e?.code === "23505") continue;
        throw e;
      }
    }
    throw conflict("Could not generate a unique quote number; please retry");
  });
}

export async function listQuotes(orgId: string, userId: string | null, q: { status?: string | undefined; opportunityId?: string | undefined; contactId?: string | undefined; q?: string | undefined; limit: number; offset: number }) {
  return withTenantTransaction(orgId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, orgId, userId);
    const params: unknown[] = [];
    const where: string[] = [];
    if (agentId) {
      params.push(agentId);
      // Defense-in-depth: agents only see quotes they created, or tied to assigned conversations / owned opportunities.
      where.push(`(created_by_user_id = $${params.length}
        OR conversation_id IN (SELECT id FROM conversations WHERE organization_id = current_setting('app.current_org_id', true)::uuid AND assigned_user_id = $${params.length})
        OR opportunity_id IN (SELECT id FROM opportunities WHERE organization_id = current_setting('app.current_org_id', true)::uuid AND owner_user_id = $${params.length}))`);
    }
    if (q.status) { params.push(q.status); where.push(`status=$${params.length}`); }
    if (q.opportunityId) { params.push(q.opportunityId); where.push(`opportunity_id=$${params.length}`); }
    if (q.contactId) { params.push(q.contactId); where.push(`contact_id=$${params.length}`); }
    if (q.q) { params.push(`%${q.q}%`); where.push(`(quote_number ILIKE $${params.length} OR COALESCE(notes,'') ILIKE $${params.length})`); }
    const sqlWhere = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM quotes ${sqlWhere}`, params);
    params.push(q.limit, q.offset);
    const { rows } = await client.query(`SELECT * FROM quotes ${sqlWhere} ORDER BY updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const out: QuoteDto[] = [];
    for (const row of rows) out.push(toDto(row, await loadItems(client, row.id)));
    return { quotes: out, total: count.rows[0].total as number };
  });
}

export async function getQuote(orgId: string, userId: string | null, id: string): Promise<QuoteDto> {
  return withTenantTransaction(orgId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, orgId, userId);
    const params: unknown[] = [id];
    let scope = "";
    if (agentId) {
      params.push(agentId);
      scope = ` AND (created_by_user_id = $2
        OR conversation_id IN (SELECT id FROM conversations WHERE organization_id = current_setting('app.current_org_id', true)::uuid AND assigned_user_id = $2)
        OR opportunity_id IN (SELECT id FROM opportunities WHERE organization_id = current_setting('app.current_org_id', true)::uuid AND owner_user_id = $2))`;
    }
    const { rows } = await client.query(`SELECT * FROM quotes WHERE id=$1${scope}`, params);
    if (!rows[0]) throw notFound("Quote not found");
    return toDto(rows[0], await loadItems(client, id));
  });
}

export async function updateQuote(orgId: string, userId: string | null, id: string, input: UpdateQuoteInput): Promise<QuoteDto> {
  return withTenantTransaction(orgId, userId, async (client) => {
    const existing = await client.query("SELECT * FROM quotes WHERE id=$1 FOR UPDATE", [id]);
    if (!existing.rows[0]) throw notFound("Quote not found");
    const cur = existing.rows[0];
    if (["send_recorded", "accepted"].includes(cur.status) && (input.items || input.taxCents !== undefined || input.currency || input.status === "draft")) {
      throw badRequest("Send-recorded/accepted quotes cannot be edited into a draft; create a new quote instead");
    }
    if (cur.status === "pending_approval" || cur.status === "approved") {
      throw badRequest(`Quote is ${cur.status.replace(/_/g, " ")}; resolve the approval flow before editing`);
    }
    const refs = await resolveRefs(client, orgId, {
      opportunityId: input.opportunityId === undefined ? cur.opportunity_id : input.opportunityId,
      contactId: input.contactId === undefined ? cur.contact_id : input.contactId,
      conversationId: input.conversationId === undefined ? cur.conversation_id : input.conversationId,
    });
    let items = await loadItems(client, id);
    if (input.items) {
      await client.query("DELETE FROM quote_items WHERE quote_id=$1", [id]);
      const normalized = await normalizeItems(client, input.items as any);
      for (const item of normalized) {
        await client.query(
          `INSERT INTO quote_items (organization_id, quote_id, inventory_item_id, description, sku, quantity, unit_price_cents, line_total_cents, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
          [orgId, id, item.inventoryItemId ?? null, item.description, item.sku ?? null, item.quantity, item.unitPriceCents, item.lineTotalCents, JSON.stringify(item.metadata ?? {})]
        );
      }
      items = await loadItems(client, id);
    }
    const taxCents = input.taxCents ?? Number(cur.tax_cents);
    const t = totals(items.map(i => ({ lineTotalCents: i.lineTotalCents })), taxCents);
    const nextStatus = input.status ?? cur.status;
    const { rows } = await client.query(
      `UPDATE quotes SET opportunity_id=$2, contact_id=$3, conversation_id=$4, currency=$5, subtotal_cents=$6, tax_cents=$7, total_cents=$8, valid_until=$9, notes=$10, terms=$11, metadata=$12::jsonb, status=$13, updated_at=now()
       WHERE id=$1 RETURNING *`,
      [id, refs.opportunityId, refs.contactId, refs.conversationId, input.currency ?? cur.currency, t.subtotalCents, t.taxCents, t.totalCents, input.validUntil === undefined ? cur.valid_until : input.validUntil, input.notes === undefined ? cur.notes : input.notes, input.terms === undefined ? cur.terms : input.terms, JSON.stringify(input.metadata === undefined ? cur.metadata : input.metadata), nextStatus]
    );
    await recordAudit({ organizationId: orgId, actorUserId: userId, action: "sales.quote_updated", resourceType: "quote", resourceId: id, metadata: { status: nextStatus } }, client);
    return toDto(rows[0], await loadItems(client, id));
  });
}

async function findActiveQuoteSendApproval(client: pg.PoolClient, orgId: string, quoteId: string) {
  const { rows } = await client.query(
    `SELECT * FROM approval_requests
     WHERE organization_id = $1 AND resource_type = 'quote' AND resource_id = $2 AND action_type = 'quote.send'
       AND status IN ('pending', 'approved', 'executing')
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [orgId, quoteId],
  );
  return rows[0] ?? null;
}

export async function requestQuoteSend(orgId: string, userId: string, id: string, reason?: string): Promise<{ quote: QuoteDto; approval: any; created: boolean }> {
  return withTenantTransaction(orgId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM quotes WHERE id=$1 FOR UPDATE", [id]);
    if (!rows[0]) throw notFound("Quote not found");
    const cur = rows[0];
    if (cur.status === "send_recorded") throw badRequest("Quote send is already recorded");
    if (cur.status === "accepted" || cur.status === "cancelled" || cur.status === "rejected" || cur.status === "expired") {
      throw badRequest(`Quote is ${cur.status} and cannot be sent`);
    }

    const items = await loadItems(client, id);

    // Idempotency / duplicate-approval guard: reuse an active approval instead of creating duplicates.
    const active = await findActiveQuoteSendApproval(client, orgId, id);
    if (active) {
      const approval = {
        id: active.id,
        actionType: active.action_type,
        riskLevel: active.risk_level,
        status: active.status,
        title: active.title,
        reason: active.reason ?? null,
        resourceType: active.resource_type ?? null,
        resourceId: active.resource_id ?? null,
        payload: (active.payload as Record<string, unknown>) ?? {},
        result: (active.result as Record<string, unknown> | null) ?? null,
        requestedByUserId: active.requested_by_user_id ?? null,
        requestedBySource: active.requested_by_source,
        decidedByUserId: active.decided_by_user_id ?? null,
        decisionReason: active.decision_reason ?? null,
        decidedAt: active.decided_at ? (active.decided_at as Date).toISOString() : null,
        executedAt: active.executed_at ? (active.executed_at as Date).toISOString() : null,
        expiresAt: active.expires_at ? (active.expires_at as Date).toISOString() : null,
        createdAt: (active.created_at as Date).toISOString(),
        updatedAt: (active.updated_at as Date).toISOString(),
      };

      // Keep quote status aligned with the active approval.
      if (active.status === "pending" && cur.status !== "pending_approval") {
        await client.query("UPDATE quotes SET status='pending_approval', approval_request_id=$2, updated_at=now() WHERE id=$1", [id, active.id]);
      } else if (active.status === "approved" && cur.status !== "approved") {
        await client.query("UPDATE quotes SET status='approved', approval_request_id=$2, updated_at=now() WHERE id=$1", [id, active.id]);
      } else if (active.status === "executing" && cur.approval_request_id !== active.id) {
        await client.query("UPDATE quotes SET approval_request_id=$2, updated_at=now() WHERE id=$1", [id, active.id]);
      }

      const updated = await client.query("SELECT * FROM quotes WHERE id=$1", [id]);
      return { quote: toDto(updated.rows[0], items), approval, created: false };
    }

    // Stranded state repair: pending_approval with no active approval -> return to draft before creating a new request.
    if (cur.status === "pending_approval") {
      await client.query("UPDATE quotes SET status='draft', approval_request_id=NULL, updated_at=now() WHERE id=$1", [id]);
      cur.status = "draft";
      cur.approval_request_id = null;
    }

    const evaluation = await evaluateAction(orgId, userId, {
      actionType: "quote.send",
      riskLevel: "high",
      title: `Send quote ${cur.quote_number}`,
      reason: reason ?? "Sending a quotation to a customer requires approval.",
      resourceType: "quote",
      resourceId: id,
      payload: { quoteId: id, quoteNumber: cur.quote_number, totalCents: Number(cur.total_cents), currency: cur.currency },
      requestedBySource: "user",
    }, client);
    if (evaluation.decision === "blocked") throw forbidden(evaluation.reason);

    let approval: any;
    try {
      await client.query("SAVEPOINT quote_send_approval");
      approval = await createApprovalRequest(orgId, userId, {
        actionType: "quote.send",
        riskLevel: evaluation.riskLevel,
        title: `Send quote ${cur.quote_number}`,
        reason: reason ?? evaluation.reason,
        resourceType: "quote",
        resourceId: id,
        payload: { quoteId: id, quoteNumber: cur.quote_number, totalCents: Number(cur.total_cents), currency: cur.currency, itemCount: items.length },
        requestedBySource: "user",
      }, client);
      await client.query("RELEASE SAVEPOINT quote_send_approval");
    } catch (e: any) {
      await client.query("ROLLBACK TO SAVEPOINT quote_send_approval").catch(() => undefined);
      if (e?.code === "23505") {
        const existing = await findActiveQuoteSendApproval(client, orgId, id);
        if (existing) {
          const mapped = {
            id: existing.id, actionType: existing.action_type, riskLevel: existing.risk_level, status: existing.status,
            title: existing.title, reason: existing.reason ?? null, resourceType: existing.resource_type ?? null, resourceId: existing.resource_id ?? null,
            payload: (existing.payload as Record<string, unknown>) ?? {}, result: (existing.result as Record<string, unknown> | null) ?? null,
            requestedByUserId: existing.requested_by_user_id ?? null, requestedBySource: existing.requested_by_source,
            decidedByUserId: existing.decided_by_user_id ?? null, decisionReason: existing.decision_reason ?? null,
            decidedAt: existing.decided_at ? (existing.decided_at as Date).toISOString() : null,
            executedAt: existing.executed_at ? (existing.executed_at as Date).toISOString() : null,
            expiresAt: existing.expires_at ? (existing.expires_at as Date).toISOString() : null,
            createdAt: (existing.created_at as Date).toISOString(), updatedAt: (existing.updated_at as Date).toISOString(),
          };
          await client.query("UPDATE quotes SET status='pending_approval', approval_request_id=$2, updated_at=now() WHERE id=$1", [id, existing.id]);
          const updated = await client.query("SELECT * FROM quotes WHERE id=$1", [id]);
          return { quote: toDto(updated.rows[0], await loadItems(client, id)), approval: mapped, created: false };
        }
      }
      throw e;
    }

    await client.query("UPDATE quotes SET status='pending_approval', approval_request_id=$2, updated_at=now() WHERE id=$1", [id, approval.id]);
    await recordAudit({ organizationId: orgId, actorUserId: userId, action: "sales.quote_send_requested", resourceType: "quote", resourceId: id, metadata: { approvalRequestId: approval.id } }, client);
    const updated = await client.query("SELECT * FROM quotes WHERE id=$1", [id]);
    return { quote: toDto(updated.rows[0], items), approval, created: true };
  });
}

export async function executeApprovedQuoteSend(orgId: string, userId: string, quoteId: string, _payload: Record<string, unknown>, approvalId: string) {
  return withTenantTransaction(orgId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM quotes WHERE id=$1 FOR UPDATE", [quoteId]);
    if (!rows[0]) throw notFound("Quote not found");
    const cur = rows[0];

    // Idempotent: already recorded as sent (manual/external delivery not automatic).
    if (cur.status === "send_recorded") {
      return { status: "already_send_recorded", quoteId, quoteNumber: cur.quote_number, delivery: "recorded_no_automatic_external_send" };
    }
    if (cur.status === "cancelled" || cur.status === "rejected" || cur.status === "expired") {
      throw badRequest(`Quote is ${cur.status} and cannot be sent`);
    }
    if (cur.approval_request_id && cur.approval_request_id !== approvalId) {
      throw badRequest("Quote is linked to a different approval request");
    }
    if (cur.status !== "approved" && cur.status !== "pending_approval") {
      throw badRequest(`Quote status ${cur.status} is not eligible for approved send execution`);
    }

    // Honest state: we record that an approved send was manually recorded.
    // We DO NOT claim automatic external delivery.
    await client.query(
      "UPDATE quotes SET status='send_recorded', sent_at=COALESCE(sent_at, now()), approval_request_id=$2, updated_at=now() WHERE id=$1",
      [quoteId, approvalId]
    );
    await recordAudit({
      organizationId: orgId,
      actorUserId: userId,
      action: "sales.quote_send_recorded",
      resourceType: "quote",
      resourceId: quoteId,
      metadata: { approvalId, quoteNumber: cur.quote_number, delivery: "recorded_no_automatic_external_send", honestState: "send_recorded" },
    }, client);
    return { status: "send_recorded", quoteId, quoteNumber: cur.quote_number, delivery: "recorded_no_automatic_external_send" };
  });
}
