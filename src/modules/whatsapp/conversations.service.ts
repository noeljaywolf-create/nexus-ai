import type pg from "pg";
import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { withTenantTransaction } from "../../db.js";
import { badRequest, conflict, forbidden, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { getActiveAccount, getAccountById } from "./whatsapp.accounts.js";
import { enqueueOutbound } from "./outbound.service.js";
import { cancelUnsent, lockConversation } from "./conversation-controls.js";
import type { ConversationMessagesQuery, ListConversationsQuery, MediaInput, TemplateInput } from "./whatsapp.schemas.js";
import { aiBudgetExceeded, getAiConfigRow, recordAiUsage, safeAgentConfigFromRow } from "../ai/ai.service.js";
import { generateAssist, type AgentAssist } from "../ai/assist.js";
import { getInventoryPromptContext } from "../inventory/inventory.service.js";
import { getActiveLearnedKnowledgeContext } from "../learning/learning.service.js";
import { whatsappDeliveryFailure, whatsappSendFailure } from './whatsapp.delivery-errors.js';
import { agentIdForConversationAccess, assertConversationAccess } from "./conversation-authorization.js";
import { dueFollowUps, handoffs, lastCustomerExchange, needsReply } from "./inbox-queries.js";

export interface ConversationDto {
  id: string;
  contactId: string;
  contactName: string | null;
  contactPhone: string | null;
  contactWaId: string | null;
  campaignId: string | null;
  whatsappAccountId: string | null;
  lastInboundAt: string | null;
  campaignName: string | null;
  channel: string;
  status: string;
  automationPaused: boolean;
  automationRevision: number;
  assignedUserId: string | null;
  assignedUserName: string | null;
  tags: string[];
  notes: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastMessageDirection: string | null;
  createdAt: string;
  updatedAt: string;
  unread: boolean;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  direction: string;
  sender: string;
  type: string;
  body: string | null;
  status: string;
  aiGenerated: boolean;
  deliveryFailure?: {code: number; message: string} | null;
  providerMessageId: string | null;
  metadata: Record<string, unknown>;
  media: Record<string, unknown>[];
  createdAt: string;
}

export interface ConversationDetail extends ConversationDto {
  messages: MessageDto[];
  nextCursor: string | null;
  customer: { email: string | null; consentStatus: string; lastFollowUpAt: string | null; nextFollowUpAt: string | null };
  sending: { replyBlocked: string | null; templateBlocked: string | null };
}

const CONVERSATION_SELECT = `
  SELECT c.id, c.contact_id, c.campaign_id, c.whatsapp_account_id, c.last_inbound_at, c.channel, c.status,
         c.automation_paused, c.automation_revision,
         c.assigned_user_id, COALESCE(lm.created_at, c.last_message_at) AS last_message_at, c.created_at, c.updated_at,
         c.tags, c.notes, c.last_followup_at, c.next_followup_at,
         ct.name AS contact_name, ct.phone AS contact_phone, ct.wa_id, ct.email AS contact_email, ct.consent_status, ct.opt_out,
         c.last_inbound_at IS NOT NULL AND date_trunc('milliseconds', c.last_inbound_at) > COALESCE(cr.read_through, '-infinity') AS unread,
         cp.name AS campaign_name,
         u.full_name AS assigned_user_name,
         lm.body AS last_message_body,
         lm.direction AS last_message_direction
  FROM conversations c
  JOIN contacts ct ON ct.id = c.contact_id
  LEFT JOIN campaigns cp ON cp.id = c.campaign_id
  LEFT JOIN users u ON u.id = c.assigned_user_id
  LEFT JOIN conversation_reads cr ON cr.conversation_id = c.id
    AND cr.organization_id = c.organization_id
    AND cr.user_id = NULLIF(current_setting('app.current_user_id', true), '')::uuid
  LEFT JOIN LATERAL (
    SELECT m.body, m.direction, m.created_at
    FROM messages m
    WHERE m.conversation_id = c.id AND m.type <> 'note' AND m.status <> 'draft'
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 1
  ) lm ON true
`;

function toConversationDto(row: Record<string, unknown>): ConversationDto {
  return {
    id: row.id as string,
    contactId: row.contact_id as string,
    contactName: (row.contact_name as string | null) ?? null,
    contactPhone: (row.contact_phone as string | null) ?? null,
    contactWaId: (row.wa_id as string | null) ?? null,
    campaignId: (row.campaign_id as string | null) ?? null,
    whatsappAccountId: (row.whatsapp_account_id as string | null) ?? null,
    lastInboundAt: row.last_inbound_at ? (row.last_inbound_at as Date).toISOString() : null,
    campaignName: (row.campaign_name as string | null) ?? null,
    channel: row.channel as string,
    status: row.status as string,
    automationPaused: Boolean(row.automation_paused),
    automationRevision: Number(row.automation_revision ?? 0),
    assignedUserId: (row.assigned_user_id as string | null) ?? null,
    assignedUserName: (row.assigned_user_name as string | null) ?? null,
    tags: (row.tags as string[] | null) ?? [],
    notes: (row.notes as string | null) ?? null,
    lastMessageAt: row.last_message_at
      ? (row.last_message_at as Date).toISOString()
      : null,
    lastMessagePreview: (row.last_message_body as string | null) ?? null,
    lastMessageDirection:
      (row.last_message_direction as string | null) ?? null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
    unread: Boolean(row.unread),
  };
}

export function displayMessageStatus(row: Pick<MessageDto, "direction" | "status"> & {
  metadata?: Record<string, unknown> | null; provider_message_id?: string | null;
}): string {
  return row.direction === "outbound" && row.status === "sent" &&
    (row.metadata?.mode === "log" || row.provider_message_id?.startsWith("log_")) ? "recorded" : row.status;
}

function toMessageDto(row: Record<string, unknown>): MessageDto {
  const metadata = (row.metadata as Record<string, unknown> | null) ?? {};
  return {
    id: row.id as string,
    conversationId: row.conversation_id as string,
    direction: row.direction as string,
    sender: row.sender as string,
    type: row.type as string,
    body: (row.body as string | null) ?? null,
    status: displayMessageStatus({ direction: row.direction as string, status: row.status as string,
      metadata, provider_message_id: row.provider_message_id as string | null }),
    aiGenerated: Boolean(row.ai_generated),
    providerMessageId: (row.provider_message_id as string | null) ?? null,
    metadata,
    deliveryFailure: row.status === 'failed' ? whatsappDeliveryFailure(row.delivery_errors) ?? whatsappSendFailure(row.outbound_error) : null,
    media: (row.media as Record<string, unknown>[] | undefined) ?? [],
    createdAt: (row.created_at as Date).toISOString(),
  };
}

function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`, "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const [createdAt, id] = raw.split("|");
  if (!createdAt || !id || !/^[0-9a-f-]{36}$/i.test(id)) throw badRequest("Invalid message cursor");
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) throw badRequest("Invalid message cursor");
  return { createdAt: date, id };
}

export async function listConversations(
  organizationId: string,
  userId: string | null,
  query: ListConversationsQuery,
): Promise<{ conversations: ConversationDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    const conditions: string[] = [];
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    if (agentId) {
      params.push(agentId);
      conditions.push(`c.assigned_user_id = $${params.length}`);
    }
    if (query.status) {
      params.push(query.status);
      conditions.push(`c.status = $${params.length}`);
    }
    if (query.channel) {
      params.push(query.channel);
      conditions.push(`c.channel = $${params.length}`);
    }
    if (query.assignment === "mine") {
      params.push(userId);
      conditions.push(`c.assigned_user_id = $${params.length}`);
    } else if (query.assignment) {
      conditions.push(query.assignment === "unassigned" ? "c.assigned_user_id IS NULL" : "c.assigned_user_id IS NOT NULL");
    }
    if (query.search) {
      params.push(`%${query.search.replace(/[\\%_]/g, "\\$&")}%`);
      const index = params.length;
      conditions.push(`(ct.name ILIKE $${index} OR ct.phone ILIKE $${index}
        OR ct.wa_id ILIKE $${index} OR exchange.body ILIKE $${index})`);
    }
    if (query.queue) conditions.push({
      "needs-reply": needsReply, handoffs, "follow-ups": dueFollowUps,
    }[query.queue]);
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const exchange = query.search || query.queue === "needs-reply" ? lastCustomerExchange : "";

    const count = await client.query(
      `SELECT count(*)::int AS total FROM conversations c JOIN contacts ct ON ct.id = c.contact_id ${exchange} ${where}`,
      params,
    );

    params.push(query.limit, query.offset);
    const direction = query.sort === "oldest" ? "ASC" : "DESC";
    const { rows } = await client.query(
      `${CONVERSATION_SELECT} ${exchange} ${where}
       ORDER BY COALESCE(lm.created_at, c.created_at) ${direction}, c.id ${direction}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    return {
      conversations: rows.map(toConversationDto),
      total: count.rows[0].total as number,
    };
  });
}

