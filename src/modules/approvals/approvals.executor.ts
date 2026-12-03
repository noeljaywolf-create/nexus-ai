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
  const req = await withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE`, [approvalId]);
    if (!cur.rows[0]) throw notFound("Approval request not found");
    const row = cur.rows[0];
    if (row.status === "executed") {
      return { kind: "already_executed" as const, row };
    }
    if (row.status === "executing") {
      throw badRequest("Approval request is already executing; refusing to double-execute");
    }
    if (row.status !== "approved") {
      throw badRequest(`Approval request must be approved before execution (current: ${row.status})`);
    }
    const claimed = await client.query(
      `UPDATE approval_requests SET status = 'executing', updated_at = now() WHERE id = $1 AND status = 'approved' RETURNING *`,
      [approvalId],
    );
    if (!claimed.rows[0]) throw badRequest("Approval request state changed; please retry");
    return { kind: "claimed" as const, row: claimed.rows[0] };
  });

  if (req.kind === "already_executed") {
    const existing = req.row;
    return {
      request: await getApprovalRequest(organizationId, userId, approvalId),
      result: (existing.result as Record<string, unknown> | null) ?? { status: "already_executed" },
    };
  }

  const claimedReq = await getApprovalRequest(organizationId, userId, approvalId);

  try {
    const result = await dispatchExecution(organizationId, userId, claimedReq);
    const updated = await markApprovalExecuted(organizationId, userId, approvalId, result, false);
    return { request: updated, result };
  } catch (err: any) {
    const failure = { error: err?.message ?? "Execution failed" };
    try {
      await markApprovalExecuted(organizationId, userId, approvalId, failure, true);
    } catch (markError) {
      const markErr = markError instanceof Error ? markError : new Error(String(markError));
      console.error("[approvals.executor] failed to record execution failure", {
        organizationId,
        userId,
        approvalId,
        executionError: err?.message ?? String(err),
        markError: markErr.message,
        markStack: markErr.stack,
      });
    }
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

  if (actionType === "ads.meta_publish" && resourceId) {
    const { executeApprovedMetaPublication } = await import("../ads/meta-publication.service.js");
    return { kind: "meta_ad_creation", ...await executeApprovedMetaPublication(organizationId,userId,resourceId,req.id,payload ?? {}) };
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
