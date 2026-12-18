import type pg from "pg";
import { createHash } from "node:crypto";
import { withTenantTransaction } from "../../db.js";
import { badRequest, conflict, forbidden, notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import type { CreateOrderInput, ListOrdersQuery, UpdateOrderInput } from "./orders.schemas.js";
import { agentIdForConversationAccess } from "../whatsapp/conversation-authorization.js";
import { emitDomainEvent } from "../../events/domain-events.js";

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
  const { _coreJourney: _internal, ...publicMetadata } = (row.metadata as Record<string, unknown> | null) ?? {};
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
    metadata: publicMetadata,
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

async function resolveAttribution(client: pg.PoolClient, organizationId: string, input: CreateOrderInput) {
  let contactId = input.contactId ?? null;
  let campaignId = input.campaignId ?? null;
  let conversationId = input.conversationId ?? null;
  let leadId = input.leadId ?? null;
  if (leadId) {
    const { rows } = await client.query("SELECT contact_id, campaign_id, conversation_id FROM campaign_leads WHERE id = $1 AND organization_id = $2", [leadId, organizationId]);
    if (!rows[0]) throw notFound("Lead not found");
    if ((contactId && contactId !== rows[0].contact_id) || (campaignId && campaignId !== rows[0].campaign_id) || (conversationId && rows[0].conversation_id && conversationId !== rows[0].conversation_id)) throw badRequest("Order relationships do not match");
    contactId = contactId ?? (rows[0].contact_id as string);
    campaignId = campaignId ?? (rows[0].campaign_id as string);
    conversationId = conversationId ?? (rows[0].conversation_id as string | null);
  }
  if (conversationId) {
    const { rows } = await client.query("SELECT contact_id, campaign_id FROM conversations WHERE id = $1 AND organization_id = $2", [conversationId, organizationId]);
    if (!rows[0]) throw notFound("Conversation not found");
    if ((contactId && contactId !== rows[0].contact_id) || (campaignId && campaignId !== rows[0].campaign_id)) throw badRequest("Order relationships do not match");
    contactId = rows[0].contact_id as string;
    campaignId = rows[0].campaign_id as string | null;
  }
  if (contactId) {
    const { rows } = await client.query("SELECT id FROM contacts WHERE id = $1 AND organization_id = $2", [contactId, organizationId]);
    if (!rows[0]) throw notFound("Contact not found");
  }
  if (campaignId) {
    const { rows } = await client.query("SELECT id FROM campaigns WHERE id = $1 AND organization_id = $2", [campaignId, organizationId]);
    if (!rows[0]) throw notFound("Campaign not found");
  }
  return { contactId, campaignId, conversationId, leadId };
}

type InventoryDebit = { inventoryItemId: string | null; quantity: number };
interface OrderPolicy {
  adjustInventory?: boolean;
  inventoryDebits?: InventoryDebit[];
  requestId?: string | null;
  fingerprint?: string;
}

async function applyInventoryDelta(client: pg.PoolClient, items: InventoryDebit[], sign: -1 | 1, restoreRecorded = false): Promise<InventoryDebit[]> {
  const applied: InventoryDebit[] = [];
  for (const item of [...items].sort((a, b) => (a.inventoryItemId ?? "").localeCompare(b.inventoryItemId ?? ""))) {
    if (!item.inventoryItemId) continue;
    const { rows } = await client.query(
      `UPDATE inventory_items
       SET stock_quantity = stock_quantity + $2, updated_at = now()
       WHERE id = $1 AND (track_stock = true OR $3::boolean)
       RETURNING id, stock_quantity`,
      [item.inventoryItemId, sign * item.quantity, restoreRecorded],
    );
    if (rows[0] && Number(rows[0].stock_quantity) < 0) {
      throw badRequest("Insufficient tracked inventory for this order", "INVENTORY_INSUFFICIENT");
    }
    if (rows[0]) applied.push(item);
  }
  return applied;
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

export async function createOrder(organizationId: string, userId: string | null, input: CreateOrderInput, idempotencyKey?: string): Promise<OrderDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    if (input.metadata && "_coreJourney" in input.metadata) throw badRequest("Reserved order metadata field");
    const key = idempotencyKey?.trim();
    if (key && key.length > 200) throw badRequest("Invalid idempotency key");
    const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    const requestId = key ? createHash("sha256").update(`${userId ?? "system"}:${key}`).digest("hex") : null;
    if (requestId) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`order:${organizationId}:${requestId}`]);
      const existing = await client.query("SELECT * FROM orders WHERE organization_id=$1 AND metadata->'_coreJourney'->>'requestId'=$2", [organizationId, requestId]);
      if (existing.rows[0]) {
        if (existing.rows[0].metadata._coreJourney.fingerprint !== fingerprint) throw conflict("Idempotency key has already been used for a different request");
        return toOrderDto(existing.rows[0], await loadItems(client, existing.rows[0].id));
      }
    }
    const attr = await resolveAttribution(client, organizationId, input);
    // Defense-in-depth: route RBAC gates order:create/order:update, but service enforces agent scoping too.
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    if (agentId) {
      if (!attr.conversationId) {
        throw forbidden("Agents can only create orders linked to assigned conversations");
      }
      const { rows: convRows } = await client.query(
        "SELECT id FROM conversations WHERE id = $1 AND organization_id = $2 AND assigned_user_id = $3",
        [attr.conversationId, organizationId, agentId],
      );
      if (!convRows[0]) throw notFound("Conversation not found");
    }
    const items: Array<{ inventoryItemId: string | null; name: string; sku: string | null; quantity: number; unitPriceCents: number; lineTotalCents: number; metadata: Record<string, unknown> }> = [];
    for (const item of input.items) {
      let name = item.name;
      let sku = item.sku ?? null;
      let unitPriceCents = item.unitPriceCents;
      if (item.inventoryItemId) {
        const { rows } = await client.query("SELECT name, sku, unit_price_cents FROM inventory_items WHERE id = $1 AND organization_id = $2", [item.inventoryItemId, organizationId]);
        if (!rows[0]) throw notFound("Inventory item not found");
        name = name ?? (rows[0].name as string);
        sku = sku ?? (rows[0].sku as string | null);
        unitPriceCents = unitPriceCents ?? Number(rows[0].unit_price_cents ?? 0);
      }
      if (!name || unitPriceCents === undefined) throw badRequest("Order item requires name and unitPriceCents when inventoryItemId is not provided");
      items.push({ inventoryItemId: item.inventoryItemId ?? null, name, sku, quantity: item.quantity, unitPriceCents, lineTotalCents: unitPriceCents * item.quantity, metadata: item.metadata ?? {} });
    }
    const subtotalCents = items.reduce((s, i) => s + i.lineTotalCents, 0);
    if (!Number.isSafeInteger(subtotalCents) || subtotalCents > 2_000_000_000) throw badRequest("Order total exceeds the supported amount");
    const placedAt = isRevenueStatus(input.status) ? new Date() : null;
    try {
      const { rows } = await client.query(
        `INSERT INTO orders (organization_id, contact_id, campaign_id, conversation_id, lead_id, status, currency, subtotal_cents, total_cents, external_id, notes, metadata, placed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12) RETURNING *`,
        [organizationId, attr.contactId, attr.campaignId, attr.conversationId, attr.leadId, input.status, input.currency, subtotalCents, input.externalId ?? null, input.notes ?? null, JSON.stringify({ ...input.metadata, _coreJourney: { adjustInventory: input.adjustInventory, inventoryDebits: [], requestId, fingerprint } }), placedAt],
      );
      const order = rows[0] as Record<string, unknown>;
      for (const item of items) {
        await client.query(
          `INSERT INTO order_items (organization_id, order_id, inventory_item_id, name, sku, quantity, unit_price_cents, line_total_cents, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [organizationId, order.id, item.inventoryItemId, item.name, item.sku, item.quantity, item.unitPriceCents, item.lineTotalCents, JSON.stringify(item.metadata)],
        );
      }
      if (input.adjustInventory && isRevenueStatus(input.status)) {
        const debits = await applyInventoryDelta(client, items, -1);
        const metadata = order.metadata as Record<string, unknown>;
        (metadata._coreJourney as OrderPolicy).inventoryDebits = debits;
        await client.query("UPDATE orders SET metadata=$2 WHERE id=$1", [order.id, JSON.stringify(metadata)]);
      }
      if (isRevenueStatus(input.status)) await attributeRevenue(client, organizationId, order.id as string, attr.campaignId, attr.contactId, attr.leadId, subtotalCents, input.externalId ?? null);
      await recordAudit({ organizationId, actorUserId: userId, action: "order.created", resourceType: "order", resourceId: order.id as string, metadata: { status: input.status, totalCents: subtotalCents } }, client);
      // Domain event in the same transaction: it exists iff the order committed.
      await emitDomainEvent(client, { organizationId, eventType: "order.created", aggregateType: "order", aggregateId: order.id as string, actorUserId: userId, payload: { status: input.status, totalCents: subtotalCents, currency: order.currency ?? null, campaignId: attr.campaignId ?? null } });
      return toOrderDto(order, await loadItems(client, order.id as string));
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw conflict("An order with this external ID already exists");
      throw error;
    }
  });
}

export async function listOrders(organizationId: string, userId: string | null, query: ListOrdersQuery): Promise<{ orders: OrderDto[]; total: number }> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const params: unknown[] = [organizationId];
    const conditions: string[] = ["o.organization_id = $1"];
    if (agentId) {
      params.push(agentId);
      // Standalone orders remain visible; linked orders require an assigned conversation.
      conditions.push(`(o.conversation_id IS NULL OR EXISTS (
        SELECT 1 FROM conversations c WHERE c.id = o.conversation_id
          AND c.organization_id = o.organization_id AND c.assigned_user_id = $${params.length}))`);
    }
    if (query.status) { params.push(query.status); conditions.push(`o.status = $${params.length}`); }
    if (query.contactId) { params.push(query.contactId); conditions.push(`o.contact_id = $${params.length}`); }
    if (query.campaignId) { params.push(query.campaignId); conditions.push(`o.campaign_id = $${params.length}`); }
    if (query.conversationId) { params.push(query.conversationId); conditions.push(`o.conversation_id = $${params.length}`); }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const count = await client.query(`SELECT count(*)::int AS total FROM orders o ${where}`, params);
    params.push(query.limit, query.offset);
    const { rows } = await client.query(`SELECT o.* FROM orders o ${where} ORDER BY o.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
    const orders = [];
    for (const row of rows) orders.push(toOrderDto(row as Record<string, unknown>, await loadItems(client, row.id as string)));
    return { orders, total: count.rows[0].total as number };
  });
}

