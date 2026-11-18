import { withTenantTransaction } from "../../../db.js";
import { badRequest, notFound } from "../../../errors.js";
import { recordAudit } from "../../audit/audit.service.js";

function map(row: any) {
  return {
    id: row.id,
    name: row.name,
    languageCode: row.language_code,
    category: row.category ?? null,
    status: row.status,
    bodyPreview: row.body_preview ?? null,
    components: row.components ?? [],
    notes: row.notes ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listWhatsappTemplates(organizationId: string, userId: string | null, opts: { status?: string; search?: string; limit?: number } = {}) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: any[] = [];
    const wheres: string[] = [];
    if (opts.status) { params.push(opts.status); wheres.push(`status = $${params.length}`); }
    if (opts.search) { params.push(`%${opts.search}%`); wheres.push(`(name ILIKE $${params.length} OR COALESCE(body_preview,'') ILIKE $${params.length})`); }
    const where = wheres.length ? `WHERE ${wheres.join(" AND ")}` : "";
    const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
    params.push(limit);
    const { rows } = await client.query(`SELECT * FROM whatsapp_templates ${where} ORDER BY updated_at DESC, created_at DESC LIMIT $${params.length}`, params);
    return { items: rows.map(map) };
  });
}

export async function createWhatsappTemplate(organizationId: string, userId: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    try {
      const { rows } = await client.query(
        `INSERT INTO whatsapp_templates (organization_id, name, language_code, category, status, body_preview, components, notes, created_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
         RETURNING *`,
        [organizationId, input.name, input.languageCode || "en_US", input.category ?? null, input.status || "unknown", input.bodyPreview ?? null, JSON.stringify(input.components ?? []), input.notes ?? null, userId],
      );
      await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.template_saved", resourceType: "whatsapp_template", resourceId: rows[0].id, metadata: { name: rows[0].name, languageCode: rows[0].language_code } }, client);
      return map(rows[0]);
    } catch (e: any) {
      if (e?.code === "23505") throw badRequest("A template with this name and language already exists");
      throw e;
    }
  });
}

export async function updateWhatsappTemplate(organizationId: string, userId: string, id: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const cur = await client.query(`SELECT * FROM whatsapp_templates WHERE id=$1`, [id]);
    if (!cur.rows[0]) throw notFound("Template not found");
    const prev = cur.rows[0];
    const name = input.name ?? prev.name;
    const languageCode = input.languageCode ?? prev.language_code;
    const category = input.category !== undefined ? input.category : prev.category;
    const status = input.status ?? prev.status;
    const bodyPreview = input.bodyPreview !== undefined ? input.bodyPreview : prev.body_preview;
    const components = input.components !== undefined ? input.components : prev.components;
    const notes = input.notes !== undefined ? input.notes : prev.notes;
    try {
      const { rows } = await client.query(
        `UPDATE whatsapp_templates SET name=$2, language_code=$3, category=$4, status=$5, body_preview=$6, components=$7::jsonb, notes=$8, updated_at=now() WHERE id=$1 RETURNING *`,
        [id, name, languageCode, category, status, bodyPreview, JSON.stringify(components ?? []), notes],
      );
      await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.template_updated", resourceType: "whatsapp_template", resourceId: id }, client);
      return map(rows[0]);
    } catch (e: any) {
      if (e?.code === "23505") throw badRequest("A template with this name and language already exists");
      throw e;
    }
  });
}

export async function deleteWhatsappTemplate(organizationId: string, userId: string, id: string) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`DELETE FROM whatsapp_templates WHERE id=$1 RETURNING id, name, language_code`, [id]);
    if (!rows[0]) throw notFound("Template not found");
    await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.template_deleted", resourceType: "whatsapp_template", resourceId: id, metadata: { name: rows[0].name } }, client);
    return { deleted: true };
  });
}
