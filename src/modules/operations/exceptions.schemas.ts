import { z } from "zod";

export const exceptionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  signal: z.enum(["waiting_customer", "human_handoff", "delivery_unknown", "delivery_failed", "unassigned", "inactive"]).optional(),
  priority: z.enum(["high", "medium", "low"]).optional(),
  owner: z.enum(["all", "mine", "unassigned"]).optional(),
});

export type ExceptionsQuery = z.infer<typeof exceptionsQuerySchema>;
