import type pg from "pg";
import { pool, withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";
import { decideReply, needsHumanReview, ruleBasedDecision } from "../ai/agent.js";
import { aiInboundRateExceeded, getAiConfigRow, recordAiUsage, toAgentConfig } from "../ai/ai.service.js";
import { reserveAiBudget, settleAiReservation } from "../ai/ai-budget.js";
import { emitDomainEvent } from "../../events/domain-events.js";
import { getActiveLearnedKnowledgeContext } from "../learning/learning.service.js";
import { enqueueOutbound, recordDeliveryReceipt, type DeliveryReceipt } from "./outbound.service.js";
import { recordConsent } from "../contacts/consent.service.js";
import { cancelUnsent, lockConversation } from "./conversation-controls.js";
import { env } from "../../config/env.js";
import { getWhatsappSetup } from "./whatsapp.setup.js";
import {
  getAccountByPhoneNumberId,
  type WhatsappAccountRow,
} from "./whatsapp.accounts.js";
import { extractInboundMedia, recordInboundMedia } from "./whatsapp.media.js";
import { getInventoryPromptContext } from "../inventory/inventory.service.js";

const INBOUND_LLM_TIMEOUT_MS = 60_000;

async function withLlmTimeout<T>(promise: Promise<T>, ms = INBOUND_LLM_TIMEOUT_MS, label = "LLM call"): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  // Prevent late rejection from the original promise becoming an unhandledRejection after timeout wins.
  void promise.catch(() => undefined);
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* Meta webhook payload (only the fields this slice consumes)          */
/* ------------------------------------------------------------------ */

export interface WhatsAppMediaPayload {
  id?: string;
  mime_type?: string;
  caption?: string;
  filename?: string;
  sha256?: string;
}

export interface WhatsAppInboundMessage {
  from?: string;
  id?: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  image?: WhatsAppMediaPayload;
  audio?: WhatsAppMediaPayload;
  video?: WhatsAppMediaPayload;
  document?: WhatsAppMediaPayload;
  sticker?: WhatsAppMediaPayload;
  interactive?: {
    button_reply?: { title?: string };
    list_reply?: { title?: string };
  };
  referral?: {
    source_id?: string;
    source_url?: string;
    headline?: string;
    ctwa_clid?: string;
  };
}

interface WhatsAppChangeValue {
  metadata?: { phone_number_id?: string; display_phone_number?: string };
  contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
  messages?: WhatsAppInboundMessage[];
  statuses?: DeliveryReceipt[];
}

export interface WhatsAppWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{ field?: string; value?: WhatsAppChangeValue }>;
  }>;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

interface ContactRow {
  id: string;
  wa_id: string | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  opt_out: boolean;
  consent_status: string;
}

interface ConversationRow {
  id: string;
  status: string;
  campaign_id: string | null;
  whatsapp_account_id: string | null;
  last_inbound_at: Date | null;
  automation_paused: boolean;
  automation_revision: number;
}

async function resolveOrgForPhone(
  phoneNumberId: string,
): Promise<string | null> {
  if (env.WHATSAPP_SEND_MODE === "live") {
    const resolved = await pool.query("SELECT whatsapp_org_for_phone($1) AS organization_id", [phoneNumberId]);
    const orgId = resolved.rows[0]?.organization_id as string | undefined;
    const setup = orgId ? await getWhatsappSetup(orgId) : null;
    const verified = await pool.query("SELECT whatsapp_org_for_verified_phone($1, $2) AS organization_id", [phoneNumberId, setup?.appId ?? null]);
    if (verified.rows[0]?.organization_id) return verified.rows[0].organization_id as string;
    const legacy = await pool.query("SELECT whatsapp_org_for_phone($1) AS organization_id", [phoneNumberId]);
    if (legacy.rows[0]?.organization_id) throw new Error("WhatsApp account requires live ownership verification");
    return null;
  }
  const { rows } = await pool.query(
    "SELECT whatsapp_org_for_phone($1) AS organization_id",
    [phoneNumberId],
  );
  return (rows[0]?.organization_id as string | null | undefined) ?? null;
}

