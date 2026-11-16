import { z } from "zod";

export const CAMPAIGN_STATUSES = [
  "draft",
  "active",
  "paused",
  "completed",
] as const;

export const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(200),
  goal: z.string().max(2000).nullable().optional(),
  /** Stable key used to attribute WhatsApp referrals / external traffic. */
  externalRef: z.string().trim().min(1).max(200).nullable().optional(),
  budgetCents: z.number().int().min(0).max(2_000_000_000).nullable().optional(),
  startsAt: z.iso.datetime().nullable().optional(),
  endsAt: z.iso.datetime().nullable().optional(),
  status: z.enum(CAMPAIGN_STATUSES).optional(),
});

export const updateCampaignSchema = createCampaignSchema.partial();

export const listCampaignsQuerySchema = z.object({
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  search: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const listLeadsQuerySchema = z.object({
  status: z
    .enum(["new", "contacted", "qualified", "handoff", "converted", "lost"])
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const insightsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(30),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type InsightsQuery = z.infer<typeof insightsQuerySchema>;

export type CreateCampaignInput = z.infer<typeof createCampaignSchema>;
export type UpdateCampaignInput = z.infer<typeof updateCampaignSchema>;
export type ListCampaignsQuery = z.infer<typeof listCampaignsQuerySchema>;
export type ListLeadsQuery = z.infer<typeof listLeadsQuerySchema>;
