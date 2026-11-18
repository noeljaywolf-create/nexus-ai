import { z } from "zod";

export const listWhatsappTemplatesQuerySchema = z.object({
  status: z.string().trim().max(30).optional(),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const createWhatsappTemplateSchema = z.object({
  name: z.string().trim().min(1).max(512).regex(/^[a-z0-9_]+$/, "Template name should use lowercase letters, numbers, and underscores (as in Meta)"),
  languageCode: z.string().trim().min(2).max(20).default("en_US"),
  category: z.string().trim().max(50).optional().nullable(),
  status: z.enum(["unknown", "approved", "pending", "rejected"]).default("unknown"),
  bodyPreview: z.string().trim().max(2000).optional().nullable(),
  components: z.array(z.record(z.string(), z.unknown())).max(50).default([]),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const updateWhatsappTemplateSchema = createWhatsappTemplateSchema.partial();
