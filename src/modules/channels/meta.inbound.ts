import { pool, withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";
import { decideReply } from "../ai/agent.js";
import { getAiConfigRow, toAgentConfig } from "../ai/ai.service.js";
import { getInventoryPromptContext } from "../inventory/inventory.service.js";
import { getActiveLearnedKnowledgeContext } from "../learning/learning.service.js";

const INBOUND_LLM_TIMEOUT_MS = 12_000;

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

interface NormalizedMetaMessage {
  channel: "messenger" | "instagram";
  accountExternalId: string; // page/ig recipient id
  senderExternalId: string;
  messageId: string;
  timestamp?: number;
  text: string;
  metadata?: Record<string, unknown>;
}

export async function processMetaWebhookPayload(payload: any): Promise<void> {
  const object = payload?.object;
  if (object !== "page" && object !== "instagram") return; // scaffold: page/messenger & instagram messaging

  for (const entry of payload.entry ?? []) {
    const accountExternalId = String(entry?.id ?? "");
    if (!accountExternalId) continue;
    const events = Array.isArray(entry?.messaging) ? entry.messaging : (Array.isArray(entry?.changes) ? [] : []);
    // Messenger/IG messaging events
    for (const ev of events) {
      const sender = String(ev?.sender?.id ?? "");
      const mid = String(ev?.message?.mid ?? ev?.message?.id ?? "");
      if (!sender || !mid) continue;
      if (ev?.message?.is_echo) continue;
      const attachments = Array.isArray(ev?.message?.attachments) ? ev.message.attachments : [];
      const text = ev?.message?.text ?? ev?.postback?.title ?? ev?.postback?.payload ?? (attachments.length ? `[attachment:${attachments.map((a:any)=>a?.type||'file').join(',')}]` : "[non-text message]");
      const channel: "messenger" | "instagram" = object === "instagram" ? "instagram" : "messenger";
      await ingestNormalized({ channel, accountExternalId, senderExternalId: sender, messageId: mid, timestamp: ev?.timestamp, text: String(text), metadata: { attachments: attachments.map((a:any)=>({ type: a?.type, url: a?.payload?.url })) } as any });
    }

    // Basic support for instagram messaging in changes format (scaffold)
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "messages") continue;
      const value = change.value ?? {};
      const sender = String(value?.from?.id ?? value?.sender?.id ?? "");
      const mid = String(value?.message?.mid ?? value?.id ?? "");
      if (!sender || !mid) continue;
      const text = value?.message?.text ?? value?.text ?? "[non-text message]";
      await ingestNormalized({ channel: "instagram", accountExternalId, senderExternalId: sender, messageId: mid, timestamp: value?.timestamp, text: String(text) });
    }
  }
}

async function resolveOrgForChannelAccount(channel: string, externalId: string): Promise<string | null> {
  const { rows } = await pool.query(`SELECT channel_account_org($1, $2) AS organization_id`, [channel, externalId]);
  return (rows[0]?.organization_id as string | undefined) ?? null;
}