/** Loads one conversation with recent messages using cursor pagination (newest first). */
export async function getConversation(
  organizationId: string,
  userId: string | null,
  conversationId: string,
  query: ConversationMessagesQuery | number = 100,
): Promise<ConversationDetail> {
  const options = typeof query === "number" ? { limit: Math.min(Math.max(query, 1), 500), cursor: undefined } : query;
  return withTenantTransaction(organizationId, userId, async (client) => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const { rows } = await client.query(
      `${CONVERSATION_SELECT} WHERE c.id = $1`,
      [conversationId],
    );
    const row = rows[0];
    if (!row) throw notFound("Conversation not found");

    const params: unknown[] = [conversationId];
    let cursorWhere = "";
    if (options.cursor) {
      const cursor = decodeCursor(options.cursor);
      params.push(cursor.createdAt.toISOString(), cursor.id);
      cursorWhere = `AND (m.created_at, m.id::text) < ($${params.length - 1}::timestamptz, $${params.length}::text)`;
    }
    params.push(options.limit + 1);
    const messages = await client.query(
      `SELECT m.id, m.conversation_id, m.direction, m.sender, m.type, m.body, m.status,
               m.ai_generated, m.provider_message_id, m.metadata, m.created_at,
               (SELECT r.errors FROM whatsapp_delivery_receipts r WHERE r.message_id=m.id
                  AND r.delivery_status='failed' ORDER BY r.received_at DESC LIMIT 1) AS delivery_errors,
               (SELECT j.last_error FROM outbound_jobs j WHERE j.message_id=m.id LIMIT 1) AS outbound_error
              , (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                  'id', mm.id, 'type', mm.media_type, 'mimeType', mm.mime_type,
                  'fileName', mm.file_name, 'byteSize', mm.byte_size,
                  'providerMediaId', mm.provider_media_id,
                  'downloadAvailable', mm.storage_path IS NOT NULL)), '[]'::jsonb)
                 FROM message_media mm WHERE mm.message_id = m.id) AS media
       FROM messages m
       WHERE m.conversation_id = $1 ${cursorWhere}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $${params.length}`,
      params,
    );

    const hasMore = messages.rows.length > options.limit;
    const page = hasMore ? messages.rows.slice(0, options.limit) : messages.rows;
    const last = page[page.length - 1];
    const optedOut = row.opt_out || row.consent_status === "opted_out";
    const account = row.whatsapp_account_id
      ? await getAccountById(organizationId, row.whatsapp_account_id, client)
      : await getActiveAccount(organizationId, client);
    const blocked = optedOut ? "Contact opted out of WhatsApp messages."
      : !row.wa_id ? "This contact has no WhatsApp number."
      : !account ? "Connect a WhatsApp account before replying." : null;
    return {
      ...toConversationDto(row),
      messages: page.map(toMessageDto),
      nextCursor: hasMore && last ? encodeCursor(last.created_at as Date, last.id as string) : null,
      customer: {
        email: row.contact_email,
        consentStatus: optedOut ? "opted_out" : row.consent_status,
        lastFollowUpAt: row.last_followup_at?.toISOString() ?? null,
        nextFollowUpAt: row.next_followup_at?.toISOString() ?? null,
      },
      sending: {
        replyBlocked: blocked ?? (serviceWindowOpen(row.last_inbound_at) ? null : "WhatsApp service window closed."),
        templateBlocked: blocked ?? (row.consent_status === "opted_in" ? null : "WhatsApp opt-in is required to send templates."),
      },
    };
  });
}

