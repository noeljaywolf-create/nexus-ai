import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, forbidden, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import type { ActionMode, AutomationPolicyInput, CreateApprovalRequestInput, EvaluateActionInput, RiskLevel } from "./approvals.schemas.js";
import { emitDomainEvent } from "../../events/domain-events.js";
import { payloadHash } from "../../utils/canonical-json.js";

export interface AutomationPolicy {
  actionRules: Record<string, { mode: ActionMode; spendCapCents?: number; note?: string }>;
  approvalSpendThresholdCents: number;
  autoPublishContent: boolean;
  autoSendBroadcasts: boolean;
  autoManageAds: boolean;
  updatedAt: string | null;
}

export interface ApprovalRequestDto {
  id: string;
  actionType: string;
  riskLevel: RiskLevel;
  status: string;
  title: string;
  reason: string | null;
  resourceType: string | null;
  resourceId: string | null;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  requestedByUserId: string | null;
  requestedBySource: string;
  decidedByUserId: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
  executedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const IMPORTANT_ACTIONS = new Set([
  "content.publish",
  "content.schedule", // treated as important by default unless policy allows
  "campaign.broadcast",
  "ads.create",
  "ads.manage",
  "ads.budget_change",
  "learning.apply", // governed: applying learned knowledge/playbooks/examples changes AI behavior
  "quote.send", // sending a quotation to a customer is an important external action
]);

function defaultRisk(actionType: string, spendCents?: number): RiskLevel {
  if (actionType.startsWith("ads.") || (spendCents ?? 0) > 0) return spendCents && spendCents >= 10000 ? "critical" : "high";
  if (IMPORTANT_ACTIONS.has(actionType)) return "high";
  if (actionType.includes("broadcast") || actionType.includes("publish")) return "high";
  if (actionType.startsWith("content.")) return "medium";
  return "low";
}

function toPolicy(row: any): AutomationPolicy {
  return {
    actionRules: (row?.action_rules as any) ?? {},
    approvalSpendThresholdCents: Number(row?.approval_spend_threshold_cents ?? 0),
    autoPublishContent: Boolean(row?.auto_publish_content),
    autoSendBroadcasts: Boolean(row?.auto_send_broadcasts),
    autoManageAds: Boolean(row?.auto_manage_ads),
    updatedAt: row?.updated_at ? (row.updated_at as Date).toISOString() : null,
  };
}

function toApproval(row: any): ApprovalRequestDto {
  return {
    id: row.id,
    actionType: row.action_type,
    riskLevel: row.risk_level,
    status: row.status,
    title: row.title,
    reason: row.reason ?? null,
    resourceType: row.resource_type ?? null,
    resourceId: row.resource_id ?? null,
    payload: (row.payload as Record<string, unknown>) ?? {},
    result: (row.result as Record<string, unknown> | null) ?? null,
    requestedByUserId: row.requested_by_user_id ?? null,
    requestedBySource: row.requested_by_source,
    decidedByUserId: row.decided_by_user_id ?? null,
    decisionReason: row.decision_reason ?? null,
    decidedAt: row.decided_at ? (row.decided_at as Date).toISOString() : null,
    executedAt: row.executed_at ? (row.executed_at as Date).toISOString() : null,
    expiresAt: row.expires_at ? (row.expires_at as Date).toISOString() : null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

async function getAutomationPolicyWithClient(client: pg.PoolClient, organizationId: string): Promise<AutomationPolicy> {
  const { rows } = await client.query(`SELECT * FROM automation_policies WHERE organization_id = $1`, [organizationId]);
  if (!rows[0]) {
    return { actionRules: {}, approvalSpendThresholdCents: 0, autoPublishContent: false, autoSendBroadcasts: false, autoManageAds: false, updatedAt: null };
  }
  return toPolicy(rows[0]);
}

export async function getAutomationPolicy(organizationId: string, userId: string | null): Promise<AutomationPolicy> {
  return withTenantTransaction(organizationId, userId, async (client) => getAutomationPolicyWithClient(client, organizationId));
}

export async function upsertAutomationPolicy(organizationId: string, userId: string, input: AutomationPolicyInput): Promise<AutomationPolicy> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO automation_policies (organization_id, action_rules, approval_spend_threshold_cents, auto_publish_content, auto_send_broadcasts, auto_manage_ads, updated_at)
       VALUES ($1,$2::jsonb,$3,$4,$5,$6,now())
       ON CONFLICT (organization_id) DO UPDATE SET
         action_rules = EXCLUDED.action_rules,
         approval_spend_threshold_cents = EXCLUDED.approval_spend_threshold_cents,
         auto_publish_content = EXCLUDED.auto_publish_content,
         auto_send_broadcasts = EXCLUDED.auto_send_broadcasts,
         auto_manage_ads = EXCLUDED.auto_manage_ads,
         updated_at = now()
       RETURNING *`,
      [organizationId, JSON.stringify(input.actionRules ?? {}), input.approvalSpendThresholdCents ?? 0, input.autoPublishContent ?? false, input.autoSendBroadcasts ?? false, input.autoManageAds ?? false],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "automation_policy.updated", resourceType: "automation_policy", resourceId: organizationId, metadata: { autoPublishContent: input.autoPublishContent, autoSendBroadcasts: input.autoSendBroadcasts, autoManageAds: input.autoManageAds } }, client);
    return toPolicy(rows[0]);
  });
}

export interface PolicyDecision {
  decision: "allow" | "require_approval" | "blocked";
  riskLevel: RiskLevel;
  reason: string;
  policy: AutomationPolicy;
}

export function evaluateActionWithPolicy(policy: AutomationPolicy, input: EvaluateActionInput): PolicyDecision {
  const actionType = input.actionType;
  const spend = input.spendCents ?? 0;
  const risk = input.riskLevel ?? defaultRisk(actionType, spend);
  const rule = policy.actionRules[actionType];

  if (rule?.mode === "blocked") return { decision: "blocked", riskLevel: risk, reason: rule.note ?? "Blocked by automation policy.", policy };
  // A rule-level spend cap is a hard ceiling for that action type, in every mode.
  if (rule?.spendCapCents != null && spend > rule.spendCapCents) {
    return { decision: "blocked", riskLevel: risk, reason: `Spend ${spend} cents exceeds the policy cap of ${rule.spendCapCents} cents for ${actionType}.`, policy };
  }
  if (rule?.mode === "approval") return { decision: "require_approval", riskLevel: risk, reason: rule.note ?? "Approval required by automation policy.", policy };
  if (rule?.mode === "auto") {
    if (spend > 0 && policy.approvalSpendThresholdCents > 0 && spend > policy.approvalSpendThresholdCents) {
      return { decision: "require_approval", riskLevel: risk, reason: `Spend ${spend} cents exceeds approval threshold.`, policy };
    }
    return { decision: "allow", riskLevel: risk, reason: "Allowed by automation policy.", policy };
  }

  if (actionType === "content.publish" || actionType === "content.schedule") {
    if (policy.autoPublishContent) return { decision: "allow", riskLevel: risk, reason: "Content publishing allowed by policy.", policy };
    return { decision: "require_approval", riskLevel: risk, reason: "Publishing/scheduling content requires approval by default.", policy };
  }
  if (actionType === "campaign.broadcast") {
    if (policy.autoSendBroadcasts) return { decision: "allow", riskLevel: risk, reason: "Broadcasts allowed by policy.", policy };
    return { decision: "require_approval", riskLevel: risk, reason: "Broadcast/bulk messaging requires approval by default.", policy };
  }
  if (actionType.startsWith("ads.")) {
    if (policy.autoManageAds && spend <= policy.approvalSpendThresholdCents) return { decision: "allow", riskLevel: risk, reason: "Ad action within auto-manage policy and threshold.", policy };
    return { decision: "require_approval", riskLevel: risk, reason: "Ad creation/management or spend changes require approval.", policy };
  }
  if (spend > 0 && policy.approvalSpendThresholdCents > 0 && spend > policy.approvalSpendThresholdCents) {
    return { decision: "require_approval", riskLevel: risk, reason: "Spend exceeds approval threshold.", policy };
  }
  if (risk === "high" || risk === "critical") return { decision: "require_approval", riskLevel: risk, reason: "High-risk action requires approval.", policy };
  return { decision: "allow", riskLevel: risk, reason: "Low/medium-risk action allowed by default.", policy };
}

export async function evaluateAction(organizationId: string, userId: string | null, input: EvaluateActionInput, client?: pg.PoolClient): Promise<PolicyDecision> {
  if (client) {
    const policy = await getAutomationPolicyWithClient(client, organizationId);
    return evaluateActionWithPolicy(policy, input);
  }
  const policy = await getAutomationPolicy(organizationId, userId);
  return evaluateActionWithPolicy(policy, input);
}

export async function createApprovalRequest(organizationId: string, userId: string | null, input: CreateApprovalRequestInput, client?: pg.PoolClient): Promise<ApprovalRequestDto> {
  const run = async (c: pg.PoolClient) => {
    // Bind the request to the immutable payload and the policy version in force
    // now; the executor refuses to run if either changed (see approvals.executor).
    const policy = await getAutomationPolicyWithClient(c, organizationId);
    const { rows } = await c.query(
      `INSERT INTO approval_requests (organization_id, action_type, risk_level, title, reason, resource_type, resource_id, payload, requested_by_user_id, requested_by_source, expires_at, payload_sha256, policy_version)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10, now() + interval '7 days', $11, $12) RETURNING *`,
      [organizationId, input.actionType, input.riskLevel, input.title, input.reason ?? null, input.resourceType ?? null, input.resourceId ?? null, JSON.stringify(input.payload ?? {}), userId, input.requestedBySource ?? "ai", payloadHash(input.payload ?? {}), policy.updatedAt ? new Date(policy.updatedAt) : null],
    );
    const req = toApproval(rows[0]);
    await recordAudit({ organizationId, actorUserId: userId, action: "approval.requested", resourceType: "approval_request", resourceId: req.id, metadata: { actionType: req.actionType, riskLevel: req.riskLevel, requestedBySource: req.requestedBySource } }, c);
    await emitDomainEvent(c, { organizationId, eventType: "approval.required", aggregateType: "approval_request", aggregateId: req.id, actorUserId: userId, payload: { actionType: req.actionType, riskLevel: req.riskLevel, resourceType: req.resourceType ?? null } });
    return req;
  };
  if (client) return run(client);
  return withTenantTransaction(organizationId, userId, run);
}

export async function listApprovalRequests(organizationId: string, userId: string | null, status?: string, limit = 20, offset = 0): Promise<{ requests: ApprovalRequestDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    let where = "";
    if (status) { params.push(status); where = `WHERE status = $1`; }
    const count = await client.query(`SELECT count(*)::int AS total FROM approval_requests ${where}`, params);
    params.push(limit, offset);
    const { rows } = await client.query(`SELECT * FROM approval_requests ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { requests: rows.map(toApproval), total: count.rows[0].total as number };
  });
}

