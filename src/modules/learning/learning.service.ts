import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { createApprovalRequest, evaluateAction } from "../approvals/approvals.service.js";

function mapFeedback(r: any) {
  return {
    id: r.id,
    kind: r.kind,
    signal: r.signal ?? null,
    conversationId: r.conversation_id ?? null,
    messageId: r.message_id ?? null,
    assistSnapshotId: r.assist_snapshot_id ?? null,
    originalText: r.original_text ?? null,
    finalText: r.final_text ?? null,
    outcome: r.outcome ?? null,
    details: r.details ?? {},
    status: r.status,
    actorUserId: r.actor_user_id ?? null,
    createdAt: r.created_at.toISOString(),
  };
}

function mapKnowledge(r: any) {
  return {
    id: r.id,
    itemType: r.item_type,
    title: r.title,
    content: r.content,
    status: r.status,
    source: r.source,
    sourceFeedbackId: r.source_feedback_id ?? null,
    approvalRequestId: r.approval_request_id ?? null,
    proposedByUserId: r.proposed_by_user_id ?? null,
    approvedByUserId: r.approved_by_user_id ?? null,
    appliedByUserId: r.applied_by_user_id ?? null,
    appliedAt: r.applied_at ? r.applied_at.toISOString() : null,
    rejectedReason: r.rejected_reason ?? null,
    metadata: r.metadata ?? {},
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function createFeedback(organizationId: string, userId: string | null, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO learning_feedback
        (organization_id, kind, signal, conversation_id, message_id, assist_snapshot_id, original_text, final_text, outcome, details, actor_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
       RETURNING *`,
      [
        organizationId,
        input.kind || "note",
        input.signal ?? null,
        input.conversationId ?? null,
        input.messageId ?? null,
        input.assistSnapshotId ?? null,
        input.originalText ?? null,
        input.finalText ?? null,
        input.outcome ?? null,
        JSON.stringify(input.details ?? {}),
        userId,
      ],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "learning.feedback_captured", resourceType: "learning_feedback", resourceId: rows[0].id, metadata: { kind: rows[0].kind, signal: rows[0].signal } }, client);
    return mapFeedback(rows[0]);
  });
}

export async function listFeedback(organizationId: string, userId: string | null, q: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: any[] = [];
    const wheres: string[] = [];
    if (q.conversationId) { params.push(q.conversationId); wheres.push(`conversation_id = $${params.length}`); }
    if (q.kind) { params.push(q.kind); wheres.push(`kind = $${params.length}`); }
    const where = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM learning_feedback ${where}`, params);
    params.push(q.limit ?? 50, q.offset ?? 0);
    const { rows } = await client.query(`SELECT * FROM learning_feedback ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows.map(mapFeedback), total: count.rows[0].total as number };
  });
}

export async function listKnowledgeItems(organizationId: string, userId: string | null, q: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: any[] = [];
    const wheres: string[] = [];
    if (q.status) { params.push(q.status); wheres.push(`status = $${params.length}`); }
    if (q.itemType) { params.push(q.itemType); wheres.push(`item_type = $${params.length}`); }
    const where = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM knowledge_items ${where}`, params);
    params.push(q.limit ?? 50, q.offset ?? 0);
    const { rows } = await client.query(`SELECT * FROM knowledge_items ${where} ORDER BY updated_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows.map(mapKnowledge), total: count.rows[0].total as number };
  });
}

async function requestApprovalForKnowledge(client: pg.PoolClient, organizationId: string, userId: string, item: any, reason?: string) {
  const evaluation = await evaluateAction(organizationId, userId, {
    actionType: "learning.apply",
    riskLevel: "medium",
    title: `Apply learned ${item.item_type}: ${item.title}`,
    reason: reason ?? "Applying learned knowledge/playbook/example changes how the AI responds and must be governed.",
    resourceType: "knowledge_item",
    resourceId: item.id,
    payload: { knowledgeItemId: item.id, itemType: item.item_type, title: item.title },
    requestedBySource: "user",
  }, client);

  if (evaluation.decision === "blocked") throw badRequest(evaluation.reason);

  if (evaluation.decision === "require_approval") {
    const req = await createApprovalRequest(organizationId, userId, {
      actionType: "learning.apply",
      riskLevel: evaluation.riskLevel,
      title: `Approve learning update: ${item.title}`,
      reason: evaluation.reason,
      resourceType: "knowledge_item",
      resourceId: item.id,
      payload: { knowledgeItemId: item.id, itemType: item.item_type, title: item.title, contentPreview: String(item.content || "").slice(0, 500) },
      requestedBySource: "user",
    }, client);
    await client.query(`UPDATE knowledge_items SET status='proposed', approval_request_id=$2, updated_at=now() WHERE id=$1`, [item.id, req.id]);
    return { approval: req, executed: false };
  }

  // Auto-allowed by policy (uncommon, but respected): apply immediately
  await applyKnowledgeItemTx(client, organizationId, userId, item.id, userId);
  const updated = await client.query(`SELECT * FROM knowledge_items WHERE id=$1`, [item.id]);
  return { approval: null, executed: true, item: mapKnowledge(updated.rows[0]) };
}

export async function createKnowledgeItem(organizationId: string, userId: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO knowledge_items (organization_id, item_type, title, content, status, source, source_feedback_id, proposed_by_user_id, metadata)
       VALUES ($1,$2,$3,$4,'proposed',$5,$6,$7,$8::jsonb) RETURNING *`,
      [organizationId, input.itemType, input.title, input.content, input.source ?? "manual", input.sourceFeedbackId ?? null, userId, JSON.stringify(input.metadata ?? {})],
    );
    const item = rows[0];
    await recordAudit({ organizationId, actorUserId: userId, action: "learning.knowledge_proposed", resourceType: "knowledge_item", resourceId: item.id, metadata: { itemType: item.item_type, source: item.source } }, client);

    if (input.requestApproval) {
      const res = await requestApprovalForKnowledge(client, organizationId, userId, item);
      const refreshed = await client.query(`SELECT * FROM knowledge_items WHERE id=$1`, [item.id]);
      return { item: mapKnowledge(refreshed.rows[0]), ...res };
    }
    return { item: mapKnowledge(item), approval: null, executed: false };
  });
}