function serviceWindowOpen(lastInboundAt: Date | null): boolean {
  return Boolean(lastInboundAt && Date.now() - lastInboundAt.getTime() < env.WHATSAPP_SERVICE_WINDOW_HOURS * 3_600_000);
}

export async function markConversationRead(organizationId: string, userId: string, conversationId: string, through: string) {
  return withTenantTransaction(organizationId, userId, async client => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    await client.query(
      `INSERT INTO conversation_reads (organization_id, conversation_id, user_id, read_through)
       SELECT organization_id, id, $2, LEAST(last_inbound_at, $3::timestamptz)
       FROM conversations WHERE id = $1 AND last_inbound_at IS NOT NULL
       ON CONFLICT (organization_id, user_id, conversation_id) DO UPDATE
       SET read_through = GREATEST(conversation_reads.read_through, EXCLUDED.read_through)`,
      [conversationId, userId, through],
    );
    return { read: true };
  });
}

interface ConversationTarget {
  id: string;
  contact_id: string;
  campaign_id: string | null;
  status: string;
  automation_paused: boolean;
  automation_revision: number;
  wa_id: string | null;
  whatsapp_account_id: string | null;
  last_inbound_at: Date | null;
  consent_status: string;
  opt_out: boolean;
}

async function loadTarget(
  client: pg.PoolClient,
  conversationId: string,
): Promise<ConversationTarget> {
  const { rows } = await client.query(
    `SELECT c.id, c.contact_id, c.campaign_id, c.status, c.automation_paused, c.automation_revision,
            ct.wa_id, ct.consent_status, ct.opt_out,
            c.whatsapp_account_id, c.last_inbound_at
     FROM conversations c
     JOIN contacts ct ON ct.id = c.contact_id
     WHERE c.id = $1`,
    [conversationId],
  );
  const row = rows[0];
  if (!row) throw notFound("Conversation not found");
  return row as ConversationTarget;
}

