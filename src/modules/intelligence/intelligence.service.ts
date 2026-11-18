import { withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";

function map(r: any) {
  return {
    id: r.id,
    kind: r.kind,
    subject: r.subject ?? null,
    title: r.title ?? null,
    content: r.content,
    sourceType: r.source_type,
    sourceUrl: r.source_url ?? null,
    sentiment: r.sentiment ?? null,
    tags: r.tags ?? [],
    metadata: r.metadata ?? {},
    capturedAt: r.captured_at ? r.captured_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

export async function listIntelItems(organizationId: string, userId: string | null, q: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: any[] = [];
    let where = "";
    if (q.kind) { params.push(q.kind); where = `WHERE kind = $${params.length}`; }
    const count = await client.query(`SELECT count(*)::int AS total FROM market_intel_items ${where}`, params);
    params.push(q.limit ?? 50, q.offset ?? 0);
    const { rows } = await client.query(`SELECT * FROM market_intel_items ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows.map(map), total: count.rows[0].total as number };
  });
}

export async function createIntelItem(organizationId: string, userId: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO market_intel_items
        (organization_id, kind, subject, title, content, source_type, source_url, sentiment, tags, metadata, captured_at, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::text[],$10::jsonb,$11,$12)
       RETURNING *`,
      [organizationId, input.kind || "note", input.subject ?? null, input.title ?? null, input.content, input.sourceType || "manual", input.sourceUrl ?? null, input.sentiment ?? null, input.tags ?? [], JSON.stringify(input.metadata ?? {}), input.capturedAt ? new Date(input.capturedAt) : null, userId],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "intelligence.item_created", resourceType: "market_intel_item", resourceId: rows[0].id, metadata: { kind: rows[0].kind, sourceType: rows[0].source_type } }, client);
    return map(rows[0]);
  });
}

export async function deleteIntelItem(organizationId: string, userId: string, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`DELETE FROM market_intel_items WHERE id=$1 RETURNING id`, [id]);
    if (!rows[0]) throw notFound("Intelligence item not found");
    await recordAudit({ organizationId, actorUserId: userId, action: "intelligence.item_deleted", resourceType: "market_intel_item", resourceId: id }, client);
    return { deleted: true };
  });
}