export async function requestKnowledgeApproval(organizationId: string, userId: string, id: string, reason?: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM knowledge_items WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Knowledge item not found");
    const item = cur.rows[0];
    if (item.status === "active") throw badRequest("Knowledge item is already active");
    if (item.status === "archived") throw badRequest("Archived knowledge item cannot be approved");
    const res = await requestApprovalForKnowledge(client, organizationId, userId, item, reason);
    const refreshed = await client.query(`SELECT * FROM knowledge_items WHERE id=$1`, [id]);
    return { item: mapKnowledge(refreshed.rows[0]), ...res };
  });
}

async function applyKnowledgeItemTx(client: pg.PoolClient, organizationId: string, actorUserId: string | null, id: string, approvedByUserId: string | null) {
  const cur = await client.query(`SELECT * FROM knowledge_items WHERE id=$1 FOR UPDATE`, [id]);
  if (!cur.rows[0]) throw notFound("Knowledge item not found");
  const item = cur.rows[0];
  if (item.status === "archived" || item.status === "rejected") throw badRequest(`Cannot apply a ${item.status} knowledge item`);
  await client.query(
    `UPDATE knowledge_items SET status='active', approved_by_user_id=COALESCE($2, approved_by_user_id), applied_by_user_id=$3, applied_at=now(), updated_at=now() WHERE id=$1`,
    [id, approvedByUserId, actorUserId],
  );
  if (item.source_feedback_id) {
    await client.query(`UPDATE learning_feedback SET status='proposed' WHERE id=$1`, [item.source_feedback_id]);
  }
  await recordAudit({ organizationId, actorUserId, action: "learning.knowledge_applied", resourceType: "knowledge_item", resourceId: id, metadata: { itemType: item.item_type, title: item.title } }, client);
}

export async function executeApprovedKnowledgeApplication(organizationId: string, userId: string, payload: any) {
  const knowledgeItemId = payload?.knowledgeItemId;
  if (!knowledgeItemId) throw badRequest("Approval payload missing knowledgeItemId");
  return withTenantTransaction(organizationId, userId, async (client) => {
    await applyKnowledgeItemTx(client, organizationId, userId, knowledgeItemId, userId);
    const { rows } = await client.query(`SELECT * FROM knowledge_items WHERE id=$1`, [knowledgeItemId]);
    return { item: mapKnowledge(rows[0]), applied: true };
  });
}

export async function archiveKnowledgeItem(organizationId: string, userId: string, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`UPDATE knowledge_items SET status='archived', updated_at=now() WHERE id=$1 RETURNING *`, [id]);
    if (!rows[0]) throw notFound("Knowledge item not found");
    await recordAudit({ organizationId, actorUserId: userId, action: "learning.knowledge_archived", resourceType: "knowledge_item", resourceId: id }, client);
    return mapKnowledge(rows[0]);
  });
}

export async function rejectKnowledgeItem(organizationId: string, userId: string, id: string, reason?: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`UPDATE knowledge_items SET status='rejected', rejected_reason=$2, updated_at=now() WHERE id=$1 RETURNING *`, [id, reason ?? null]);
    if (!rows[0]) throw notFound("Knowledge item not found");
    await recordAudit({ organizationId, actorUserId: userId, action: "learning.knowledge_rejected", resourceType: "knowledge_item", resourceId: id, metadata: { reason: reason ?? null } }, client);
    return mapKnowledge(rows[0]);
  });
}

/** Returns active, governed learnings to inject into AI/assist context (kept compact, tenant-scoped). */
export async function getActiveLearnedKnowledgeContext(client: pg.PoolClient, organizationId: string, maxChars = 3000): Promise<string | null> {
  try {
    const { rows } = await client.query(
      `SELECT item_type, title, content FROM knowledge_items
       WHERE organization_id = $1 AND status = 'active' ORDER BY updated_at DESC, created_at DESC LIMIT 20`,
      [organizationId],
    );
    if (!rows.length) return null;
    const header = "Governed learnings (approved, from real work):";
    const lines: string[] = [header];
    let used = header.length;
    for (const r of rows) {
      const block = `- [${String(r.item_type).toUpperCase()}] ${r.title}: ${String(r.content).replace(/\s+/g, " ").trim()}`;
      if (used + block.length + 1 > maxChars) break;
      lines.push(block);
      used += block.length + 1;
    }
    return lines.length > 1 ? lines.join("\n") : null;
  } catch {
    // table may not exist in older envs; fail safe
    return null;
  }
}