export async function getApprovalRequest(organizationId: string, userId: string | null, id: string): Promise<ApprovalRequestDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT * FROM approval_requests WHERE id = $1`, [id]);
    if (!rows[0]) throw notFound("Approval request not found");
    return toApproval(rows[0]);
  });
}

const APPROVER_ROLES = new Set(["owner", "admin", "manager"]);

async function assertApprovalDecisionAuthority(client: pg.PoolClient, organizationId: string, userId: string, req: any): Promise<{ selfApproval: boolean }> {
  const { rows } = await client.query(
    `SELECT role FROM memberships WHERE organization_id = $1 AND user_id = $2 LIMIT 1`,
    [organizationId, userId],
  );
  const role = rows[0]?.role as string | undefined;
  if (!role || !APPROVER_ROLES.has(role)) {
    throw forbidden("Only organization owners, admins, or managers may decide approval requests");
  }
  const selfApproval = Boolean(req.requested_by_user_id && req.requested_by_user_id === userId);
  // Separation of duty: a non-owner requester may not decide their own request.
  // The workspace owner is the authority this guardrail protects — exempting
  // the owner avoids a sole-owner deadlock (owner-initiated actions would
  // otherwise be undecidable). The decision is still fully audited below,
  // including selfApproval=true, so it is never silent.
  if (selfApproval && role !== "owner") {
    throw forbidden("Requester cannot approve or reject their own approval request");
  }
  return { selfApproval };
}

async function syncQuoteForApprovalDecision(
  client: pg.PoolClient,
  organizationId: string,
  actorUserId: string,
  req: ApprovalRequestDto,
  approve: boolean,
): Promise<void> {
  if (req.resourceType !== "quote" || !req.resourceId) return;
  if (req.actionType !== "quote.send") return;

  if (approve) {
    // Approved means the action is authorized but not yet externally executed/recorded.
    const { rows } = await client.query(
      `UPDATE quotes
       SET status = 'approved', updated_at = now()
       WHERE id = $1 AND organization_id = $2 AND status = 'pending_approval' AND approval_request_id = $3
       RETURNING id, status`,
      [req.resourceId, organizationId, req.id],
    );
    if (rows[0]) {
      await recordAudit({
        organizationId,
        actorUserId,
        action: "sales.quote_approved_for_send",
        resourceType: "quote",
        resourceId: req.resourceId,
        metadata: { approvalRequestId: req.id, status: rows[0].status },
      }, client);
    }
    return;
  }

  const { rows } = await client.query(
    `UPDATE quotes
     SET status = 'draft', approval_request_id = NULL, updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND status = 'pending_approval' AND approval_request_id = $3
     RETURNING id, status`,
    [req.resourceId, organizationId, req.id],
  );
  if (rows[0]) {
    await recordAudit({
      organizationId,
      actorUserId,
      action: "sales.quote_send_rejected",
      resourceType: "quote",
      resourceId: req.resourceId,
      metadata: { approvalRequestId: req.id, status: rows[0].status },
    }, client);
  }
}

export async function decideApprovalRequest(organizationId: string, userId: string, id: string, approve: boolean, reason?: string): Promise<ApprovalRequestDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur.rows[0]) throw notFound("Approval request not found");
    if (cur.rows[0].status !== "pending") throw badRequest(`Approval request is ${cur.rows[0].status}, cannot decide`);
    if (cur.rows[0].expires_at && new Date(cur.rows[0].expires_at).getTime() <= Date.now()) {
      const expired = await client.query(`UPDATE approval_requests SET status='expired', updated_at=now() WHERE id=$1 AND status='pending' RETURNING id`, [id]);
      if (expired.rows[0]) {
        await recordAudit({ organizationId, actorUserId: userId, action: "approval.expired", resourceType: "approval_request", resourceId: id, metadata: { actionType: cur.rows[0].action_type as string } }, client);
      }
      throw badRequest("Approval request has expired; please create a new request.");
    }
    const { selfApproval } = await assertApprovalDecisionAuthority(client, organizationId, userId, cur.rows[0]);

    const next = approve ? "approved" : "rejected";
    const { rows } = await client.query(
      `UPDATE approval_requests SET status=$2, decided_by_user_id=$3, decision_reason=$4, decided_at=now(), updated_at=now() WHERE id=$1 AND status='pending' RETURNING *`,
      [id, next, userId, reason ?? null],
    );
    if (!rows[0]) throw badRequest("Approval request state changed; please retry");
    const req = toApproval(rows[0]);
    await emitDomainEvent(client, { organizationId, eventType: "approval.completed", aggregateType: "approval_request", aggregateId: id, actorUserId: userId, payload: { actionType: req.actionType, approved: approve, selfApproval } });
    await syncQuoteForApprovalDecision(client, organizationId, userId, req, approve);
    if (!approve) {
      // A rejected Meta publication must become terminal locally, so the plan
      // can be re-requested (partial unique index) instead of staying stuck.
      const cancelled = await client.query(
        `UPDATE meta_ad_publications SET status='cancelled', updated_at=now()
         WHERE organization_id=$1 AND approval_request_id=$2 AND status IN ('awaiting_approval','queued') RETURNING plan_id`,
        [organizationId, id],
      );
      if (cancelled.rows[0]) {
        await recordAudit({ organizationId, actorUserId: userId, action: "ad_plan.meta_creation_cancelled", resourceType: "ad_campaign_plan", resourceId: cancelled.rows[0].plan_id, metadata: { approvalId: id }, }, client);
      }
    }
    await recordAudit({ organizationId, actorUserId: userId, action: approve ? "approval.approved" : "approval.rejected", resourceType: "approval_request", resourceId: id, metadata: { actionType: req.actionType, reason: reason ?? null, selfApproval } }, client);
    return req;
  });
}

export async function markApprovalExecuted(
  organizationId: string,
  userId: string | null,
  id: string,
  result: Record<string, unknown>,
  failed = false,
): Promise<ApprovalRequestDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT status FROM approval_requests WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur.rows[0]) throw notFound("Approval request not found");
    const status = cur.rows[0].status as string;
    if (status !== "approved" && status !== "executing") {
      throw badRequest(`Approval request is ${status}, cannot mark as ${failed ? "failed" : "executed"}`);
    }
    const { rows } = await client.query(
      `UPDATE approval_requests
       SET status=$2, result=$3::jsonb, executed_at=now(), updated_at=now()
       WHERE id=$1 AND status IN ('approved','executing')
       RETURNING *`,
      [id, failed ? "failed" : "executed", JSON.stringify(result)],
    );
    if (!rows[0]) throw badRequest("Approval request state changed; please retry");
    return toApproval(rows[0]);
  });
}