function outboundFingerprint(outbound: { kind: "template"; input: TemplateInput } | { kind: "media"; input: MediaInput } | undefined, text: string): string {
  return createHash("sha256").update(JSON.stringify({ outbound: outbound ?? { kind: "text", text }, text })).digest("hex");
}

/**
 * Atomically records the reply and its send intent. The outbound worker sends
 * only after commit, so request/transaction retries cannot resend it inline.
 */
export async function replyToConversation(
  organizationId: string,
  userId: string | null,
  conversationId: string,
  text: string,
  outbound?: { kind: "template"; input: TemplateInput } | { kind: "media"; input: MediaInput },
  idempotencyKey?: string,
  onQueued?: (client: pg.PoolClient, messageId: string) => Promise<void>,
): Promise<{ message: MessageDto; replayed: boolean }> {
  const key = idempotencyKey?.trim() || undefined;
  return withTenantTransaction(organizationId, userId, async (client) => {
    await lockConversation(client, conversationId);
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const target = await loadTarget(client, conversationId);
    if (!target.wa_id) {
      throw badRequest("Contact has no WhatsApp id; cannot send a reply");
    }
    if (target.opt_out || target.consent_status === "opted_out") {
      throw forbidden("Contact has opted out of WhatsApp messages");
    }
    if (outbound?.kind === "template" && target.consent_status !== "opted_in") {
      throw forbidden("Contact consent is required before sending WhatsApp templates");
    }

    if (outbound?.kind !== "template" && !serviceWindowOpen(target.last_inbound_at)) {
      throw badRequest("The WhatsApp service window is closed; send an approved template instead", "WHATSAPP_WINDOW_CLOSED");
    }

    const account = target.whatsapp_account_id
      ? await getAccountById(organizationId, target.whatsapp_account_id, client)
      : await getActiveAccount(organizationId, client);
    if (!account) {
      throw badRequest("Connect a WhatsApp account before replying");
    }

    const messageType = outbound?.kind === "template" ? "template"
      : outbound?.kind === "media" ? outbound.input.type : "text";
    const actor = userId ? `user:${userId}` : "api-key";
    const fingerprint = outboundFingerprint(outbound, text);

    if (key) {
      const existing = await client.query(
        `SELECT id, conversation_id, direction, sender, type, body, status,
                ai_generated, provider_message_id, metadata, created_at,
                idempotency_fingerprint,
                (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'id', mm.id, 'type', mm.media_type, 'mimeType', mm.mime_type,
                    'fileName', mm.file_name, 'byteSize', mm.byte_size,
                    'providerMediaId', mm.provider_media_id,
                    'downloadAvailable', mm.storage_path IS NOT NULL)), '[]'::jsonb)
                   FROM message_media mm WHERE mm.message_id = messages.id) AS media
         FROM messages WHERE organization_id = $1 AND idempotency_actor = $2 AND idempotency_key = $3`,
        [organizationId, actor, key],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].conversation_id !== conversationId || existing.rows[0].idempotency_fingerprint !== fingerprint) {
          throw conflict("Idempotency key has already been used for a different request");
        }
        return { message: toMessageDto(existing.rows[0] as Record<string, unknown>), replayed: true };
      }
    }

    const { rows } = await client.query(
      `INSERT INTO messages
         (organization_id, conversation_id, direction, sender,
          provider_message_id, type, body, status, metadata, idempotency_key, idempotency_actor, idempotency_fingerprint)
       VALUES ($1, $2, 'outbound', 'agent', $3, $6, $4, 'queued', $5, $7, $8, $9)
       RETURNING id, conversation_id, direction, sender, type, body, status,
                 ai_generated, provider_message_id, metadata, created_at`,
      [
        organizationId,
        conversationId,
        null,
        text,
        JSON.stringify({ sentByUserId: userId,
          whatsappAccountId: account.id, phoneNumberId: account.phone_number_id,
          ...(outbound?.kind === "template" ? { template: outbound.input } : {}),
          ...(outbound?.kind === "media" ? { media: outbound.input } : {}),
        }),
        messageType,
        key ?? null,
        key ? actor : null,
        key ? fingerprint : null,
      ],
    );

    await enqueueOutbound(client, {
      organizationId, messageId: rows[0].id as string, accountId: account.id,
      recipient: target.wa_id, payload: outbound ?? { kind: "text", text },
    });

    if (outbound?.kind === "media") {
      await client.query(
        `INSERT INTO message_media (organization_id, message_id, media_type, file_name)
         VALUES ($1, $2, $3, $4)`,
        [organizationId, rows[0].id, outbound.input.type, outbound.input.filename ?? null],
      );
      const attachments = await client.query(
        `SELECT id, media_type AS type, file_name AS "fileName", false AS "downloadAvailable"
         FROM message_media WHERE message_id = $1`, [rows[0].id],
      );
      rows[0].media = attachments.rows;
    }

    await client.query(
      `UPDATE conversations
       SET status = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
           last_message_at = now(),
           updated_at = now()
       WHERE id = $1`,
      [conversationId],
    );

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "conversation.reply_queued",
        resourceType: "conversation",
        resourceId: conversationId,
        metadata: { messageId: rows[0].id, idempotencyKey: key ?? null },
      },
      client,
    );

    if (onQueued) await onQueued(client, rows[0].id as string);
    return { message: toMessageDto(rows[0] as Record<string, unknown>), replayed: false };
  });
}

