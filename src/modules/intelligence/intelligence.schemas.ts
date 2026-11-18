import { z } from "zod";

export const createIntelItemSchema = z.object({
  kind: z.enum(["review", "competitor", "price", "promo", "trend", "note"]).default("note"),
  subject: z.string().max(200).optional().nullable(),
  title: z.string().max(200).optional().nullable(),
  content: z.string().min(1).max(10000),
  sourceType: z.enum(["manual", "url", "import", "document"]).default("manual"),
  sourceUrl: z.string().url().max(2000).optional().nullable(),
  sentiment: z.enum(["positive", "neutral", "negative", "mixed"]).optional().nullable(),
  tags: z.array(z.string().max(40)).max(20).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  capturedAt: z.string().datetime().optional().nullable(),
});

export const listIntelQuerySchema = z.object({
  kind: z.string().max(40).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
