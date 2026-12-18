import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";
import { getAccountById } from "../whatsapp/whatsapp.accounts.js";
import { enqueueOutbound } from "../whatsapp/outbound.service.js";
import { getWhatsappControls } from "../whatsapp/whatsapp.controls.js";

interface BroadcastPlan {
  campaignId: string;
  channel: "whatsapp";
  whatsappAccountId: string;
  template: any;
  segment: any;
  recipients: Array<{ contactId: string; waId: string; name: string | null; conversationId: string | null }>;
  skipped: Array<{ contactId: string; reason: string }>;
}

async function resolveWhatsappAccount(client: pg.PoolClient, organizationId: string, accountId?: string): Promise<string> {
  if (accountId) {
    const acc = await getAccountById(organizationId, accountId, client);
    if (!acc) throw badRequest("WhatsApp account not found, inactive, or not verified for sending");
    return acc.id;
  }
  const { rows } = await client.query(
    `SELECT id FROM whatsapp_accounts WHERE organization_id = $1 AND status = 'active' ORDER BY created_at LIMIT 1`,
    [organizationId],
  );
  if (!rows[0]) throw badRequest("No active WhatsApp account connected");
  return rows[0].id as string;
}

export async function buildBroadcastPlan(organizationId: string, userId: string | null, campaignId: string, input: any): Promise<BroadcastPlan & { preview: any }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const camp = await client.query(`SELECT id, name, status FROM campaigns WHERE id=$1`, [campaignId]);
    if (!camp.rows[0]) throw notFound("Campaign not found");
    const segment = input.segment ?? { scope: "all_contacts", consent: "opted_in", limit: 500 };
    const whatsappAccountId = await resolveWhatsappAccount(client, organizationId, input.whatsappAccountId);

    const params: any[] = [organizationId];
    let where = "WHERE c.organization_id = $1 AND c.wa_id IS NOT NULL";
    if ((segment.consent ?? "opted_in") === "opted_in") where += " AND c.consent_status = 'opted_in' AND c.opt_out = false";
    else where += " AND c.opt_out = false AND c.consent_status <> 'opted_out'";
    if (segment.scope === "campaign_leads") {
      params.push(segment.campaignId ?? campaignId);
      where += ` AND EXISTS (SELECT 1 FROM campaign_leads l WHERE l.contact_id = c.id AND l.campaign_id = $${params.length})`;
    }
    if (segment.scope === "tags" && Array.isArray(segment.tags) && segment.tags.length) {
      params.push(segment.tags);
      where += ` AND c.tags && $${params.length}::text[]`;
    }
    const limit = Math.min(Number(segment.limit ?? 500), 5000);
    params.push(limit);
    const { rows } = await client.query(
      `SELECT c.id AS contact_id, c.name, c.wa_id, c.consent_status, c.opt_out,
              (SELECT cv.id FROM conversations cv WHERE cv.contact_id = c.id AND cv.channel='whatsapp' ORDER BY cv.updated_at DESC LIMIT 1) AS conversation_id
       FROM contacts c ${where} ORDER BY c.updated_at DESC LIMIT $${params.length}`,
      params,
    );

    const recipients: BroadcastPlan["recipients"] = [];
    const skipped: BroadcastPlan["skipped"] = [];
    for (const r of rows) {
      if (!r.wa_id) { skipped.push({ contactId: r.contact_id, reason: "missing_wa_id" }); continue; }
      if (r.opt_out || r.consent_status === "opted_out") { skipped.push({ contactId: r.contact_id, reason: "opted_out" }); continue; }
      if ((segment.consent ?? "opted_in") === "opted_in" && r.consent_status !== "opted_in") { skipped.push({ contactId: r.contact_id, reason: "not_opted_in" }); continue; }
      recipients.push({ contactId: r.contact_id, waId: r.wa_id, name: r.name ?? null, conversationId: r.conversation_id ?? null });
    }

    const plan: BroadcastPlan = { campaignId, channel: "whatsapp", whatsappAccountId, template: input.template, segment, recipients, skipped };
    const throttlePerMinute = Math.min(Math.max(Number(input.throttlePerMinute ?? 60), 1), 1000);
    const preview = {
      campaignId,
      campaignName: camp.rows[0].name,
      channel: "whatsapp",
      recipientCount: recipients.length,
      skippedCount: skipped.length,
      sample: recipients.slice(0, 5).map((r) => ({ contactId: r.contactId, name: r.name, waId: r.waId })),
      template: { name: input.template?.name, languageCode: input.template?.languageCode },
      throttlePerMinute,
      estimatedBatches: Math.ceil(recipients.length / throttlePerMinute),
      scheduleOnApprove: Boolean(input.scheduleOnApprove),
      notes: [
        "Broadcast uses approved WhatsApp templates and requires opted-in, non-opted-out contacts.",
        "Messages are queued via outbox; delivery depends on provider acceptance and template approval.",
        input.scheduleOnApprove ? "Schedule-on-approve requested (scaffold): recorded for scheduler integration." : "Execution queues immediately when allowed/approved.",
      ],
    };
    return { ...plan, preview };
  });
}

