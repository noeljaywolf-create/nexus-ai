import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { getApprovalRequest, markApprovalExecuted } from "./approvals.service.js";
import { payloadHash } from "../../utils/canonical-json.js";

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
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
      await client.query(`UPDATE approval_requests SET status='expired', updated_at=now() WHERE id=$1 AND status='approved'`, [approvalId]);
      throw badRequest("Approval request has expired; please create a new request.");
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

  // Integrity rechecks immediately before execution. A refusal marks the claim
  // failed (terminal, never silently retried) and is audited.
  const refusal = await withTenantTransaction(organizationId, userId, async (client) => {
    const row = (await client.query(`SELECT payload, payload_sha256, policy_version, requested_by_user_id FROM approval_requests WHERE id=$1`, [approvalId])).rows[0];
    let reason: string | null = null;
    if (!row) reason = "approval_missing";
    else {
      // 1. Payload must be byte-identical to what was approved.
      if (row.payload_sha256 && payloadHash(row.payload ?? {}) !== row.payload_sha256) reason = "payload_changed_after_approval";
      // 2. Policy must not have changed since the request was created. New
      //    approvals always carry a hash, so NULL policy_version means "no
      //    policy existed then": a policy created since is a change too.
      //    Legacy rows (no hash) predate this binding and are exempt.
      else if (row.payload_sha256) {
        const current = (await client.query(`SELECT updated_at FROM automation_policies WHERE organization_id=$1`, [organizationId])).rows[0]?.updated_at as Date | undefined;
        const stored = row.policy_version ? new Date(row.policy_version as string).getTime() : null;
        const now = current ? new Date(current).getTime() : null;
        if (stored !== now) reason = "policy_changed_since_approval";
      }
      // 3. The executing actor must still hold decision authority.
      if (!reason) {
        const role = (await client.query(`SELECT role FROM memberships WHERE organization_id=$1 AND user_id=$2 LIMIT 1`, [organizationId, userId])).rows[0]?.role as string | undefined;
        if (!role || !["owner", "admin", "manager"].includes(role)) reason = "actor_no_longer_authorized";
        else if (row.requested_by_user_id === userId && role !== "owner") reason = "requester_cannot_execute_own_request";
      }
    }
    if (reason) {
      await client.query(`UPDATE approval_requests SET status='failed', result=$2::jsonb, updated_at=now() WHERE id=$1 AND status='executing'`, [approvalId, JSON.stringify({ status: "failed", error: reason })]);
      await recordAudit({ organizationId, actorUserId: userId, action: "approval.execution_refused", resourceType: "approval_request", resourceId: approvalId, metadata: { reason } }, client);
    }
    return reason;
  });
  if (refusal) throw badRequest(`Approval execution refused: ${refusal.replace(/_/g, " ")}. Nothing was executed; create a new request if the action is still wanted.`);

  try {
    const result = await dispatchExecution(organizationId, userId, claimedReq);
    // No-handler is NOT a successful execution: record it as failed so the
    // status can never be read as "done" when nothing actually ran.
    const noHandler = (result as { status?: unknown }).status === "no_handler";
    const updated = await markApprovalExecuted(organizationId, userId, approvalId, result, noHandler);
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
    const res = await executeApprovedContentPublish(organizationId, userId, resourceId, payload ?? {}, req.id);
    // Surface the truth at the top level too: this path only records locally
    // (scaffold-log); the approval status "executed" must never be read as
    // "posted live" by clients.
    return { kind: "content", published: false, recorded: true, delivery: "scaffold-log", note: "Recorded locally via scaffold-log; not posted externally. Connect a live publishing connector for live posting.", ...res };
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