export async function getOrder(organizationId: string, userId: string | null, id: string): Promise<OrderDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    const { rows } = await client.query(
      `SELECT o.* FROM orders o WHERE o.id = $1 AND o.organization_id = $2 ${agentId ? `AND (o.conversation_id IS NULL OR EXISTS (
        SELECT 1 FROM conversations c WHERE c.id = o.conversation_id
          AND c.organization_id = o.organization_id AND c.assigned_user_id = $3))` : ""}`,
      agentId ? [id, organizationId, agentId] : [id, organizationId],
    );
    if (!rows[0]) throw notFound("Order not found");
    return toOrderDto(rows[0] as Record<string, unknown>, await loadItems(client, id));
  });
}

export async function updateOrder(organizationId: string, userId: string | null, id: string, input: UpdateOrderInput): Promise<OrderDto> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM orders WHERE id = $1 AND organization_id = $2 FOR UPDATE", [id, organizationId]);
    const current = rows[0] as Record<string, unknown> | undefined;
    if (!current) throw notFound("Order not found");
    // Defense-in-depth: route RBAC gates order:create/order:update, but service enforces agent scoping too.
    const agentId = await agentIdForConversationAccess(client, organizationId, userId);
    if (agentId) {
      const convId = current.conversation_id as string | null;
      if (!convId) {
        throw forbidden("Agents can only update orders linked to assigned conversations");
      }
      const { rows: convRows } = await client.query(
        "SELECT id FROM conversations WHERE id = $1 AND organization_id = $2 AND assigned_user_id = $3",
        [convId, organizationId, agentId],
      );
      if (!convRows[0]) throw notFound("Order not found");
    }
    const items = (await client.query("SELECT inventory_item_id, quantity FROM order_items WHERE order_id = $1", [id])).rows.map((r) => ({ inventoryItemId: r.inventory_item_id as string | null, quantity: Number(r.quantity) }));
    const nextStatus = input.status ?? (current.status as string);
    if (input.metadata && "_coreJourney" in input.metadata) throw badRequest("Reserved order metadata field");
    const wasRevenue = isRevenueStatus(current.status as string);
    const willRevenue = isRevenueStatus(nextStatus);
    if (wasRevenue && !willRevenue && nextStatus !== "cancelled" && nextStatus !== "refunded") throw badRequest("A revenue order must be cancelled or refunded before reopening");
    const savedMetadata = (current.metadata ?? {}) as Record<string, unknown>;
    const policy = savedMetadata._coreJourney as OrderPolicy | undefined;
    const adjustInventory = policy?.adjustInventory ?? true;
    if (input.adjustInventory !== undefined && input.adjustInventory !== adjustInventory) throw badRequest("Inventory adjustment policy cannot change after order creation");
    const nextPolicy: OrderPolicy = { ...policy, adjustInventory };
    if (adjustInventory && !wasRevenue && willRevenue) nextPolicy.inventoryDebits = await applyInventoryDelta(client, items, -1);
    if (adjustInventory && wasRevenue && !willRevenue && (nextStatus === "cancelled" || nextStatus === "refunded")) {
      // Restore only quantities actually deducted, even if stock tracking changed later.
      await applyInventoryDelta(client, policy?.inventoryDebits ?? items, 1, policy?.inventoryDebits !== undefined);
      nextPolicy.inventoryDebits = [];
    }
    if (!wasRevenue && willRevenue) {
      await attributeRevenue(client, organizationId, id, current.campaign_id as string | null, current.contact_id as string | null, current.lead_id as string | null, Number(current.total_cents), current.external_id as string | null);
    }
    if (wasRevenue && !willRevenue && (nextStatus === "cancelled" || nextStatus === "refunded")) {
      await reverseRevenueAttribution(client, organizationId, id, current.campaign_id as string | null, current.contact_id as string | null, Number(current.total_cents));
    }
    const sets = ["status = $2", "updated_at = now()"];
    const params: unknown[] = [id, nextStatus];
    if (input.notes !== undefined) { params.push(input.notes); sets.push(`notes = $${params.length}`); }
    params.push(JSON.stringify({ ...(input.metadata ?? savedMetadata), _coreJourney: nextPolicy })); sets.push(`metadata = $${params.length}`);
    if (!wasRevenue && willRevenue) sets.push("placed_at = COALESCE(placed_at, now())");
    params.push(organizationId);
    const updated = await client.query(`UPDATE orders SET ${sets.join(", ")} WHERE id = $1 AND organization_id = $${params.length} RETURNING *`, params);
    await recordAudit({ organizationId, actorUserId: userId, action: "order.updated", resourceType: "order", resourceId: id, metadata: { from: current.status, to: nextStatus } }, client);
    if (!wasRevenue && willRevenue) {
      await emitDomainEvent(client, { organizationId, eventType: "order.converted", aggregateType: "order", aggregateId: id, actorUserId: userId, payload: { status: nextStatus, totalCents: Number(current.total_cents), currency: current.currency ?? null } });
    } else if (wasRevenue && !willRevenue && (nextStatus === "cancelled" || nextStatus === "refunded")) {
      await emitDomainEvent(client, { organizationId, eventType: "order.refunded", aggregateType: "order", aggregateId: id, actorUserId: userId, payload: { status: nextStatus, totalCents: Number(current.total_cents), currency: current.currency ?? null } });
    }
    return toOrderDto(updated.rows[0] as Record<string, unknown>, await loadItems(client, id));
  });
}
