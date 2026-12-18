import type pg from "pg";
import { env } from "../../config/env.js";
import { pool, withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";
import { enqueueOutbound } from "./outbound.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";

interface FollowupConfig {
  followup_enabled: boolean;
  followup_delay_minutes: number;
  followup_max_attempts: number;
  followup_template_name: string | null;
  followup_template_language: string | null;
  followup_text: string | null;
}

function windowOpen(lastInboundAt: Date | null): boolean {
  return Boolean(lastInboundAt && Date.now() - lastInboundAt.getTime() < env.WHATSAPP_SERVICE_WINDOW_HOURS * 3_600_000);
}

export async function processFollowupsForOrg(organizationId: string, limit = 20): Promise<number> {
  return withTenantTransaction(organizationId, null, async (client) => {
    const cfgRes = await client.query(
      `SELECT followup_enabled, followup_delay_minutes, followup_max_attempts,
              followup_template_name, followup_template_language, followup_text
       FROM ai_configs WHERE organization_id = $1`,
      [organizationId],
    );
    const cfg = cfgRes.rows[0] as FollowupConfig | undefined;
    if (!cfg || !cfg.followup_enabled) return 0;
    if (!cfg.followup_template_name && !cfg.followup_text) return 0;
    const delayMinutes = Number(cfg.followup_delay_minutes ?? 1440);
    const maxAttempts = Number(cfg.followup_max_attempts ?? 2);

    const candidates = await client.query(
      `SELECT c.id, c.contact_id, c.whatsapp_account_id, c.last_inbound_at, c.last_message_at,
              c.status, c.followup_count, c.last_followup_at, c.automation_revision,
              ct.wa_id, ct.name, ct.consent_status, ct.opt_out,
              lm.direction AS last_direction
       FROM conversations c
       JOIN contacts ct ON ct.id = c.contact_id
       LEFT JOIN LATERAL (
         SELECT direction FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       ) lm ON true
       WHERE c.status IN ('open','pending')
         AND c.automation_paused = false
         AND COALESCE(c.followup_count, 0) < $1
         AND ct.opt_out = false AND ct.consent_status <> 'opted_out'
         AND (c.last_followup_at IS NULL OR c.last_followup_at < now() - make_interval(mins => $2))
         AND c.last_message_at IS NOT NULL
         AND c.last_message_at < now() - make_interval(mins => $2)
         AND (lm.direction = 'inbound' OR c.last_message_at < now() - make_interval(mins => $2))
         AND (c.next_followup_at IS NULL OR c.next_followup_at <= now())
         AND ct.wa_id IS NOT NULL AND c.whatsapp_account_id IS NOT NULL
       ORDER BY c.last_message_at ASC
       LIMIT $3
       FOR UPDATE OF c SKIP LOCKED`,
      [maxAttempts, delayMinutes, limit],
    );

    let queued = 0;
    for (const row of candidates.rows) {
      await client.query("SAVEPOINT followup_candidate");
      try {
        const waId = row.wa_id as string | null;
        const accountId = row.whatsapp_account_id as string | null;
        if (!waId || !accountId) {
          await client.query("RELEASE SAVEPOINT followup_candidate");
          continue;
        }
        const lastInboundAt = row.last_inbound_at ? new Date(row.last_inbound_at as string | Date) : null;
        const canText = windowOpen(lastInboundAt) && Boolean(cfg.followup_text);
        const canTemplate = Boolean(cfg.followup_template_name) && row.consent_status === "opted_in";
        if (!canText && !canTemplate) {
          // Defer instead of skipping silently: without this, ineligible
          // conversations stay at the head of the oldest-first candidate
          // window forever and starve eligible follow-ups behind them.
          await client.query(`UPDATE conversations SET next_followup_at = now() + make_interval(mins => $2), updated_at = now() WHERE id = $1`, [row.id, delayMinutes]);
          await client.query("RELEASE SAVEPOINT followup_candidate");
          continue;
        }

        const mode = canText ? "text" : "template";
        // Approval/policy gate: follow-ups are autonomous by default, but org may require approval or block.
        const evaluation = await evaluateAction(organizationId, null, {
          actionType: "conversation.followup",
          riskLevel: "low",
          title: `Follow-up conversation ${String(row.id).slice(0, 8)}`,
          reason: "Automated follow-up to re-engage an unanswered/stale conversation",
          resourceType: "conversation",
          resourceId: row.id as string,
          payload: { mode, attempt: Number(row.followup_count ?? 0) + 1 },
          requestedBySource: "system",
        }, client);
        if (evaluation.decision === "blocked") {
          await client.query(`UPDATE conversations SET next_followup_at = now() + make_interval(mins => $2), updated_at = now() WHERE id = $1`, [row.id, delayMinutes]);
          await recordAudit({ organizationId, actorUserId: null, action: "conversation.followup_blocked", resourceType: "conversation", resourceId: row.id as string, metadata: { mode, reason: evaluation.reason } }, client);
          await client.query("RELEASE SAVEPOINT followup_candidate");
          continue;
        }
        if (evaluation.decision === "require_approval") {
          // Avoid duplicate pending requests per conversation/action while one is pending.
          const existing = await client.query(`SELECT id FROM approval_requests WHERE organization_id = $1 AND resource_type='conversation' AND resource_id=$2 AND action_type='conversation.followup' AND status='pending' LIMIT 1`, [organizationId, row.id]);
          if (!existing.rows[0]) {
            await createApprovalRequest(organizationId, null, {
              actionType: "conversation.followup",
              riskLevel: evaluation.riskLevel,
              title: `Approve follow-up for ${row.name ?? waId}`,
              reason: evaluation.reason,
              resourceType: "conversation",
              resourceId: row.id as string,
              payload: { mode, attempt: Number(row.followup_count ?? 0) + 1, waId },
              requestedBySource: "system",
            }, client);
          }
          await client.query(`UPDATE conversations SET next_followup_at = now() + make_interval(mins => $2), updated_at = now() WHERE id = $1`, [row.id, delayMinutes]);
          await recordAudit({ organizationId, actorUserId: null, action: "conversation.followup_approval_requested", resourceType: "conversation", resourceId: row.id as string, metadata: { mode } }, client);
          await client.query("RELEASE SAVEPOINT followup_candidate");
          continue;
        }

        const text = canText ? (cfg.followup_text as string) : `[template:${cfg.followup_template_name}]`;
        const payload = canText
          ? { kind: "text" as const, text: cfg.followup_text as string }
          : { kind: "template" as const, input: { name: cfg.followup_template_name as string, languageCode: cfg.followup_template_language || "en_US" } };
        const messageType = canText ? "text" : "template";

        const { rows: msgRows } = await client.query(
          `INSERT INTO messages
             (organization_id, conversation_id, direction, sender, provider_message_id, type, body, status, metadata)
           VALUES ($1,$2,'outbound','system',NULL,$3,$4,'queued',$5)
           RETURNING id`,
          [organizationId, row.id, messageType, text, JSON.stringify({ followup: true, attempt: Number(row.followup_count ?? 0) + 1, mode: canText ? "text" : "template" })],
        );
        const messageId = msgRows[0].id as string;
        // Capture the automation revision so outbound can cancel this job if
        // AI is paused/handed off (revision bump) before the worker sends;
        // followup.service's paused/status checks above only apply at enqueue.
        await enqueueOutbound(client, { organizationId, messageId, accountId, recipient: waId, payload, automationRevision: Number(row.automation_revision ?? 0) });

        // followup_count is NOT incremented here: it is counted in
        // outbound.service (countFollowupOnce) only when the job is accepted/
        // recorded, so queued-but-undelivered/cancelled follow-ups do not
        // consume an attempt. last_/next_followup_at below remain the
        // anti-duplicate scheduling guard at enqueue time.
        await client.query(
          `UPDATE conversations
           SET last_followup_at = now(),
               next_followup_at = now() + make_interval(mins => $2),
               last_message_at = now(),
               updated_at = now()
           WHERE id = $1`,
          [row.id, delayMinutes],
        );

        await recordAudit({
          organizationId, actorUserId: null, action: "conversation.followup_queued",
          resourceType: "conversation", resourceId: row.id as string,
          metadata: { messageId, attempt: Number(row.followup_count ?? 0) + 1, mode: canText ? "text" : "template", policyDecision: evaluation.decision },
        }, client);
        queued++;
        await client.query("RELEASE SAVEPOINT followup_candidate");
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT followup_candidate").catch(() => {});
        // Back off an erroring candidate so it cannot monopolize every drain;
        // the savepoint rollback undid any partial writes, this deferral sticks.
        await client.query(`UPDATE conversations SET next_followup_at = now() + make_interval(mins => LEAST($2, 60)), updated_at = now() WHERE id = $1`, [row.id, delayMinutes]).catch(() => {});
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("[followup] candidate failed", {
          organizationId,
          conversationId: row.id,
          message: err.message,
          stack: err.stack,
        });
      }
    }
    return queued;
  });
}

export async function drainFollowups(limit = 50): Promise<number> {
  const { rows } = await pool.query("SELECT organization_id FROM followup_due_organizations()");
  let total = 0;
  for (const row of rows) {
    if (total >= limit) break;
    const organizationId = row.organization_id as string;
    try {
      total += await processFollowupsForOrg(organizationId, Math.max(1, limit - total));
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      console.error("[followup] org drain failed", { organizationId, message: err.message, stack: err.stack });
    }
  }
  return total;
}
