import type pg from "pg";
import { env } from "../../config/env.js";
import { pool, withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";
import { accountAccessToken, getAccountById } from "./whatsapp.accounts.js";
import { sendWhatsAppMedia, sendWhatsAppTemplate, sendWhatsAppText, WhatsAppSendError } from "./whatsapp.client.js";
import { getWhatsappControls, outboundModeForJob } from './whatsapp.controls.js';
import type { MediaInput, TemplateInput } from "./whatsapp.schemas.js";

export type OutboundPayload = { kind: "text"; text: string }
  | { kind: "template"; input: TemplateInput }
  | { kind: "media"; input: MediaInput };

interface OutboundJob {
  id: string;
  organization_id: string;
  message_id: string;
  whatsapp_account_id: string;
  recipient: string;
  payload: OutboundPayload;
  attempts: number;
  max_attempts: number;
  lease_token: string;
  automation_revision: number | null;
}

/** Called in the SAME tenant transaction that creates the queued message. */
export async function enqueueOutbound(
  client: pg.PoolClient,
  input: { organizationId: string; messageId: string; accountId: string; recipient: string; payload: OutboundPayload; automationRevision?: number | null },
): Promise<void> {
  await client.query(
    `INSERT INTO outbound_jobs (organization_id, message_id, whatsapp_account_id, recipient, payload, automation_revision)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.organizationId, input.messageId, input.accountId, input.recipient, JSON.stringify(input.payload), input.automationRevision ?? null],
  );
}

/**
 * Count a follow-up attempt only once its outbound job is accepted/recorded,
 * never at enqueue time (a queued job cancelled for pause/opt-out/window must
 * not consume a followup attempt). Atomically claimed via message metadata so
 * the process-success path and a racing delivery receipt cannot double-count.
 * No-op for non-followup messages (metadata.followup absent, e.g. broadcasts).
 */
async function countFollowupOnce(client: pg.PoolClient, messageId: string): Promise<void> {
  const claimed = await client.query(
    `UPDATE messages
        SET metadata = metadata || '{"followupCounted":true}'::jsonb
      WHERE id = $1 AND metadata->>'followup' = 'true'
        AND COALESCE(metadata->>'followupCounted', 'false') <> 'true'
      RETURNING conversation_id`,
    [messageId],
  );
  if (claimed.rows[0]) {
    await client.query(
      "UPDATE conversations SET followup_count = COALESCE(followup_count, 0) + 1, updated_at = now() WHERE id = $1",
      [claimed.rows[0].conversation_id],
    );
  }
}

async function trackAccepted(client: pg.PoolClient, organizationId: string, messageId: string): Promise<void> {
  await client.query(
    `INSERT INTO tracking_events (organization_id, campaign_id, contact_id, event_type, external_id, metadata)
     SELECT $1, c.campaign_id, c.contact_id, 'message_sent', $2::text || ':message_sent',
       jsonb_build_object('conversationId', c.id, 'sender', m.sender)
     FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.id = $2::uuid AND c.campaign_id IS NOT NULL
     ON CONFLICT (organization_id, event_type, external_id) DO NOTHING`,
    [organizationId, messageId],
  );
}

/** A late sent/failed receipt must never regress a delivered/read message. */
async function advanceMessage(client: pg.PoolClient, messageId: string, status: string): Promise<void> {
  await client.query(
    `UPDATE messages SET status = CASE
       WHEN status = 'read' THEN 'read'
       WHEN $2 = 'read' THEN 'read'
       WHEN status = 'delivered' THEN 'delivered'
       WHEN $2 = 'delivered' THEN 'delivered'
       WHEN status = 'failed' AND $2 = 'sent' THEN 'failed'
       ELSE $2 END WHERE id = $1`, [messageId, status],
  );
}

export interface DeliveryReceipt {
  id?: string;
  status?: string;
  timestamp?: string;
  recipient_id?: string;
  biz_opaque_callback_data?: string;
  errors?: unknown[];
}

/** Persist first, including unmatched receipts, so early callbacks are not lost. */
export async function recordDeliveryReceipt(
  client: pg.PoolClient, organizationId: string, accountId: string, receipt: DeliveryReceipt,
): Promise<void> {
  if (!receipt.id || !receipt.status || !["sent", "delivered", "read", "failed"].includes(receipt.status)) return;
  await client.query(
    `INSERT INTO whatsapp_delivery_receipts
       (organization_id, whatsapp_account_id, provider_message_id, callback_message_id,
        delivery_status, provider_timestamp, recipient, errors)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (organization_id, whatsapp_account_id, provider_message_id, delivery_status, provider_timestamp) DO NOTHING`,
    [organizationId, accountId, receipt.id, receipt.biz_opaque_callback_data ?? null,
      receipt.status, receipt.timestamp ?? "", receipt.recipient_id ?? null, JSON.stringify(receipt.errors ?? [])],
  );
  const { rows } = await client.query(
    `SELECT * FROM outbound_jobs WHERE whatsapp_account_id = $1
       AND (provider_message_id = $2 OR message_id::text = $3)
       AND attempts > 0 AND ($4::text IS NULL OR recipient = $4)
       AND (provider_message_id IS NULL OR provider_message_id = $2)
     FOR UPDATE`,
    [accountId, receipt.id, receipt.biz_opaque_callback_data ?? null, receipt.recipient_id ?? null],
  );
  if (rows[0]) {
    await applyReceipt(client, organizationId, rows[0].message_id as string, rows[0].id as string, receipt);
    return;
  }
  // Preserve delivery updates for pre-outbox messages as well.
  const legacy = await client.query(
    `SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
     WHERE m.provider_message_id = $1 AND m.direction = 'outbound'
       AND (c.whatsapp_account_id = $2 OR c.whatsapp_account_id IS NULL)
       AND NOT EXISTS (SELECT 1 FROM outbound_jobs j WHERE j.message_id = m.id)`,
    [receipt.id, accountId],
  );
  if (legacy.rows[0]) {
    await advanceMessage(client, legacy.rows[0].id as string, receipt.status);
    await client.query(
      `UPDATE whatsapp_delivery_receipts SET message_id = $1
       WHERE whatsapp_account_id = $2 AND provider_message_id = $3`,
      [legacy.rows[0].id, accountId, receipt.id],
    );
  }
}

async function applyReceipt(
  client: pg.PoolClient, organizationId: string, messageId: string, jobId: string, receipt: DeliveryReceipt,
): Promise<void> {
  await client.query("UPDATE messages SET provider_message_id = $2 WHERE id = $1", [messageId, receipt.id]);
  await advanceMessage(client, messageId, receipt.status!);
  await client.query(
    `UPDATE outbound_jobs SET provider_message_id = $2,
       status = CASE WHEN (SELECT status FROM messages WHERE id = $3) = 'failed' THEN 'failed' ELSE 'sent' END,
       lease_token = NULL, leased_until = NULL, updated_at = now(),
       last_error = CASE WHEN $4 = 'failed' THEN 'Meta reported delivery failure' ELSE last_error END
     WHERE id = $1`, [jobId, receipt.id, messageId, receipt.status],
  );
  await client.query(
    `UPDATE whatsapp_delivery_receipts SET message_id = $1
     WHERE whatsapp_account_id = (SELECT whatsapp_account_id FROM outbound_jobs WHERE id = $2)
       AND provider_message_id = $3`, [messageId, jobId, receipt.id],
  );
  if (receipt.status !== "failed") await trackAccepted(client, organizationId, messageId);
  // A receipt can win the race against processOutboundJob's success update;
  // countFollowupOnce is idempotent, so counting here cannot double-count.
  if (receipt.status !== "failed") await countFollowupOnce(client, messageId);
}

export async function claimOutboundJob(organizationId: string): Promise<OutboundJob | null> {
  return withTenantTransaction(organizationId, null, async (client) => {
    // No network was started for claimed jobs, so recovering them is safe.
    await client.query(
      `UPDATE outbound_jobs SET status = 'retry', lease_token = NULL, leased_until = NULL,
         next_attempt_at = now(), updated_at = now()
       WHERE status = 'claimed' AND leased_until < now()`,
    );
    // Sending is the irreversible boundary. Never blindly resend on recovery.
    const uncertain = await client.query(
      `UPDATE outbound_jobs SET status = 'unknown', lease_token = NULL, leased_until = NULL,
         last_error = 'Worker lease expired during send; awaiting provider receipt', updated_at = now()
       WHERE status = 'sending' AND leased_until < now() RETURNING message_id`,
    );
    for (const row of uncertain.rows) {
      await client.query("UPDATE messages SET status = 'unknown' WHERE id = $1 AND status = 'queued'", [row.message_id]);
    }
    const { rows } = await client.query(
      `UPDATE outbound_jobs SET status = 'claimed', lease_token = gen_random_uuid(),
         leased_until = now() + interval '2 minutes', updated_at = now()
       WHERE id = (SELECT id FROM outbound_jobs
         WHERE status IN ('pending', 'retry') AND next_attempt_at <= now() AND attempts < max_attempts
         ORDER BY next_attempt_at, created_at FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING *`,
    );
    return (rows[0] as OutboundJob | undefined) ?? null;
  });
}

export async function processOutboundJob(job: OutboundJob): Promise<void> {
  const destination = await withTenantTransaction(job.organization_id, null, async (client) => {
    const current = await client.query(
      `SELECT j.*, j.created_at >= wc.live_enabled_at AS created_after_activation
       FROM outbound_jobs j LEFT JOIN whatsapp_controls wc ON wc.organization_id = j.organization_id
       WHERE j.id = $1 AND j.status = 'claimed'
          AND j.lease_token = $2 AND j.leased_until > now() FOR UPDATE OF j`, [job.id, job.lease_token],
    );
    if (!current.rows[0]) return null;
    const account = await getAccountById(job.organization_id, job.whatsapp_account_id, client);
    const target = await client.query(
      `SELECT c.last_inbound_at, c.automation_paused, c.automation_revision, c.status AS conversation_status, ct.opt_out, ct.consent_status, m.sender, m.metadata
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id JOIN contacts ct ON ct.id = c.contact_id
       WHERE m.id = $1`, [job.message_id],
    );
    const row = target.rows[0];
    const windowClosed = job.payload.kind !== "template" && (!row?.last_inbound_at ||
      Date.now() - (row.last_inbound_at as Date).getTime() >= env.WHATSAPP_SERVICE_WINDOW_HOURS * 3_600_000);
    let token: string | undefined;
    try { if (account) token = accountAccessToken(account); } catch { /* fail before sending */ }
    // Autonomous sends must respect a pause/handoff that happened after
    // enqueue, not just at enqueue time. Follow-ups are sender='system' (set
    // only by followup.service, tagged metadata.followup=true), so a plain
    // sender='ai' check let them send after AI pause/handoff. Approved
    // broadcasts are also sender='system' but lack the followup tag and keep
    // their existing semantics; human 'agent' replies are never blocked here.
    const isFollowup = row?.metadata?.followup === true;
    const aiBlocked = row && (row.sender === "ai" || isFollowup) && (row.automation_paused || row.conversation_status === "handoff" || (job.automation_revision !== null && job.automation_revision !== row.automation_revision));
    const optedOut = row && (row.opt_out || row.consent_status === "opted_out");
    const templateConsent = row && job.payload.kind === "template" && row.consent_status !== "opted_in";
    if (!account || account.status !== 'active' || !token || !row || aiBlocked || optedOut || templateConsent || windowClosed) {
      let reason = "Account unavailable";
      if (!row) reason = "Message target unavailable";
      else if (aiBlocked) reason = "AI automation paused or superseded";
      else if (optedOut) reason = "Contact opted out";
      else if (templateConsent) reason = "Contact consent is required for templates";
      else if (windowClosed) reason = "WHATSAPP_WINDOW_CLOSED";
      const status = aiBlocked ? "cancelled" : "failed";
      await client.query(
        `UPDATE outbound_jobs SET status = $3, last_error = $2,
           lease_token = NULL, leased_until = NULL, updated_at = now() WHERE id = $1`, [job.id, reason, status],
      );
      await client.query("UPDATE messages SET status = $2 WHERE id = $1", [job.message_id, status]);
      return null;
    }
    await client.query("UPDATE outbound_jobs SET status = 'sending', attempts = attempts + 1, updated_at = now() WHERE id = $1", [job.id]);
    const controls = await getWhatsappControls(job.organization_id, client);
    // A job created before this workspace's explicit live activation can never
    // become a real send just because the platform capability changed later.
    const sendMode = outboundModeForJob(controls, current.rows[0].created_after_activation === true);
    return { phoneNumberId: account.phone_number_id, accessToken: token, to: job.recipient, callbackData: job.message_id, sendMode };
  });
  if (!destination) return;
  // No open database transaction during the external network request.
  let sent;
  try {
    sent = job.payload.kind === "template"
      ? await sendWhatsAppTemplate({ ...destination, ...job.payload.input })
      : job.payload.kind === "media"
        ? await sendWhatsAppMedia({ ...destination, ...job.payload.input })
        : await sendWhatsAppText({ ...destination, text: job.payload.text });
  } catch (error) {
    const outcome = error instanceof WhatsAppSendError ? error.outcome : "unknown";
    await withTenantTransaction(job.organization_id, null, async (client) => {
      const attempts = job.attempts + 1;
      const state = outcome === "retry" && attempts < job.max_attempts ? "retry" : outcome === "unknown" ? "unknown" : "failed";
      const changed = await client.query(
        `UPDATE outbound_jobs SET status = $3, last_error = $4,
           lease_token = NULL, leased_until = NULL,
           next_attempt_at = now() + make_interval(secs => $5), updated_at = now()
         WHERE id = $1 AND lease_token = $2 AND status = 'sending' RETURNING message_id`,
        [job.id, job.lease_token, state, error instanceof WhatsAppSendError ? error.message : "Unexpected send error; outcome unknown",
          Math.min(300, 2 ** Math.min(attempts, 8))],
      );
      if (changed.rows[0]) {
        await client.query("UPDATE messages SET status = $2 WHERE id = $1 AND status = 'queued'", [job.message_id, state === "retry" ? "queued" : state]);
      }
    });
    return;
  }
  await withTenantTransaction(job.organization_id, null, async (client) => {
    // A receipt may have already resolved the job. Never overwrite its state.
    const changed = await client.query(
      `UPDATE outbound_jobs SET status = 'sent', provider_message_id = $3,
         lease_token = NULL, leased_until = NULL, last_error = NULL, updated_at = now()
       WHERE id = $1 AND lease_token = $2 AND status = 'sending' RETURNING id`,
      [job.id, job.lease_token, sent.providerMessageId],
    );
    if (!changed.rows[0]) return;
    await client.query(
      `UPDATE messages SET provider_message_id = $2, metadata = metadata || $3::jsonb WHERE id = $1`,
      [job.message_id, sent.providerMessageId, JSON.stringify({ mode: sent.mode })],
    );
    // Synthetic log IDs are local records, never evidence of provider acceptance.
    // DB status stays 'sent' (no 'recorded' value exists in the messages/job
    // CHECK constraints, and schema changes are out of scope); honesty is
    // carried by metadata.mode='log' / provider_message_id LIKE 'log_%' above,
    // and every consumer must exclude log records from delivered/answered
    // counts (diagnostics, exceptions, inbox last-exchange do so).
    await advanceMessage(client, job.message_id, "sent");
    if (sent.mode === "live") await trackAccepted(client, job.organization_id, job.message_id);
    await countFollowupOnce(client, job.message_id);
    const receipts = await client.query(
      `SELECT * FROM whatsapp_delivery_receipts WHERE whatsapp_account_id = $1 AND provider_message_id = $2
       ORDER BY received_at`, [job.whatsapp_account_id, sent.providerMessageId],
    );
    for (const receipt of receipts.rows) {
      await applyReceipt(client, job.organization_id, job.message_id, job.id, {
        id: receipt.provider_message_id as string, status: receipt.delivery_status as string,
      });
    }
    await recordAudit({ organizationId: job.organization_id, actorUserId: null,
      action: sent.mode === "log" ? "whatsapp.outbound_logged" : "whatsapp.outbound_accepted",
      resourceType: "message", resourceId: job.message_id,
      metadata: { mode: sent.mode, providerMessageId: sent.providerMessageId } }, client);
  });
}

/** Deterministic drain for tests and the in-process worker. */
export async function drainOutboundQueue(limit = 100): Promise<number> {
  const organizations = await pool.query("SELECT organization_id FROM outbound_due_organizations()");
  let processed = 0;
  for (const row of organizations.rows) {
    const organizationId = row.organization_id as string;
    while (processed < limit) {
      let job: OutboundJob | null = null;
      try {
        job = await claimOutboundJob(organizationId);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("[outbound] claim failed", { organizationId, message: err.message, stack: err.stack });
        break;
      }
      if (!job) break;
      try {
        await processOutboundJob(job);
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("[outbound] job processing failed", {
          organizationId,
          jobId: job.id,
          messageId: job.message_id,
          message: err.message,
          stack: err.stack,
        });
      } finally {
        processed++;
      }
    }
    if (processed >= limit) break;
  }
  return processed;
}