function extractBody(message: WhatsAppInboundMessage): string {
  if (message.text?.body) return message.text.body;
  if (message.button?.text) return message.button.text;
  if (message.interactive?.button_reply?.title) {
    return message.interactive.button_reply.title;
  }
  if (message.interactive?.list_reply?.title) {
    return message.interactive.list_reply.title;
  }
  // For media, the caption is what the AI can reason about.
  const caption =
    message.image?.caption ??
    message.video?.caption ??
    message.document?.caption;
  if (caption) return caption;
  return `[${message.type ?? "unknown"}]`;
}

async function upsertContact(
  client: pg.PoolClient,
  organizationId: string,
  waId: string,
  profileName: string | null,
): Promise<ContactRow> {
  const phone = waId.startsWith("+") ? waId : `+${waId}`;
  const { rows } = await client.query(
    `INSERT INTO contacts (organization_id, wa_id, name, phone)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, wa_id) DO UPDATE
       SET name = COALESCE(EXCLUDED.name, contacts.name),
           phone = COALESCE(contacts.phone, EXCLUDED.phone),
           updated_at = now()
     RETURNING id, wa_id, name, phone, email, opt_out, consent_status`,
    [organizationId, waId, profileName, phone],
  );
  return rows[0] as ContactRow;
}

async function findCampaignByRef(
  client: pg.PoolClient,
  ref: string,
): Promise<{ id: string; goal: string | null } | null> {
  const { rows } = await client.query(
    "SELECT id, goal FROM campaigns WHERE external_ref = $1 LIMIT 1",
    [ref],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: row.id as string, goal: (row.goal as string | null) ?? null };
}

async function upsertConversation(
  client: pg.PoolClient,
  organizationId: string,
  contactId: string,
  campaignId: string | null,
  whatsappAccountId: string,
  inboundAt: Date | null,
): Promise<ConversationRow> {
  // Serialize new threads for the same contact, including legacy adoption.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [contactId]);
  await client.query(
    `UPDATE conversations SET whatsapp_account_id = $2
     WHERE id = (SELECT id FROM conversations WHERE contact_id = $1
       AND channel = 'whatsapp' AND whatsapp_account_id IS NULL ORDER BY created_at LIMIT 1)
       AND NOT EXISTS (SELECT 1 FROM conversations WHERE contact_id = $1
         AND channel = 'whatsapp' AND whatsapp_account_id = $2)`,
    [contactId, whatsappAccountId],
  );
  const { rows } = await client.query(
    `INSERT INTO conversations
       (organization_id, contact_id, campaign_id, whatsapp_account_id, channel,
        status, last_message_at, last_inbound_at)
     VALUES ($1, $2, $3, $4, 'whatsapp', 'open', now(), $5)
     ON CONFLICT (organization_id, contact_id, channel, whatsapp_account_id) DO UPDATE
       SET last_message_at = now(),
            last_inbound_at = GREATEST(conversations.last_inbound_at, EXCLUDED.last_inbound_at),
           updated_at = now(),
           whatsapp_account_id = COALESCE(
             EXCLUDED.whatsapp_account_id, conversations.whatsapp_account_id
           ),
           status = CASE WHEN conversations.status = 'closed'
                         THEN 'open' ELSE conversations.status END,
           campaign_id = COALESCE(EXCLUDED.campaign_id, conversations.campaign_id)
     RETURNING id, status, campaign_id, whatsapp_account_id, last_inbound_at, automation_paused, automation_revision`,
    [organizationId, contactId, campaignId, whatsappAccountId, inboundAt],
  );
  return rows[0] as ConversationRow;
}

function isStopMessage(body: string): boolean {
  return body.trim().toLowerCase() === "stop";
}

