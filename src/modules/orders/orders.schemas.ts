import { z } from "zod";

export const orderItemInputSchema = z.object({
  inventoryItemId: z.uuid().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  sku: z.string().trim().max(100).nullable().optional(),
  quantity: z.number().int().min(1).max(100000).default(1),
  unitPriceCents: z.number().int().min(0).max(2_000_000_000).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const createOrderSchema = z.object({
  contactId: z.uuid().nullable().optional(),
  campaignId: z.uuid().nullable().optional(),
  conversationId: z.uuid().nullable().optional(),
  leadId: z.uuid().nullable().optional(),
  status: z.enum(["draft","pending","paid","fulfilled","cancelled","refunded"]).default("draft"),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("USD"),
  externalId: z.string().trim().min(1).max(200).nullable().optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  items: z.array(orderItemInputSchema).min(1).max(100),
  adjustInventory: z.boolean().default(true),
});

export const updateOrderSchema = z.object({
  status: z.enum(["draft","pending","paid","fulfilled","cancelled","refunded"]).optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  adjustInventory: z.boolean().optional(),
});

export const listOrdersQuerySchema = z.object({
  status: z.enum(["draft","pending","paid","fulfilled","cancelled","refunded"]).optional(),
  contactId: z.uuid().optional(),
  campaignId: z.uuid().optional(),
  conversationId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type CreateOrderInput = z.infer<typeof createOrderSchema>;
export type UpdateOrderInput = z.infer<typeof updateOrderSchema>;
export type ListOrdersQuery = z.infer<typeof listOrdersQuerySchema>;