export async function getConversationMedia(
  organizationId: string,
  userId: string | null,
  conversationId: string,
  mediaId: string,
): Promise<{ storagePath: string; mimeType: string | null }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const { rows } = await client.query(
      `SELECT mm.storage_path, mm.mime_type FROM message_media mm
       JOIN messages m ON m.id = mm.message_id
       WHERE m.conversation_id = $1 AND mm.id = $2`, [conversationId, mediaId],
    );
    if (!rows[0]?.storage_path) throw notFound("Media file is not available");
    return { storagePath: rows[0].storage_path as string, mimeType: rows[0].mime_type as string | null };
  });
}

/** Keep the assignment share lock while the orders service runs its own tenant transaction. */
export async function listConversationOrders(
  organizationId: string, userId: string, conversationId: string,
) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const { listOrders } = await import("../orders/orders.service.js");
    return listOrders(organizationId, userId, { conversationId, limit: 50, offset: 0 });
  });
}

export async function handoffConversation(
  organizationId: string,
  userId: string,
  conversationId: string,
  reason: string | null,
): Promise<ConversationDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await lockConversation(client, conversationId);
    await assertConversationAccess(client, organizationId, userId, conversationId);
    await cancelUnsent(client, { conversationId }, true, "AI_PAUSED");
    const { rows } = await client.query(
      `UPDATE conversations
       SET status = 'handoff', automation_paused = true, automation_revision = automation_revision + 1,
           assigned_user_id = $2,
           last_message_at = COALESCE(last_message_at, now()),
           updated_at = now()
       WHERE id = $1
       RETURNING id`,
      [conversationId, userId],
    );
    if (!rows[0]) throw notFound("Conversation not found");

    await client.query(
      `INSERT INTO messages
         (organization_id, conversation_id, direction, sender, type, body,
          status, metadata)
       VALUES ($1, $2, 'outbound', 'system', 'note', $3, 'draft', $4)`,
      [
        organizationId,
        conversationId,
        reason
          ? `Conversation handed off to a human agent: ${reason}`
          : "Conversation handed off to a human agent.",
        JSON.stringify({ kind: "handoff", reason, assignedUserId: userId }),
      ],
    );

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "conversation.handed_off",
        resourceType: "conversation",
        resourceId: conversationId,
        metadata: { reason },
      },
      client,
    );

    const detail = await client.query(`${CONVERSATION_SELECT} WHERE c.id = $1`, [conversationId]);
    return toConversationDto(detail.rows[0] as Record<string, unknown>);
  });
}