async function recordTrackingEvent(
  client: pg.PoolClient,
  input: {
    organizationId: string;
    campaignId: string | null;
    contactId: string | null;
    eventType: string;
    externalId: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO tracking_events
       (organization_id, campaign_id, contact_id, event_type, external_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, event_type, external_id) DO NOTHING`,
    [
      input.organizationId,
      input.campaignId,
      input.contactId,
      input.eventType,
      input.externalId,
      JSON.stringify(input.metadata ?? {}),
    ],
  );
}

async function upsertLead(
  client: pg.PoolClient,
  input: {
    organizationId: string;
    campaignId: string;
    contactId: string;
    conversationId: string;
    status: string;
    score: number;
    source: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO campaign_leads
       (organization_id, campaign_id, contact_id, conversation_id, status, score, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (organization_id, campaign_id, contact_id) DO UPDATE
       SET status = CASE WHEN campaign_leads.status IN ('converted', 'lost')
                         THEN campaign_leads.status ELSE EXCLUDED.status END,
           score = GREATEST(campaign_leads.score, EXCLUDED.score),
           conversation_id = EXCLUDED.conversation_id,
           updated_at = now()`,
    [
      input.organizationId,
      input.campaignId,
      input.contactId,
      input.conversationId,
      input.status,
      input.score,
      input.source,
    ],
  );
}

async function loadHistory(
  client: pg.PoolClient,
  conversationId: string,
  excludeProviderMessageId: string,
): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
  const { rows } = await client.query(
    `SELECT direction, body FROM (
        SELECT direction, body, created_at, provider_message_id
        FROM messages
        WHERE conversation_id = $1
          AND body IS NOT NULL
          AND provider_message_id IS DISTINCT FROM $2
          AND (direction = 'inbound' OR status IN ('sent','delivered','read'))
          AND (direction = 'inbound' OR (provider_message_id IS NOT NULL AND provider_message_id NOT LIKE 'log_%'))
       ORDER BY created_at DESC
       LIMIT 20
     ) recent
     ORDER BY created_at ASC`,
    [conversationId, excludeProviderMessageId],
  );

  return rows.map((row) => ({
    role: row.direction === "inbound" ? ("user" as const) : ("assistant" as const),
    content: row.body as string,
  }));
}

/* ------------------------------------------------------------------ */
/* Inbound message pipeline                                            */
/* ------------------------------------------------------------------ */

