import { z } from "zod";

export const createAdAccountSchema = z.object({
  provider: z.enum(["meta", "google", "tiktok", "other"]).default("meta"),
  externalId: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
  currency: z.string().max(10).optional(),
  spendCapCents: z.number().int().min(0).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const createAdPlanSchema = z.object({
  adAccountId: z.string().uuid().optional().nullable(),
  provider: z.enum(["meta", "google", "tiktok", "other"]).default("meta"),
  name: z.string().min(1).max(200),
  objective: z.string().max(100).optional(),
  dailyBudgetCents: z.number().int().min(0).optional(),
  lifetimeBudgetCents: z.number().int().min(0).optional(),
  targeting: z.record(z.string(), z.unknown()).default({}),
  creatives: z.array(z.record(z.string(), z.unknown())).default([]),
  schedule: z.record(z.string(), z.unknown()).default({}),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const adActionSchema = z.object({
  action: z.enum(["launch", "pause", "update_budget"]),
  dailyBudgetCents: z.number().int().min(0).optional(),
  lifetimeBudgetCents: z.number().int().min(0).optional(),
  reason: z.string().max(500).optional(),
});