export async function resumeConversation(
  organizationId: string,
  userId: string,
  conversationId: string,
  reason: string | null,
): Promise<ConversationDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await lockConversation(client, conversationId);
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const target = await loadTarget(client, conversationId);
    if (target.opt_out || target.consent_status === "opted_out") throw forbidden("Contact has opted out; automation cannot resume");
    const { rows } = await client.query(
      `UPDATE conversations
       SET status = 'open', automation_paused = false, automation_revision = automation_revision + 1,
           updated_at = now()
       WHERE id = $1
       RETURNING id`,
      [conversationId],
    );
    if (!rows[0]) throw notFound("Conversation not found");

    await client.query(
      `INSERT INTO messages
         (organization_id, conversation_id, direction, sender, type, body, status, metadata)
       VALUES ($1, $2, 'outbound', 'system', 'note', $3, 'draft', $4)`,
      [organizationId, conversationId, "AI automation resumed.", JSON.stringify({ kind: "resume", reason })],
    );

    await recordAudit({
      organizationId, actorUserId: userId, action: "conversation.resumed",
      resourceType: "conversation", resourceId: conversationId, metadata: { reason },
    }, client);

    const detail = await client.query(`${CONVERSATION_SELECT} WHERE c.id = $1`, [conversationId]);
    return toConversationDto(detail.rows[0] as Record<string, unknown>);
  });
}

export async function closeConversation(
  organizationId: string,
  userId: string,
  conversationId: string,
): Promise<ConversationDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await lockConversation(client, conversationId);
    await assertConversationAccess(client, organizationId, userId, conversationId);
    await cancelUnsent(client, { conversationId }, true, "CONVERSATION_CLOSED");
    const { rows } = await client.query(
      `UPDATE conversations
       SET status = 'closed', automation_paused = true, automation_revision = automation_revision + 1, updated_at = now()
       WHERE id = $1
       RETURNING id`,
      [conversationId],
    );
    if (!rows[0]) throw notFound("Conversation not found");

    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "conversation.closed",
        resourceType: "conversation",
        resourceId: conversationId,
        metadata: {},
      },
      client,
    );

    const detail = await client.query(
      `${CONVERSATION_SELECT} WHERE c.id = $1`,
      [conversationId],
    );
    return toConversationDto(detail.rows[0] as Record<string, unknown>);
  });
}

