import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import type { InventoryItemInput, ListInventoryQuery, UpdateInventoryItemInput } from "./inventory.schemas.js";

export interface InventoryItemDto {
  id: string;
  name: string;
  sku: string | null;
  description: string | null;
  category: string | null;
  unitPriceCents: number | null;
  currency: string;
  stockQuantity: number;
  trackStock: boolean;
  status: string;
  attributes: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

function toDto(row: Record<string, unknown>): InventoryItemDto {
  return {
    id: row.id as string,
    name: row.name as string,
    sku: (row.sku as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    category: (row.category as string | null) ?? null,
    unitPriceCents: row.unit_price_cents == null ? null : Number(row.unit_price_cents),
    currency: row.currency as string,
    stockQuantity: Number(row.stock_quantity),
    trackStock: Boolean(row.track_stock),
    status: row.status as string,
    attributes: (row.attributes as Record<string, unknown> | null) ?? {},
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
  };
}

export async function createInventoryItem(organizationId: string, userId: string, input: InventoryItemInput): Promise<InventoryItemDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    try {
      const { rows } = await client.query(
        `INSERT INTO inventory_items
           (organization_id, name, sku, description, category, unit_price_cents, currency, stock_quantity, track_stock, status, attributes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [organizationId, input.name, input.sku ?? null, input.description ?? null, input.category ?? null,
          input.unitPriceCents ?? null, input.currency, input.stockQuantity, input.trackStock, input.status, JSON.stringify(input.attributes ?? {})],
      );
      const item = toDto(rows[0] as Record<string, unknown>);
      await recordAudit({ organizationId, actorUserId: userId, action: "inventory.created", resourceType: "inventory_item", resourceId: item.id, metadata: { name: item.name, sku: item.sku } }, client);
      return item;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw conflict("An inventory item with this SKU already exists");
      throw error;
    }
  });
}

export async function listInventory(organizationId: string, userId: string | null, query: ListInventoryQuery): Promise<{ items: InventoryItemDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    const clauses: string[] = [];
    if (query.status) { params.push(query.status); clauses.push(`status = $${params.length}`); }
    if (query.inStock !== undefined) {
      clauses.push(query.inStock ? `(NOT track_stock OR stock_quantity > 0)` : `(track_stock AND stock_quantity <= 0)`);
    }
    if (query.search) { params.push(`%${query.search}%`); clauses.push(`(name ILIKE $${params.length} OR sku ILIKE $${params.length} OR COALESCE(description,'') ILIKE $${params.length})`); }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM inventory_items ${where}`, params);
    params.push(query.limit, query.offset);
    const { rows } = await client.query(`SELECT * FROM inventory_items ${where} ORDER BY updated_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    return { items: rows.map(toDto), total: count.rows[0].total as number };
  });
}

export async function getInventoryItem(organizationId: string, userId: string | null, id: string): Promise<InventoryItemDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM inventory_items WHERE id = $1", [id]);
    if (!rows[0]) throw notFound("Inventory item not found");
    return toDto(rows[0] as Record<string, unknown>);
  });
}

export async function updateInventoryItem(organizationId: string, userId: string, id: string, input: UpdateInventoryItemInput): Promise<InventoryItemDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, value: unknown) => { params.push(value); sets.push(`${col} = $${params.length}`); };
    if (input.name !== undefined) add("name", input.name);
    if (input.sku !== undefined) add("sku", input.sku);
    if (input.description !== undefined) add("description", input.description);
    if (input.category !== undefined) add("category", input.category);
    if (input.unitPriceCents !== undefined) add("unit_price_cents", input.unitPriceCents);
    if (input.currency !== undefined) add("currency", input.currency);
    if (input.stockQuantity !== undefined) add("stock_quantity", input.stockQuantity);
    if (input.trackStock !== undefined) add("track_stock", input.trackStock);
    if (input.status !== undefined) add("status", input.status);
    if (input.attributes !== undefined) add("attributes", JSON.stringify(input.attributes));
    if (sets.length === 0) return getInventoryItem(organizationId, userId, id);
    sets.push("updated_at = now()");
    try {
      const { rows } = await client.query(`UPDATE inventory_items SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
      if (!rows[0]) throw notFound("Inventory item not found");
      await recordAudit({ organizationId, actorUserId: userId, action: "inventory.updated", resourceType: "inventory_item", resourceId: id, metadata: { fields: Object.keys(input) } }, client);
      return toDto(rows[0] as Record<string, unknown>);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw conflict("An inventory item with this SKU already exists");
      throw error;
    }
  });
}

export async function deleteInventoryItem(organizationId: string, userId: string, id: string): Promise<void> {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const result = await client.query("DELETE FROM inventory_items WHERE id = $1", [id]);
    if (!result.rowCount) throw notFound("Inventory item not found");
    await recordAudit({ organizationId, actorUserId: userId, action: "inventory.deleted", resourceType: "inventory_item", resourceId: id, metadata: {} }, client);
  });
}

/** Compact summary for AI prompts; tenant-scoped when called with a tenant client. */
export async function getInventoryPromptContext(client: pg.PoolClient, limit = 40): Promise<string | null> {
  const { rows } = await client.query(
    `SELECT name, sku, category, unit_price_cents, currency, stock_quantity, track_stock, status, description
     FROM inventory_items
     WHERE status = 'active'
     ORDER BY updated_at DESC
     LIMIT $1`,
    [limit],
  );
  if (rows.length === 0) return null;
  const lines = rows.map((row) => {
    const price = row.unit_price_cents == null ? "price: n/a" : `price: ${(Number(row.unit_price_cents) / 100).toFixed(2)} ${row.currency}`;
    const availability = row.track_stock ? (Number(row.stock_quantity) > 0 ? `in stock (${row.stock_quantity})` : "out of stock") : "available";
    const sku = row.sku ? ` [SKU ${row.sku}]` : "";
    const category = row.category ? ` (${row.category})` : "";
    const desc = row.description ? ` - ${String(row.description).slice(0, 120)}` : "";
    return `- ${row.name}${sku}${category}: ${price}, ${availability}${desc}`;
  });
  return `Current inventory (active items):\n${lines.join("\n")}\nUse this inventory for availability and pricing. If an item is out of stock or not listed, say so clearly and do not invent stock or prices.`;
}
