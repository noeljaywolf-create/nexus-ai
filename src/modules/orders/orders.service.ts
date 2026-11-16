import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { badRequest, conflict, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import type { CreateOrderInput, ListOrdersQuery, UpdateOrderInput } from "./orders.schemas.js";

export interface OrderItemDto {
  id: string;
  inventoryItemId: string | null;
  name: string;
  sku: string | null;
  quantity: number;
  unitPriceCents: number;
  lineTotalCents: number;
  metadata: Record<string, unknown>;
}

export interface OrderDto {
  id: string;
  contactId: string | null;
  campaignId: string | null;
  conversationId: string | null;
  leadId: string | null;
  status: string;
  currency: string;
  subtotalCents: number;
  totalCents: number;
  externalId: string | null;
  notes: string | null;
  metadata: Record<string, unknown>;
  placedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: OrderItemDto[];
}

function toItemDto(row: Record<string, unknown>): OrderItemDto {
  return {
    id: row.id as string,
    inventoryItemId: (row.inventory_item_id as string | null) ?? null,
    name: row.name as string,
    sku: (row.sku as string | null) ?? null,
    quantity: Number(row.quantity),
    unitPriceCents: Number(row.unit_price_cents),
    lineTotalCents: Number(row.line_total_cents),
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
  };
}

function toOrderDto(row: Record<string, unknown>, items: OrderItemDto[]): OrderDto {
  return {
    id: row.id as string,
    contactId: (row.contact_id as string | null) ?? null,
    campaignId: (row.campaign_id as string | null) ?? null,
    conversationId: (row.conversation_id as string | null) ?? null,
    leadId: (row.lead_id as string | null) ?? null,
    status: row.status as string,
    currency: row.currency as string,
    subtotalCents: Number(row.subtotal_cents),
    totalCents: Number(row.total_cents),
    externalId: (row.external_id as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown> | null) ?? {},
    placedAt: row.placed_at ? (row.placed_at as Date).toISOString() : null,
    createdAt: (row.created_at as Date).toISOString(),
    updatedAt: (row.updated_at as Date).toISOString(),
    items,
  };
}

async function loadItems(client: pg.PoolClient, orderId: string): Promise<OrderItemDto[]> {
  const { rows } = await client.query("SELECT * FROM order_items WHERE order_id = $1 ORDER BY created_at, id", [orderId]);
  return rows.map(toItemDto);
}

async function resolveAttribution(client: pg.PoolClient, input: CreateOrderInput) {
  let contactId = input.contactId ?? null;
  let campaignId = input.campaignId ?? null;
  let conversationId = input.conversationId ?? null;
  let leadId = input.leadId ?? null;
  if (conversationId) {
    const { rows } = await client.query("SELECT contact_id, campaign_id FROM conversations WHERE id = $1", [conversationId]);
    if (!rows[0]) throw notFound("Conversation not found");
    contactId = contactId ?? (rows[0].contact_id as string);
    campaignId = campaignId ?? (rows[0].campaign_id as string | null);
  }
  if (leadId) {
    const { rows } = await client.query("SELECT contact_id, campaign_id, conversation_id FROM campaign_leads WHERE id = $1", [leadId]);
    if (!rows[0]) throw notFound("Lead not found");
    contactId = contactId ?? (rows[0].contact_id as string);
    campaignId = campaignId ?? (rows[0].campaign_id as string);
    conversationId = conversationId ?? (rows[0].conversation_id as string | null);
  }
  if (contactId) {
    const { rows } = await client.query("SELECT id FROM contacts WHERE id = $1", [contactId]);
    if (!rows[0]) throw notFound("Contact not found");
  }
  if (campaignId) {
    const { rows } = await client.query("SELECT id FROM campaigns WHERE id = $1", [campaignId]);
    if (!rows[0]) throw notFound("Campaign not found");
  }
  return { contactId, campaignId, conversationId, leadId };
}

async function applyInventoryDelta(client: pg.PoolClient, items: Array<{ inventoryItemId: string | null; quantity: number }>, sign: -1 | 1) {
  for (const item of items) {
    if (!item.inventoryItemId) continue;
    const { rows } = await client.query(
      `UPDATE inventory_items
       SET stock_quantity = stock_quantity + $2, updated_at = now()
       WHERE id = $1 AND track_stock = true
       RETURNING id, stock_quantity`,
      [item.inventoryItemId, sign * item.quantity],
    );
    if (rows[0] && Number(rows[0].stock_quantity) < 0) {
      throw badRequest("Insufficient tracked inventory for this order", "INVENTORY_INSUFFICIENT");
    }
  }
}

async function attributeRevenue(client: pg.PoolClient, organizationId: string, orderId: string, campaignId: string | null, contactId: string | null, leadId: string | null, totalCents: number, externalId: string | null) {
  if (!campaignId || totalCents <= 0) return;
  await client.query(
    `INSERT INTO tracking_events (organization_id, campaign_id, contact_id, event_type, external_id, metadata)
     VALUES ($1,$2,$3,'converted',$4,$5)
     ON CONFLICT (organization_id, event_type, external_id) DO NOTHING`,
    [organizationId, campaignId, contactId, `order:${orderId}:revenue`, JSON.stringify({ source: "order", orderId, externalId, valueCents: totalCents })],
  );
  // If previously refunded/reversed, remove reversal when revenue is active again.
  await client.query(
    `DELETE FROM tracking_events
     WHERE organization_id = $1 AND campaign_id = $2 AND event_type = 'refunded' AND external_id = $3`,
    [organizationId, campaignId, `order:${orderId}:refund`],
  );
  if (contactId) {
    if (leadId) {
      await client.query(`UPDATE campaign_leads SET status='converted', updated_at=now() WHERE id=$1`, [leadId]);
    } else {
      await client.query(
        `UPDATE campaign_leads SET status='converted', updated_at=now()
         WHERE campaign_id=$1 AND contact_id=$2`,
        [campaignId, contactId],
      );
    }
  }
}

async function reverseRevenueAttribution(client: pg.PoolClient, organizationId: string, orderId: string, campaignId: string | null, contactId: string | null, totalCents: number) {
  if (!campaignId || totalCents <= 0) return;
  await client.query(
    `INSERT INTO tracking_events (organization_id, campaign_id, contact_id, event_type, external_id, metadata)
     VALUES ($1,$2,$3,'refunded',$4,$5)
     ON CONFLICT (organization_id, event_type, external_id) DO NOTHING`,
    [organizationId, campaignId, contactId, `order:${orderId}:refund`, JSON.stringify({ source: "order", orderId, valueCents: totalCents, reversal: true })],
  );
}

function isRevenueStatus(status: string): boolean { return status === "paid" || status === "fulfilled"; }

export async function createOrder(organizationId: string, userId: string | null, input: CreateOrderInput): Promise<OrderDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const attr = await resolveAttribution(client, input);
    const items: Array<{ inventoryItemId: string | null; name: string; sku: string | null; quantity: number; unitPriceCents: number; lineTotalCents: number; metadata: Record<string, unknown> }> = [];
    for (const item of input.items) {
      let name = item.name;
      let sku = item.sku ?? null;
      let unitPriceCents = item.unitPriceCents;
      if (item.inventoryItemId) {
        const { rows } = await client.query("SELECT name, sku, unit_price_cents FROM inventory_items WHERE id = $1", [item.inventoryItemId]);
        if (!rows[0]) throw notFound("Inventory item not found");
        name = name ?? (rows[0].name as string);
        sku = sku ?? (rows[0].sku as string | null);
        unitPriceCents = unitPriceCents ?? Number(rows[0].unit_price_cents ?? 0);
      }
      if (!name || unitPriceCents === undefined) throw badRequest("Order item requires name and unitPriceCents when inventoryItemId is not provided");
      items.push({ inventoryItemId: item.inventoryItemId ?? null, name, sku, quantity: item.quantity, unitPriceCents, lineTotalCents: unitPriceCents * item.quantity, metadata: item.metadata ?? {} });
    }
    const subtotalCents = items.reduce((s, i) => s + i.lineTotalCents, 0);
    const placedAt = isRevenueStatus(input.status) ? new Date() : null;
    try {
      const { rows } = await client.query(
        `INSERT INTO orders (organization_id, contact_id, campaign_id, conversation_id, lead_id, status, currency, subtotal_cents, total_cents, external_id, notes, metadata, placed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12) RETURNING *`,
        [organizationId, attr.contactId, attr.campaignId, attr.conversationId, attr.leadId, input.status, input.currency, subtotalCents, input.externalId ?? null, input.notes ?? null, JSON.stringify(input.metadata ?? {}), placedAt],
      );
      const order = rows[0] as Record<string, unknown>;
      for (const item of items) {
        await client.query(
          `INSERT INTO order_items (organization_id, order_id, inventory_item_id, name, sku, quantity, unit_price_cents, line_total_cents, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [organizationId, order.id, item.inventoryItemId, item.name, item.sku, item.quantity, item.unitPriceCents, item.lineTotalCents, JSON.stringify(item.metadata)],
        );
      }
      if (input.adjustInventory && isRevenueStatus(input.status)) await applyInventoryDelta(client, items, -1);
      if (isRevenueStatus(input.status)) await attributeRevenue(client, organizationId, order.id as string, attr.campaignId, attr.contactId, attr.leadId, subtotalCents, input.externalId ?? null);
      await recordAudit({ organizationId, actorUserId: userId, action: "order.created", resourceType: "order", resourceId: order.id as string, metadata: { status: input.status, totalCents: subtotalCents } }, client);
      return toOrderDto(order, await loadItems(client, order.id as string));
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw conflict("An order with this external ID already exists");
      throw error;
    }
  });
}

export async function listOrders(organizationId: string, userId: string | null, query: ListOrdersQuery): Promise<{ orders: OrderDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const params: unknown[] = [];
    const conditions: string[] = [];
    if (query.status) { params.push(query.status); conditions.push(`status = $${params.length}`); }
    if (query.contactId) { params.push(query.contactId); conditions.push(`contact_id = $${params.length}`); }
    if (query.campaignId) { params.push(query.campaignId); conditions.push(`campaign_id = $${params.length}`); }
    if (query.conversationId) { params.push(query.conversationId); conditions.push(`conversation_id = $${params.length}`); }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM orders ${where}`, params);
    params.push(query.limit, query.offset);
    const { rows } = await client.query(`SELECT * FROM orders ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const orders = [];
    for (const row of rows) orders.push(toOrderDto(row as Record<string, unknown>, await loadItems(client, row.id as string)));
    return { orders, total: count.rows[0].total as number };
  });
}

export async function getOrder(organizationId: string, userId: string | null, id: string): Promise<OrderDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM orders WHERE id = $1", [id]);
    if (!rows[0]) throw notFound("Order not found");
    return toOrderDto(rows[0] as Record<string, unknown>, await loadItems(client, id));
  });
}

export async function updateOrder(organizationId: string, userId: string | null, id: string, input: UpdateOrderInput): Promise<OrderDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM orders WHERE id = $1 FOR UPDATE", [id]);
    const current = rows[0] as Record<string, unknown> | undefined;
    if (!current) throw notFound("Order not found");
    const items = (await client.query("SELECT inventory_item_id, quantity FROM order_items WHERE order_id = $1", [id])).rows.map((r) => ({ inventoryItemId: r.inventory_item_id as string | null, quantity: Number(r.quantity) }));
    const nextStatus = input.status ?? (current.status as string);
    const wasRevenue = isRevenueStatus(current.status as string);
    const willRevenue = isRevenueStatus(nextStatus);
    const adjustInventory = input.adjustInventory ?? true;
    if (adjustInventory && !wasRevenue && willRevenue) await applyInventoryDelta(client, items, -1);
    if (adjustInventory && wasRevenue && !willRevenue && (nextStatus === "cancelled" || nextStatus === "refunded")) await applyInventoryDelta(client, items, 1);
    if (!wasRevenue && willRevenue) {
      await attributeRevenue(client, organizationId, id, current.campaign_id as string | null, current.contact_id as string | null, current.lead_id as string | null, Number(current.total_cents), current.external_id as string | null);
    }
    if (wasRevenue && !willRevenue && (nextStatus === "cancelled" || nextStatus === "refunded")) {
      await reverseRevenueAttribution(client, organizationId, id, current.campaign_id as string | null, current.contact_id as string | null, Number(current.total_cents));
    }
    const sets = ["status = $2", "updated_at = now()"];
    const params: unknown[] = [id, nextStatus];
    if (input.notes !== undefined) { params.push(input.notes); sets.push(`notes = $${params.length}`); }
    if (input.metadata !== undefined) { params.push(JSON.stringify(input.metadata)); sets.push(`metadata = $${params.length}`); }
    if (!wasRevenue && willRevenue) sets.push("placed_at = COALESCE(placed_at, now())");
    const updated = await client.query(`UPDATE orders SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, params);
    await recordAudit({ organizationId, actorUserId: userId, action: "order.updated", resourceType: "order", resourceId: id, metadata: { from: current.status, to: nextStatus } }, client);
    return toOrderDto(updated.rows[0] as Record<string, unknown>, await loadItems(client, id));
  });
}