export async function getConversationAssist(
  organizationId: string,
  userId: string | null,
  conversationId: string,
): Promise<{ assist: AgentAssist; conversation: ConversationDto }> {
  // Snapshot reads in a short tx, LLM call with NO tx held, snapshot write in a second tx.
  const snapshot = await withTenantTransaction(organizationId, userId, async (client) => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const { rows } = await client.query(
      `${CONVERSATION_SELECT} WHERE c.id = $1`,
      [conversationId],
    );
    const row = rows[0];
    if (!row) throw notFound("Conversation not found");

    const messages = await client.query(
      `SELECT direction, sender, type, body, created_at
       FROM messages
        WHERE conversation_id = $1 AND body IS NOT NULL AND direction IN ('inbound','outbound')
          AND type <> 'note' AND status NOT IN ('draft','cancelled')
        ORDER BY created_at DESC, id DESC
        LIMIT 40`,
      [conversationId],
    );

    const mapped = [...messages.rows].reverse().map((m) => ({
      role: (m.direction === "inbound" ? "user" : m.sender === "system" ? "system" : "assistant") as "user" | "assistant" | "system",
      content: String(m.body ?? ""),
      createdAt: (m.created_at as Date).toISOString(),
    }));

    const configRow = await getAiConfigRow(organizationId, client);
    const config = configRow
      ? safeAgentConfigFromRow(configRow)
      : { provider: "fallback", model: null, apiKey: null, baseUrl: null, systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 };

    const { rows: orgRows } = await client.query("SELECT name FROM organizations WHERE id = $1", [organizationId]);
    const { rows: campRows } = row.campaign_id
      ? await client.query("SELECT goal FROM campaigns WHERE id = $1", [row.campaign_id])
      : { rows: [] as any[] };
    const inventoryContext = await getInventoryPromptContext(client, organizationId).catch(() => null);
    const learnedContext = await getActiveLearnedKnowledgeContext(client, organizationId).catch(() => null);
    const combinedContext = [inventoryContext, learnedContext].filter(Boolean).join("\n\n") || null;
    const budgetExceeded = await aiBudgetExceeded(client, organizationId);
    return { row, mapped, config, organizationName: (orgRows[0]?.name as string | undefined) ?? "this business", campaignGoal: (campRows[0]?.goal as string | null) ?? null, combinedContext, budgetExceeded };
  });

  const llmConfig = snapshot.budgetExceeded ? { ...snapshot.config, provider: "fallback" } : snapshot.config;
  const startedAt = Date.now();
  const assist = await generateAssist({
    organizationName: snapshot.organizationName,
    contactName: (snapshot.row.contact_name as string | null) ?? null,
    campaignGoal: snapshot.campaignGoal,
    conversationStatus: snapshot.row.status as string,
    automationPaused: Boolean(snapshot.row.automation_paused),
    config: llmConfig,
    messages: snapshot.mapped,
    inventoryContext: snapshot.combinedContext,
  });
  const latencyMs = Date.now() - startedAt;

  return withTenantTransaction(organizationId, userId, async (client) => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const snap = await client.query(
      `INSERT INTO conversation_assist_snapshots
         (organization_id, conversation_id, actor_user_id, provider, fallback, intent, confidence, summary, next_best_action, suggested_replies, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb)
       RETURNING id`,
      [organizationId, conversationId, userId, assist.provider, assist.fallback, assist.intent, assist.confidence, assist.summary, assist.nextBestAction, JSON.stringify(assist.suggestedReplies), JSON.stringify({ source: "conversation_assist" })],
    );
    assist.snapshotId = snap.rows[0].id as string;
    await recordAiUsage(client, {
      organizationId, userId, capability: "chat", provider: assist.provider, model: snapshot.config.model,
      usage: assist.usage, latencyMs, source: "assist", forceRecord: true,
    });
    return { assist, conversation: toConversationDto(snapshot.row) };
  });
}

