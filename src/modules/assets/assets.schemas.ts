import { z } from "zod";

export const listAssetsQuerySchema = z.object({
  kind: z.enum(["image", "video", "audio", "file"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const createAssetSchema = z.object({
  name: z.string().max(255).optional().nullable(),
  kind: z.enum(["image", "video", "audio", "file"]).optional(),
  source: z.enum(["upload", "url", "generated", "external"]).optional(),
  url: z.string().min(1).max(4_500_000), // supports https URLs and data URLs for small uploads
  mimeType: z.string().max(200).optional().nullable(),
  sizeBytes: z.number().int().min(0).max(50_000_000).optional().nullable(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