async function handleInboundMessage(params: {
  organizationId: string;
  account: WhatsappAccountRow;
  message: WhatsAppInboundMessage;
  profileName: string | null;
}): Promise<void> {
  const { organizationId, account, message, profileName } = params;
  if (!message.from || !message.id) return;
  const fromWa = message.from;
  const msgId = message.id;

  // Phase A (short tx): ingest + snapshot everything the LLM needs. The
  // provider call then runs with NO transaction held; phase B re-locks and
  // re-checks automation state before persisting any reply.
  const snapshot = await withTenantTransaction(organizationId, null, async (client) => {

  // Different payloads may contain the same message. Do not reopen the window
  // or generate a second reply on replay, including concurrent queue jobs.
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${organizationId}:${message.id}`]);
  const duplicate = await client.query("SELECT id FROM messages WHERE provider_message_id = $1", [message.id]);
  if (duplicate.rows[0]) return;
  const seconds = Number(message.timestamp);
  const inboundAt = Number.isFinite(seconds) && seconds > 0
    ? new Date(Math.min(seconds * 1000, Date.now())) : null;

  const body = extractBody(message);
  const contact = await upsertContact(
    client,
    organizationId,
    fromWa,
    profileName,
  );

  const ref =
    message.referral?.source_id ?? message.referral?.source_url ?? null;
  const campaign = ref ? await findCampaignByRef(client, ref) : null;

  const conversation = await upsertConversation(
    client,
    organizationId,
    contact.id,
    campaign?.id ?? null,
    account.id,
    inboundAt,
  );

  await lockConversation(client, conversation.id);
  await client.query("SELECT id FROM contacts WHERE id = $1 FOR NO KEY UPDATE", [contact.id]);

  const inbound = await client.query(
    `INSERT INTO messages
       (organization_id, conversation_id, direction, sender, provider_message_id,
        type, body, status, metadata)
     VALUES ($1, $2, 'inbound', 'contact', $3, $4, $5, 'received', $6)
     ON CONFLICT (organization_id, provider_message_id) DO NOTHING
     RETURNING id`,
    [
      organizationId,
      conversation.id,
      message.id,
      message.type ?? "text",
      body,
      JSON.stringify({
        referral: message.referral ?? null,
        timestamp: message.timestamp ?? null,
      }),
    ],
  );

  // Duplicate delivery (Meta retries): already processed.
  const inboundRow = inbound.rows[0] as { id: string } | undefined;
  if (!inboundRow) return;

  const media = extractInboundMedia(message);
  if (media) {
    await recordInboundMedia(client, {
      organizationId,
      messageId: inboundRow.id,
      account,
      media,
    });
  }

  await recordAudit(
    {
      organizationId,
      actorUserId: null,
      action: "whatsapp.message_received",
      resourceType: "conversation",
      resourceId: conversation.id,
      metadata: { providerMessageId: message.id, type: message.type ?? "text" },
    },
    client,
  );
  // Domain event: only for genuinely new inbound rows (the duplicate check
  // above returned early), in the same transaction as the message.
  await emitDomainEvent(client, {
    organizationId, eventType: "conversation.received", aggregateType: "conversation", aggregateId: conversation.id,
    payload: { providerMessageId: message.id, messageType: message.type ?? "text", campaignId: campaign?.id ?? null, hasMedia: Boolean(extractInboundMedia(message)) },
  });

  let currentContact = contact;
  let currentConversation = conversation;
  if (isStopMessage(body)) {
    await recordConsent(client, {
      organizationId,
      contactId: contact.id,
      userId: null,
      status: "opted_out",
      source: "whatsapp_stop",
      reason: "Contact sent STOP keyword via WhatsApp",
      evidence: `Inbound ${message.id}: ${body}`,
      eventKey: `stop:${message.id}`,
    });
    currentContact = { ...contact, opt_out: true, consent_status: "opted_out" };
  }

  if (campaign) {
    await upsertLead(client, {
      organizationId,
      campaignId: campaign.id,
      contactId: contact.id,
      conversationId: conversation.id,
      status: "contacted",
      score: 0,
      source: "whatsapp",
    });
    await recordTrackingEvent(client, {
      organizationId,
      campaignId: campaign.id,
      contactId: contact.id,
      eventType: "lead",
      externalId: `${message.id}:lead`,
      metadata: { source: "whatsapp", referral: message.referral ?? null },
    });
  }

  await recordTrackingEvent(client, {
    organizationId,
    campaignId: conversation.campaign_id,
    contactId: contact.id,
    eventType: "reply",
    externalId: msgId,
    metadata: { conversationId: conversation.id },
  });

    return await prepareAiReply(client, {
      organizationId,
      account,
      contact: currentContact,
      conversation: currentConversation,
      campaignId: conversation.campaign_id,
      campaignGoal: campaign?.goal ?? null,
      latestMessage: body,
      providerMessageId: msgId,
    });
  });

  if (!snapshot) return;

  let decision: Awaited<ReturnType<typeof decideReply>> | null = null;
  let llmError: Error | null = null;
  let latencyMs: number | null = null;
  let reservationId: string | null = null;
  if (!snapshot.configError && !snapshot.budgetExceeded && !snapshot.rateLimited) {
    // Atomic budget reservation BEFORE the provider call: concurrent requests
    // serialize on the org row, so two calls cannot both pass on the same
    // remaining budget (the old check-then-act race).
    const reservation = await reserveAiBudget(organizationId, null, {
      capability: "chat", provider: snapshot.config.provider, model: snapshot.config.model,
      estimatedTokens: 4096,
    });
    if (!reservation.ok) {
      snapshot.budgetExceeded = true;
    } else {
      reservationId = reservation.reservationId;
    }
  }
  if (!snapshot.configError && !snapshot.budgetExceeded && !snapshot.rateLimited) {
    const startedAt = Date.now();
    // The AbortController is the real deadline: it cancels the in-flight
    // provider HTTP request (primary + any repair call). withLlmTimeout's
    // race remains only as a backstop so a hung adapter cannot block forever.
    const llmAbort = new AbortController();
    const llmAbortTimer = setTimeout(() => llmAbort.abort(new Error("WhatsApp inbound AI reply timed out")), INBOUND_LLM_TIMEOUT_MS);
    try {
      decision = await withLlmTimeout(
        decideReply({
          organizationName: snapshot.organizationName,
          contactName: snapshot.contact.name,
          campaignGoal: snapshot.campaignGoal,
          config: snapshot.config,
          history: snapshot.history,
          latestMessage: snapshot.latestMessage,
          inventoryContext: snapshot.combinedContext,
          signal: llmAbort.signal,
        }),
        INBOUND_LLM_TIMEOUT_MS,
        "WhatsApp inbound AI reply",
      );
    } catch (error) {
      // Timeout/provider failure still leaves staff a rule-based draft
      // (persist marks fallback-sourced replies for human review) instead
      // of silence for the customer.
      decision = {
        ...ruleBasedDecision({
          organizationName: snapshot.organizationName,
          contactName: snapshot.contact.name,
          campaignGoal: snapshot.campaignGoal,
          config: snapshot.config,
          history: snapshot.history,
          latestMessage: snapshot.latestMessage,
          inventoryContext: snapshot.combinedContext,
        }),
        source: "fallback",
        handoffReason: `llm_timeout_or_error: ${(error as Error).message?.slice(0, 200) ?? "unknown"}`,
      };
    } finally {
      clearTimeout(llmAbortTimer);
    }
    latencyMs = Date.now() - startedAt;
  }

  await withTenantTransaction(organizationId, null, async (client) => {
    await persistAiReply(client, snapshot, { decision, llmError, latencyMs, reservationId });
  });
}

interface AiReplySnapshot {
  organizationId: string;
  account: WhatsappAccountRow;
  contact: ContactRow;
  conversationId: string;
  automationRevision: number;
  campaignId: string | null;
  campaignGoal: string | null;
  latestMessage: string;
  providerMessageId: string;
  config: ReturnType<typeof toAgentConfig>;
  effectiveAutoReply: boolean;
  configError: { message: string; provider: string | null } | null;
  budgetExceeded: boolean;
  rateLimited: boolean;
  organizationName: string;
  history: Awaited<ReturnType<typeof loadHistory>>;
  combinedContext: string | null;
}

async function prepareAiReply(
  client: pg.PoolClient,
  params: {
    organizationId: string;
    account: WhatsappAccountRow;
    contact: ContactRow;
    conversation: ConversationRow;
    campaignId: string | null;
    campaignGoal: string | null;
    latestMessage: string;
    providerMessageId: string;
  },
): Promise<AiReplySnapshot | null> {
  const { organizationId, account, contact, conversation } = params;
  if (contact.opt_out || contact.consent_status === "opted_out") return null;
  if (conversation.automation_paused || conversation.status === "handoff") return null;

  let config: ReturnType<typeof toAgentConfig> = {
    provider: "fallback",
    model: null,
    apiKey: null,
    baseUrl: null,
    systemPrompt: null,
    knowledge: null,
    temperature: 0.3,
    handoffThreshold: 40,
  };
  let effectiveAutoReply = false; // no explicit activation => drafts only
  let configError: AiReplySnapshot["configError"] = null;
  try {
    const configRow = await getAiConfigRow(organizationId, client);
    const configProvider = configRow?.provider ?? null;
    const effectiveEnabled = configRow ? configRow.enabled : true; // safe default: on
    if (!effectiveEnabled) return null;
    effectiveAutoReply = configRow ? configRow.auto_reply : false;
    // decryptSecret inside toAgentConfig can throw (rotated/legacy/broken key).
    // Capture it here: phase B persists the inbound with an audited handoff
    // instead of rolling back and retrying to dead untraced.
    try {
      config = configRow
        ? toAgentConfig(configRow)
        : {
            provider: "fallback",
            model: null,
            apiKey: null,
            baseUrl: null,
            systemPrompt: null,
            knowledge: null,
            temperature: 0.3,
            handoffThreshold: 40,
          };
    } catch (error) {
      configError = { message: (error as Error).message?.slice(0, 500) ?? "unknown", provider: configProvider };
    }
  } catch (error) {
    configError = { message: (error as Error).message?.slice(0, 500) ?? "unknown", provider: null };
  }

  const base: AiReplySnapshot = {
    organizationId,
    account,
    contact,
    conversationId: conversation.id,
    automationRevision: conversation.automation_revision,
    campaignId: params.campaignId,
    campaignGoal: params.campaignGoal,
    latestMessage: params.latestMessage,
    providerMessageId: params.providerMessageId,
    config,
    effectiveAutoReply,
    configError,
    budgetExceeded: false,
    rateLimited: false,
    organizationName: "this business",
    history: [],
    combinedContext: null,
  };
  if (configError) return base;

  // Budget is enforced atomically by reserveAiBudget just before the LLM call
  // (outside this snapshot tx); only the hourly inbound cap is read here.
  base.rateLimited = await aiInboundRateExceeded(client, organizationId);
  const { rows: orgRows } = await client.query(
    "SELECT name FROM organizations WHERE id = $1",
    [organizationId],
  );
  base.organizationName = (orgRows[0]?.name as string | undefined) ?? "this business";
  base.history = await loadHistory(client, conversation.id, params.providerMessageId);
  const inventoryContext = await getInventoryPromptContext(client, organizationId).catch(() => null);
  const learnedContext = await getActiveLearnedKnowledgeContext(client, organizationId).catch(() => null);
  base.combinedContext = [inventoryContext, learnedContext].filter(Boolean).join("\n\n") || null;
  return base;
}

async function persistAiReply(
  client: pg.PoolClient,
  snapshot: AiReplySnapshot,
  outcome: { decision: Awaited<ReturnType<typeof decideReply>> | null; llmError: Error | null; latencyMs: number | null; reservationId: string | null },
): Promise<void> {
  const { organizationId, account, contact } = snapshot;
  // Settle the budget reservation exactly once and record the provider usage,
  // on EVERY path after the provider call happened (including skips): the
  // tokens were spent regardless of whether the reply is persisted.
  let settled = false;
  const settle = async (forceRecord: boolean) => {
    if (settled) return;
    settled = true;
    await settleAiReservation(client, outcome.reservationId, {
      organizationId, userId: null, capability: "chat",
      provider: snapshot.config.provider, model: snapshot.config.model,
      usage: outcome.decision?.usage, latencyMs: outcome.latencyMs, source: "whatsapp_inbound", forceRecord,
    });
  };
  await lockConversation(client, snapshot.conversationId);
  const convRes = await client.query(
    `SELECT status, automation_paused, automation_revision, last_inbound_at, campaign_id FROM conversations WHERE id = $1`,
    [snapshot.conversationId],
  );
  const freshConv = convRes.rows[0];
  const contactRes = await client.query(
    `SELECT opt_out, consent_status, wa_id FROM contacts WHERE id = $1`,
    [contact.id],
  );
  const freshContact = contactRes.rows[0];
  if (!freshConv || !freshContact || freshConv.automation_paused || freshConv.status === "handoff" ||
      freshConv.automation_revision !== snapshot.automationRevision ||
      freshContact.opt_out || freshContact.consent_status === "opted_out") {
    // The provider call already happened: settle its usage before skipping.
    await settle(Boolean(outcome.decision));
    await recordAudit({
      organizationId, actorUserId: null, action: "ai.reply_skipped",
      resourceType: "conversation", resourceId: snapshot.conversationId,
      metadata: { reason: "automation_changed_during_llm", provider: snapshot.config.provider },
    }, client);
    return;
  }

  if (snapshot.rateLimited) {
    await recordAudit({
      organizationId, actorUserId: null, action: "ai.reply_skipped",
      resourceType: "conversation", resourceId: snapshot.conversationId,
      metadata: { reason: "org_rate_limited", provider: snapshot.config.provider },
    }, client);
    return;
  }

  if (snapshot.configError || snapshot.budgetExceeded) {
    const reason = snapshot.configError ? "ai_config_decrypt_or_config_error" : "ai_budget_exceeded";
    console.warn(
      `[whatsapp] AI reply skipped for conversation ${snapshot.conversationId}; ${reason}:`,
      snapshot.configError?.message ?? "monthly AI token budget exceeded",
    );
    await cancelUnsent(client, { conversationId: snapshot.conversationId }, true, "AI_PAUSED");
    await client.query(
      `UPDATE conversations
       SET status = 'handoff',
           automation_paused = true,
           automation_revision = automation_revision + 1,
           last_message_at = now(), updated_at = now()
       WHERE id = $1`,
      [snapshot.conversationId],
    );
    if (snapshot.campaignId) {
      await upsertLead(client, {
        organizationId,
        campaignId: snapshot.campaignId,
        contactId: contact.id,
        conversationId: snapshot.conversationId,
        status: "handoff",
        score: 0,
        source: "ai",
      });
      await recordTrackingEvent(client, {
        organizationId,
        campaignId: snapshot.campaignId,
        contactId: contact.id,
        eventType: "handoff",
        externalId: `${snapshot.providerMessageId}:handoff`,
        metadata: { reason },
      });
    }
    await recordAudit({
      organizationId, actorUserId: null, action: "ai.reply_skipped",
      resourceType: "conversation", resourceId: snapshot.conversationId,
      metadata: {
        reason,
        message: snapshot.configError?.message ?? "monthly AI token budget exceeded",
        provider: snapshot.configError?.provider ?? snapshot.config.provider,
        requestedProvider: snapshot.configError?.provider ?? snapshot.config.provider,
        handoff: true,
      },
    }, client);
    return;
  }

  if (outcome.llmError || !outcome.decision) {
    console.warn(
      `[whatsapp] AI reply skipped for conversation ${snapshot.conversationId}; LLM failed or timed out:`,
      outcome.llmError?.message,
    );
    await settle(true);
    await recordAudit({
      organizationId, actorUserId: null, action: "ai.reply_skipped",
      resourceType: "conversation", resourceId: snapshot.conversationId,
      metadata: {
        reason: "llm_timeout_or_error",
        message: outcome.llmError?.message?.slice(0, 500),
        provider: snapshot.config.provider,
      },
    }, client);
    return;
  }

  const decision = outcome.decision;
  const effectiveAutoReply = snapshot.effectiveAutoReply;
  // A failed provider must not silently fall back to generic live replies.
  // Repeated answers, partnership requests, and frustrated customers require a human.
  const handoff = decision.handoff || (effectiveAutoReply && needsHumanReview(snapshot.latestMessage, decision, snapshot.history));
  const handoffReason = decision.handoffReason ?? (handoff ? decision.source === 'fallback'
    ? 'AI provider unavailable; automatic fallback blocked' : 'Conversation needs human review' : null);
  let status = "draft";

  if (effectiveAutoReply && !handoff && freshContact.wa_id && freshConv.last_inbound_at &&
      Date.now() - (freshConv.last_inbound_at as Date).getTime() < env.WHATSAPP_SERVICE_WINDOW_HOURS * 3_600_000) {
    status = "queued";
  }

  const queuedMessage = await client.query(
    `INSERT INTO messages
       (organization_id, conversation_id, direction, sender, provider_message_id,
        type, body, status, ai_generated, metadata)
     VALUES ($1, $2, 'outbound', 'ai', $3, 'text', $4, $5, true, $6)
      RETURNING id`,
    [
      organizationId,
      snapshot.conversationId,
      null,
      decision.reply,
      status,
      JSON.stringify({
        intent: decision.intent,
        score: decision.score,
        qualified: decision.qualified,
        handoff,
        handoffReason,
        provider: decision.source === 'llm' ? snapshot.config.provider : 'fallback',
        requestedProvider: snapshot.config.provider,
        autoReply: effectiveAutoReply,
        whatsappAccountId: account.id,
        phoneNumberId: account.phone_number_id,
      }),
    ],
  );

  if (handoff) {
    await cancelUnsent(client, { conversationId: snapshot.conversationId }, true, "AI_PAUSED");
  }

  if (status === "queued" && freshContact.wa_id && !handoff) {
    await enqueueOutbound(client, {
      organizationId, messageId: queuedMessage.rows[0].id as string,
      accountId: account.id, recipient: freshContact.wa_id,
      payload: { kind: "text", text: decision.reply },
      automationRevision: freshConv.automation_revision,
    });
  }

  const conversationStatus = handoff
    ? "handoff"
    : status === "queued"
      ? "open"
      : "pending";

  await client.query(
    `UPDATE conversations
     SET status = $2,
         automation_paused = CASE WHEN $3::boolean THEN true ELSE automation_paused END,
         automation_revision = CASE WHEN $3::boolean THEN automation_revision + 1 ELSE automation_revision END,
         last_message_at = now(), updated_at = now()
     WHERE id = $1`,
    [snapshot.conversationId, conversationStatus, handoff],
  );

  if (snapshot.campaignId) {
    const leadStatus = handoff
      ? "handoff"
      : decision.qualified
        ? "qualified"
        : "contacted";

    await upsertLead(client, {
      organizationId,
      campaignId: snapshot.campaignId,
      contactId: contact.id,
      conversationId: snapshot.conversationId,
      status: leadStatus,
      score: decision.score,
      source: "ai",
    });

    if (decision.qualified) {
      await recordTrackingEvent(client, {
        organizationId,
        campaignId: snapshot.campaignId,
        contactId: contact.id,
        eventType: "qualified",
        externalId: `${snapshot.providerMessageId}:qualified`,
        metadata: { score: decision.score, intent: decision.intent },
      });
    }
    if (handoff) {
      await recordTrackingEvent(client, {
        organizationId,
        campaignId: snapshot.campaignId,
        contactId: contact.id,
        eventType: "handoff",
        externalId: `${snapshot.providerMessageId}:handoff`,
        metadata: { reason: handoffReason },
      });
    }
  }

  await settle(true);

  await recordAudit(
    {
      organizationId,
      actorUserId: null,
      action: handoff
        ? "ai.handoff"
        : status === "queued"
          ? "ai.reply_queued"
          : "ai.reply_drafted",
      resourceType: "conversation",
      resourceId: snapshot.conversationId,
      metadata: {
        intent: decision.intent,
        score: decision.score,
        qualified: decision.qualified,
        handoff,
        provider: decision.source === 'llm' ? snapshot.config.provider : 'fallback',
        requestedProvider: snapshot.config.provider,
      },
    },
    client,
  );
}

async function handleStatuses(
  client: pg.PoolClient,
  organizationId: string,
  accountId: string,
  statuses: DeliveryReceipt[],
): Promise<void> {
  for (const status of statuses) {
    await recordDeliveryReceipt(client, organizationId, accountId, status);
  }
}

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

export async function processWebhookPayload(
  payload: WhatsAppWebhookPayload,
): Promise<void> {
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const phoneNumberId = value?.metadata?.phone_number_id;
      if (!value || !phoneNumberId) continue;

      const organizationId = await resolveOrgForPhone(phoneNumberId);
      if (!organizationId) {
        console.warn(
          `[whatsapp] no organization connected for phone_number_id ${phoneNumberId}`,
        );
        continue;
      }

      if (value.messages && value.messages.length > 0) {
        const account = await withTenantTransaction(organizationId, null, async (client) =>
          getAccountByPhoneNumberId(organizationId, phoneNumberId, client),
        );
        if (!account) {
          console.warn(
            `[whatsapp] account ${phoneNumberId} is no longer active for org ${organizationId}`,
          );
          continue;
        }
        const profileName = value.contacts?.[0]?.profile?.name ?? null;
        for (const message of value.messages ?? []) {
          await handleInboundMessage({ organizationId, account, message, profileName });
        }
      }
      if (value.statuses && value.statuses.length > 0) {
        const statuses = value.statuses;
        await withTenantTransaction(organizationId, null, async (client) => {
          const account = await getAccountByPhoneNumberId(organizationId, phoneNumberId, client);
          if (account) await handleStatuses(client, organizationId, account.id, statuses);
        });
      }
    }
  }
}