export async function updateConversation(
  organizationId: string,
  userId: string,
  conversationId: string,
  input: { tags?: string[] | undefined; notes?: string | null | undefined; assignedUserId?: string | null | undefined },
): Promise<ConversationDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await lockConversation(client, conversationId);
    await assertConversationAccess(client, organizationId, userId, conversationId);
    if (input.assignedUserId !== undefined && await agentIdForConversationAccess(client, organizationId, userId)) {
      throw forbidden("Only managers and administrators can change conversation assignments");
    }
    if (input.assignedUserId) {
      const member = await client.query("SELECT user_id FROM memberships WHERE organization_id=$1 AND user_id=$2", [organizationId, input.assignedUserId]);
      if (!member.rows[0]) throw badRequest("Assigned user must belong to this organization");
    }
    const sets = ["updated_at = now()"]; const params: unknown[] = [conversationId];
    if (input.tags !== undefined) { params.push(input.tags); sets.push(`tags = $${params.length}::text[]`); }
    if (input.notes !== undefined) { params.push(input.notes); sets.push(`notes = $${params.length}`); }
    if (input.assignedUserId !== undefined) { params.push(input.assignedUserId); sets.push(`assigned_user_id = $${params.length}`); }
    await client.query(`UPDATE conversations SET ${sets.join(", ")} WHERE id = $1`, params);
    await recordAudit({ organizationId, actorUserId: userId, action: "conversation.updated", resourceType: "conversation", resourceId: conversationId, metadata: { fields: Object.keys(input) } }, client);
    const detail = await client.query(`${CONVERSATION_SELECT} WHERE c.id = $1`, [conversationId]);
    return toConversationDto(detail.rows[0] as Record<string, unknown>);
  });
}

export async function sendAssistReply(
  organizationId: string,
  userId: string,
  conversationId: string,
  text: string,
  suggestionIndex: number | undefined,
  idempotencyKey?: string,
  snapshotId?: string,
): Promise<{ message: MessageDto; replayed: boolean }> {
  return replyToConversation(organizationId, userId, conversationId, text, undefined, idempotencyKey, async (client, messageId) => {
    if (snapshotId) {
      await client.query(
        `UPDATE conversation_assist_snapshots SET payload = payload || $3::jsonb
          WHERE id = $1 AND organization_id = $2 AND conversation_id = $4 AND actor_user_id = $5`,
        [snapshotId, organizationId, JSON.stringify({ lastUsedAt: new Date().toISOString(), usedSuggestionIndex: suggestionIndex ?? null, usedMessageId: messageId }), conversationId, userId],
      );
    }
    await recordAudit({ organizationId, actorUserId: userId, action: "conversation.assist_reply_queued", resourceType: "conversation", resourceId: conversationId, metadata: { messageId, suggestionIndex: suggestionIndex ?? null, snapshotId: snapshotId ?? null } }, client);
  });
}

export interface AssistSnapshotDto {
  id: string;
  conversationId: string;
  provider: string | null;
  fallback: boolean;
  intent: string | null;
  confidence: string | null;
  summary: string;
  nextBestAction: string;
  suggestedReplies: string[];
  payload: Record<string, unknown>;
  createdAt: string;
}

export async function listConversationAssistHistory(
  organizationId: string,
  userId: string | null,
  conversationId: string,
  limit = 20,
): Promise<{ snapshots: AssistSnapshotDto[] }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    await assertConversationAccess(client, organizationId, userId, conversationId);
    const { rows } = await client.query(
      `SELECT id, conversation_id, provider, fallback, intent, confidence, summary, next_best_action, suggested_replies, payload, created_at
       FROM conversation_assist_snapshots WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [conversationId, Math.min(Math.max(limit, 1), 100)],
    );
    return {
      snapshots: rows.map((r) => ({
        id: r.id as string,
        conversationId: r.conversation_id as string,
        provider: (r.provider as string | null) ?? null,
        fallback: Boolean(r.fallback),
        intent: (r.intent as string | null) ?? null,
        confidence: (r.confidence as string | null) ?? null,
        summary: r.summary as string,
        nextBestAction: r.next_best_action as string,
        suggestedReplies: (r.suggested_replies as string[] | null) ?? [],
        payload: (r.payload as Record<string, unknown> | null) ?? {},
        createdAt: (r.created_at as Date).toISOString(),
      })),
    };
  });
}