export async function executeBroadcastPlan(organizationId: string, userId: string | null, plan: BroadcastPlan, approvalRequestId?: string | null): Promise<{ queued: number; skipped: number; messageIds: string[]; receipts: Array<{ contactId: string; waId: string; conversationId?: string; messageId: string; status: "queued" }> }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    // Stamp the effective delivery mode at queue time so queued rows are
    // honestly distinguishable as live vs recorded-only before processing.
    const effectiveMode = (await getWhatsappControls(organizationId, client)).sendMode;
    let queued = 0;
    const messageIds: string[] = [];
    const receipts: Array<{ contactId: string; waId: string; conversationId?: string; messageId: string; status: "queued" }> = [];
    for (const r of plan.recipients) {
      // Ensure conversation exists for this contact/account/channel
      let conversationId = r.conversationId;
      if (!conversationId) {
        const conv = await client.query(
          `INSERT INTO conversations (organization_id, contact_id, campaign_id, whatsapp_account_id, channel, status, last_message_at, updated_at)
           VALUES ($1,$2,$3,$4,'whatsapp','open',now(),now()) RETURNING id`,
          [organizationId, r.contactId, plan.campaignId, plan.whatsappAccountId],
        );
        conversationId = conv.rows[0].id as string;
      } else {
        await client.query(`UPDATE conversations SET whatsapp_account_id = COALESCE(whatsapp_account_id, $2), campaign_id = COALESCE(campaign_id, $3), updated_at = now() WHERE id = $1`, [conversationId, plan.whatsappAccountId, plan.campaignId]);
      }

      const body = `[template:${plan.template.name}]`;
      const { rows: msgRows } = await client.query(
        `INSERT INTO messages (organization_id, conversation_id, direction, sender, provider_message_id, type, body, status, metadata)
         VALUES ($1,$2,'outbound','system',NULL,'template',$3,'queued',$4::jsonb) RETURNING id`,
        [organizationId, conversationId, body, JSON.stringify({ broadcast: true, campaignId: plan.campaignId, approvalRequestId: approvalRequestId ?? null, mode: effectiveMode })],
      );
      const messageId = msgRows[0].id as string;
      await enqueueOutbound(client, { organizationId, messageId, accountId: plan.whatsappAccountId, recipient: r.waId, payload: { kind: "template", input: plan.template } });
      messageIds.push(messageId);
      receipts.push({ contactId: r.contactId, waId: r.waId, conversationId, messageId, status: "queued" });
      queued++;
    }
    await recordAudit({ organizationId, actorUserId: userId, action: "campaign.broadcast_queued", resourceType: "campaign", resourceId: plan.campaignId, metadata: { queued, skipped: plan.skipped.length, channel: plan.channel, approvalRequestId: approvalRequestId ?? null } }, client);
    return { queued, skipped: plan.skipped.length, messageIds: messageIds.slice(0, 50), receipts: receipts.slice(0, 100) };
  });
}

