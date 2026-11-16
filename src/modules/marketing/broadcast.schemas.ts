import { z } from "zod";
import { templateSchema } from "../whatsapp/whatsapp.schemas.js";

export const broadcastSegmentSchema = z.object({
  scope: z.enum(["all_contacts", "campaign_leads", "tags"]).default("all_contacts"),
  campaignId: z.string().uuid().optional(),
  tags: z.array(z.string().min(1).max(40)).max(20).optional(),
  consent: z.enum(["opted_in", "any_non_opted_out"]).default("opted_in"),
  limit: z.number().int().min(1).max(5000).default(500),
});

export const campaignBroadcastSchema = z.object({
  channel: z.enum(["whatsapp"]).default("whatsapp"),
  whatsappAccountId: z.string().uuid().optional(),
  template: templateSchema,
  segment: broadcastSegmentSchema.optional(),
  dryRun: z.boolean().default(false),
  throttlePerMinute: z.number().int().min(1).max(1000).optional(),
  reason: z.string().max(500).optional(),
  scheduleOnApprove: z.boolean().optional(), // scaffold flag: recorded in preview/payload for future scheduler
});