import { withTenantTransaction } from "../../db.js";
import { badRequest, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";

function inferKind(url: string, mimeType?: string | null): "image" | "video" | "audio" | "file" {
  const m = (mimeType || "").toLowerCase();
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  const u = url.toLowerCase();
  if (u.startsWith("data:image/") || /\.(png|jpe?g|gif|webp|svg|bmp|avif)(\?|$)/.test(u)) return "image";
  if (u.startsWith("data:video/") || /\.(mp4|webm|mov|m4v|avi)(\?|$)/.test(u)) return "video";
  if (u.startsWith("data:audio/") || /\.(mp3|wav|ogg|m4a)(\?|$)/.test(u)) return "audio";
  return "file";
}

function map(row: any) {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    source: row.source,
    url: row.url,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes == null ? null : Number(row.size_bytes),
    metadata: row.metadata ?? {},
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listAssets(organizationId: string, userId: string | null, opts: { kind?: string | undefined; limit?: number | undefined } = {}) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: any[] = [];
    let where = "";
    if (opts.kind) { params.push(opts.kind); where = `WHERE kind = $${params.length}`; }
    const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
    params.push(limit);
    const { rows } = await client.query(
      `SELECT * FROM assets ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
      params,
    );
    return { items: rows.map(map) };
  });
}

export async function createAsset(organizationId: string, userId: string, input: any) {
  const url = String(input.url || "").trim();
  if (!url) throw badRequest("Asset URL or file data is required");
  if (!/^https?:\/\//i.test(url) && !/^data:/i.test(url)) {
    throw badRequest("Asset must be an https URL or an uploaded file");
  }
  const kind = input.kind || inferKind(url, input.mimeType);
  const source = input.source || (/^data:/i.test(url) ? "upload" : "url");
  const sizeBytes = input.sizeBytes != null ? Number(input.sizeBytes) : (url.startsWith("data:") ? Math.ceil((url.length * 3) / 4) : null);
  if (sizeBytes != null && sizeBytes > 50_000_000) throw badRequest("File is too large (max 50 MB)");

  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO assets (organization_id, name, kind, source, url, mime_type, size_bytes, metadata, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9) RETURNING *`,
      [organizationId, input.name ?? null, kind, source, url, input.mimeType ?? null, sizeBytes, JSON.stringify(input.metadata ?? {}), userId],
    );
    await recordAudit({ organizationId, actorUserId: userId, action: "asset.created", resourceType: "asset", resourceId: rows[0].id, metadata: { kind, source } }, client);
    return map(rows[0]);
  });
}

export async function deleteAsset(organizationId: string, userId: string, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`DELETE FROM assets WHERE id = $1 RETURNING id`, [id]);
    if (!rows[0]) throw notFound("Asset not found");
    await recordAudit({ organizationId, actorUserId: userId, action: "asset.deleted", resourceType: "asset", resourceId: id }, client);
    return { deleted: true };
  });
}