export async function requestCampaignBroadcast(organizationId: string, userId: string, campaignId: string, input: any) {
  const plan = await buildBroadcastPlan(organizationId, userId, campaignId, input);
  if (plan.recipients.length === 0) throw badRequest("No eligible recipients for broadcast (check consent/opt-in, WhatsApp IDs, and segment)");

  return withTenantTransaction(organizationId, userId, async (client) => {
    // Re-evaluate inside tx for consistency (plan built in separate tx for reads; acceptable for scaffold)
    const evaluation = await evaluateAction(organizationId, userId, {
      actionType: "campaign.broadcast",
      riskLevel: plan.recipients.length >= 200 ? "critical" : plan.recipients.length >= 50 ? "high" : "medium",
      title: `Broadcast to ${plan.recipients.length} recipients`,
      reason: input.reason ?? "Bulk/broadcast messaging is an important action.",
      resourceType: "campaign",
      resourceId: campaignId,
      payload: { campaignId, channel: "whatsapp", whatsappAccountId: plan.whatsappAccountId, template: plan.template, segment: plan.segment, preview: plan.preview, throttlePerMinute: input.throttlePerMinute, scheduleOnApprove: input.scheduleOnApprove },
      requestedBySource: "user",
    }, client);

    if (evaluation.decision === "blocked") throw badRequest(evaluation.reason);

    if (evaluation.decision === "require_approval") {
      const req = await createApprovalRequest(organizationId, userId, {
        actionType: "campaign.broadcast",
        riskLevel: evaluation.riskLevel,
        title: `Approve broadcast: ${plan.preview.campaignName} (${plan.recipients.length} recipients)`,
        reason: evaluation.reason,
        resourceType: "campaign",
        resourceId: campaignId,
        payload: { campaignId, channel: "whatsapp", whatsappAccountId: plan.whatsappAccountId, template: plan.template, segment: plan.segment, preview: plan.preview, throttlePerMinute: input.throttlePerMinute, scheduleOnApprove: input.scheduleOnApprove },
        requestedBySource: "user",
      }, client);
      await recordAudit({ organizationId, actorUserId: userId, action: "campaign.broadcast_approval_requested", resourceType: "campaign", resourceId: campaignId, metadata: { approvalRequestId: req.id, recipientCount: plan.recipients.length } }, client);
      return { preview: plan.preview, approval: req, executed: false };
    }

    const res = await executeBroadcastPlan(organizationId, userId, { campaignId: plan.campaignId, channel: plan.channel, whatsappAccountId: plan.whatsappAccountId, template: plan.template, segment: plan.segment, recipients: plan.recipients, skipped: plan.skipped }, null);
    return { preview: plan.preview, approval: null, executed: true, result: res };
  });
}

export async function executeApprovedBroadcast(organizationId: string, userId: string, payload: any, approvalRequestId: string) {
  const campaignId = payload?.campaignId;
  if (!campaignId) throw badRequest("Approval payload missing campaignId");
  const plan = await buildBroadcastPlan(organizationId, userId, campaignId, {
    whatsappAccountId: payload.whatsappAccountId,
    template: payload.template,
    segment: payload.segment,
  });
  // Preview binding: the approver approved a specific recipient count. Consent
  // freshness may shrink the rebuilt plan (opt-outs are safe and proceed), but
  // it may never grow beyond what was approved — abort instead of sending to
  // people nobody approved. Approvals created without a frozen preview count
  // cannot be verified and are refused.
  const approvedCount = payload?.preview?.recipientCount;
  if (typeof approvedCount !== "number" || !Number.isFinite(approvedCount)) {
    throw badRequest("Approval has no frozen recipient preview; refusing to execute an unverifiable broadcast.");
  }
  if (plan.recipients.length > approvedCount) {
    throw badRequest(`Broadcast plan grew from the approved ${approvedCount} recipients to ${plan.recipients.length}; refusing to execute. Request a new approval for the current segment.`);
  }
  // Rebuild at execution time for safety/consent freshness; still approval-gated.
  const res = await executeBroadcastPlan(organizationId, userId, { campaignId: plan.campaignId, channel: plan.channel, whatsappAccountId: plan.whatsappAccountId, template: plan.template, segment: plan.segment, recipients: plan.recipients, skipped: plan.skipped }, approvalRequestId);
  return res;
}