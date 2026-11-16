import { z } from "zod";

export const attentionQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export type AttentionQuery = z.infer<typeof attentionQuerySchema>;
