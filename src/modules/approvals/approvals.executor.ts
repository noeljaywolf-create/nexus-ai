import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { getApprovalRequest, markApprovalExecuted } from "./approvals.service.js";

/**
 * Execute an APPROVED approval request by action type.
 * Uses scaffold/log execution where live provider connectors are not configured.
 */
export async function executeApprovedRequest(organizationId: string, userId: string, approvalId: string): Promise<{ request: any; result: Record<string, unknown> }> {
  const req = await getApprovalRequest(organizationId, userId, approvalId);
  if (req.status !== "approved") throw badRequest(`Approval request must be approved before execution (current: ${req.status})`);

  try {
    const result = await dispatchExecution(organizationId, userId, req);
    const updated = await markApprovalExecuted(organizationId, userId, approvalId, result, false);
    return { request: updated, result };
  } catch (err: any) {
    const failure = { error: err?.message ?? "Execution failed" };
    await markApprovalExecuted(organizationId, userId, approvalId, failure, true).catch(() => {});
    throw err;
  }
}

async function dispatchExecution(organizationId: string, userId: string, req: any): Promise<Record<string, unknown>> {
  const { actionType, resourceId, payload } = req;

  if ((actionType === "content.publish" || actionType === "content.schedule") && resourceId) {
    const { executeApprovedContentPublish } = await import("../content/content.service.js");
    const res = await executeApprovedContentPublish(organizationId, userId, resourceId, payload ?? {});
    return { kind: "content", ...res };
  }

  if (actionType.startsWith("ads.") && resourceId) {
    const { executeApprovedAdAction } = await import("../ads/ads.service.js");
    const res = await executeApprovedAdAction(organizationId, userId, resourceId, payload ?? {});
    return { kind: "ads", ...res };
  }

  if (actionType === "conversation.followup" && resourceId) {
    // Mark as executed/acknowledged; actual send occurs on next follow-up cycle if still eligible and policy allows.
    await withTenantTransaction(organizationId, userId, async (client) => {
      await client.query(`UPDATE conversations SET next_followup_at = now(), updated_at = now() WHERE id = $1`, [resourceId]);
      await recordAudit({ organizationId, actorUserId: userId, action: "conversation.followup_approved", resourceType: "conversation", resourceId, metadata: { approvalId: req.id } }, client);
    });
    return { kind: "followup", status: "approved_for_processing", note: "Conversation marked eligible; follow-up worker will send if consent/window/template rules and policy allow." };
  }

  if (actionType === "campaign.broadcast") {
    const { executeApprovedBroadcast } = await import("../marketing/broadcast.service.js");
    const res = await executeApprovedBroadcast(organizationId, userId, payload ?? {}, req.id);
    return { kind: "broadcast", ...res };
  }

  if (actionType === "learning.apply") {
    const { executeApprovedKnowledgeApplication } = await import("../learning/learning.service.js");
    const res = await executeApprovedKnowledgeApplication(organizationId, userId, payload ?? {});
    return { kind: "learning", ...res };
  }

  if (actionType === "quote.send" && resourceId) {
    const { executeApprovedQuoteSend } = await import("../sales/quotes.service.js");
    const res = await executeApprovedQuoteSend(organizationId, userId, resourceId, payload ?? {}, req.id);
    return { kind: "quote", ...res };
  }

  await withTenantTransaction(organizationId, userId, async (client) => {
    await recordAudit({ organizationId, actorUserId: userId, action: "approval.executed_noop", resourceType: "approval_request", resourceId: req.id, metadata: { actionType } }, client);
  });
  return { status: "no_handler", actionType, note: "No executor registered; marked executed as acknowledged." };
}