async function ingestNormalized(msg: NormalizedMetaMessage): Promise<void> {
  const organizationId = await resolveOrgForChannelAccount(msg.channel, msg.accountExternalId);
  if (!organizationId) {
    console.warn(`[meta] no active channel_account for ${msg.channel} ${msg.accountExternalId}`);
    return;
  }
  await withTenantTransaction(organizationId, null, async (client) => {
    // Dedupe by provider message id
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${organizationId}:${msg.messageId}`]);
    const dup = await client.query(`SELECT id FROM messages WHERE provider_message_id=$1`, [msg.messageId]);
    if (dup.rows[0]) return;

    // Upsert contact identity + contact
    let contactId: string | null = null;
    const existing = await client.query(`SELECT contact_id FROM contact_identities WHERE organization_id=$1 AND channel=$2 AND external_id=$3`, [organizationId, msg.channel, msg.senderExternalId]);
    contactId = (existing.rows[0]?.contact_id as string | undefined) ?? null;
    if (!contactId) {
      const c = await client.query(
        `INSERT INTO contacts (organization_id, name, consent_status) VALUES ($1,$2,'unknown') RETURNING id`,
        [organizationId, `${msg.channel}:${msg.senderExternalId}`],
      );
      contactId = c.rows[0].id as string;
      await client.query(
        `INSERT INTO contact_identities (organization_id, contact_id, channel, external_id)
         VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id, channel, external_id) DO NOTHING`,
        [organizationId, contactId, msg.channel, msg.senderExternalId],
      );
      const re = await client.query(`SELECT contact_id FROM contact_identities WHERE organization_id=$1 AND channel=$2 AND external_id=$3`, [organizationId, msg.channel, msg.senderExternalId]);
      contactId = (re.rows[0]?.contact_id as string | undefined) ?? contactId;
    }

    // Upsert conversation per contact+channel (best-effort; avoids assuming unique constraint)
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`conv:${contactId}:${msg.channel}`]);
    const existingConv = await client.query(
      `SELECT id FROM conversations WHERE contact_id=$1 AND channel=$2 AND (external_thread_id IS NULL OR external_thread_id=$3) ORDER BY updated_at DESC LIMIT 1`,
      [contactId, msg.channel, msg.senderExternalId],
    );
    let conversationId = existingConv.rows[0]?.id as string | undefined ?? null;
    if (!conversationId) {
      const created = await client.query(
        `INSERT INTO conversations (organization_id, contact_id, channel, status, external_thread_id, last_message_at, last_inbound_at)
         VALUES ($1,$2,$3,'open',$4,now(),now()) RETURNING id`,
        [organizationId, contactId, msg.channel, msg.senderExternalId],
      );
      conversationId = created.rows[0].id as string;
    } else {
      await client.query(`UPDATE conversations SET last_message_at=now(), last_inbound_at=now(), external_thread_id=COALESCE(external_thread_id,$2), status=CASE WHEN status='closed' THEN 'open' ELSE status END, updated_at=now() WHERE id=$1`, [conversationId, msg.senderExternalId]);
    }

    const ins = await client.query(
      `INSERT INTO messages (organization_id, conversation_id, direction, sender, provider_message_id, type, body, status, metadata)
       VALUES ($1,$2,'inbound','contact',$3,'text',$4,'received',$5::jsonb)
       ON CONFLICT (organization_id, provider_message_id) DO NOTHING RETURNING id`,
      [organizationId, conversationId, msg.messageId, msg.text, JSON.stringify({ channel: msg.channel, accountExternalId: msg.accountExternalId, senderExternalId: msg.senderExternalId, timestamp: msg.timestamp ?? null, ...(msg.metadata ?? {}) })],
    );
    if (!ins.rows[0]) return;

    await recordAudit({ organizationId, actorUserId: null, action: "channel.message_received", resourceType: "conversation", resourceId: conversationId, metadata: { channel: msg.channel, providerMessageId: msg.messageId } }, client);

    // AI assist/draft for Meta channels (Messenger/Instagram). No live auto-send unless a real send adapter is configured.
    try {
      const conv = await client.query(`SELECT status, automation_paused FROM conversations WHERE id=$1`, [conversationId]);
      const contact = await client.query(`SELECT name, opt_out, consent_status FROM contacts WHERE id=$1`, [contactId]);
      const cRow = conv.rows[0]; const ct = contact.rows[0];
      if (cRow && ct && !ct.opt_out && ct.consent_status !== 'opted_out' && !cRow.automation_paused && cRow.status !== 'handoff') {
        const configRow = await getAiConfigRow(organizationId, client);
        const effectiveEnabled = configRow ? configRow.enabled : true;
        const effectiveAutoReply = configRow ? configRow.auto_reply : true;
        if (effectiveEnabled) {
          const config = configRow ? toAgentConfig(configRow) : { provider: 'fallback', model: null, apiKey: null, baseUrl: null, systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 };
          const orgName = ((await client.query('SELECT name FROM organizations WHERE id=$1', [organizationId])).rows[0]?.name as string | undefined) ?? 'this business';
          const historyRows = await client.query(`SELECT direction, body FROM (SELECT direction, body, created_at FROM messages WHERE conversation_id=$1 AND body IS NOT NULL AND provider_message_id IS DISTINCT FROM $2 ORDER BY created_at DESC LIMIT 20) recent ORDER BY created_at ASC`, [conversationId, msg.messageId]);
          const history = historyRows.rows.map((r: any) => ({ role: r.direction === 'inbound' ? 'user' as const : 'assistant' as const, content: String(r.body) }));
          const inventoryContext = await getInventoryPromptContext(client).catch(() => null);
          const learnedContext = await getActiveLearnedKnowledgeContext(client).catch(() => null);
          const combinedContext = [inventoryContext, learnedContext].filter(Boolean).join('\n\n') || null;
          const decision = await withLlmTimeout(
            decideReply({ organizationName: orgName, contactName: ct.name ?? null, campaignGoal: null, config, history, latestMessage: msg.text, inventoryContext: combinedContext }),
            INBOUND_LLM_TIMEOUT_MS,
            "Meta inbound AI reply",
          );
          const canAutoSendLive = false; // Messenger/IG live send adapter not enabled in this build.
          const status = effectiveAutoReply && !decision.handoff && canAutoSendLive ? 'queued' : 'draft';
          await client.query(
            `INSERT INTO messages (organization_id, conversation_id, direction, sender, provider_message_id, type, body, status, ai_generated, metadata)
             VALUES ($1,$2,'outbound','ai',NULL,'text',$3,$4,true,$5::jsonb)`,
            [organizationId, conversationId, decision.reply, status, JSON.stringify({ intent: decision.intent, score: decision.score, qualified: decision.qualified, handoff: decision.handoff, handoffReason: decision.handoffReason, provider: config.provider, autoReply: effectiveAutoReply, channel: msg.channel, autoSendLive: false })]
          );
          if (decision.handoff) {
            await client.query(`UPDATE conversations SET status='handoff', automation_paused=true, automation_revision=automation_revision+1, last_message_at=now(), updated_at=now() WHERE id=$1`, [conversationId]);
          } else if (status === 'draft') {
            await client.query(`UPDATE conversations SET status=CASE WHEN status='handoff' THEN 'handoff' ELSE 'pending' END, last_message_at=now(), updated_at=now() WHERE id=$1`, [conversationId]);
          }
          await recordAudit({ organizationId, actorUserId: null, action: decision.handoff ? 'ai.handoff' : 'ai.reply_drafted', resourceType: 'conversation', resourceId: conversationId, metadata: { channel: msg.channel, intent: decision.intent, handoff: decision.handoff, provider: config.provider, autoSendLive: false } }, client);
        }
      }
    } catch (e: any) {
      console.warn(`[meta] AI draft failed for ${msg.channel} ${msg.messageId}:`, e?.message);
    }
  });
}
