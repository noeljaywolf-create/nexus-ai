import { z } from "zod";

export const inventoryItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  sku: z.string().trim().min(1).max(100).nullable().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  unitPriceCents: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default("USD"),
  stockQuantity: z.number().int().min(-1_000_000).max(1_000_000).default(0),
  trackStock: z.boolean().default(true),
  status: z.enum(["active", "inactive", "archived"]).default("active"),
  attributes: z.record(z.string(), z.unknown()).optional(),
});

export const updateInventoryItemSchema = inventoryItemSchema.partial();

export const listInventoryQuerySchema = z.object({
  search: z.string().trim().max(200).optional(),
  status: z.enum(["active", "inactive", "archived"]).optional(),
  inStock: z.coerce.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export type InventoryItemInput = z.infer<typeof inventoryItemSchema>;
export type UpdateInventoryItemInput = z.infer<typeof updateInventoryItemSchema>;
export type ListInventoryQuery = z.infer<typeof listInventoryQuerySchema>;
