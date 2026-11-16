import { z } from "zod";

export const createContentSchema = z.object({
  title: z.string().max(200).optional(),
  channel: z.string().min(1).max(50),
  body: z.string().max(10000).optional(),
  media: z.array(z.record(z.string(), z.unknown())).default([]),
  target: z.record(z.string(), z.unknown()).default({}),
  scheduledAt: z.string().datetime().optional().nullable(),
  aiGenerated: z.boolean().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const generateContentSchema = z.object({
  channel: z.string().min(1).max(50),
  topic: z.string().min(1).max(500),
  offer: z.string().max(500).optional(),
  audience: z.string().max(300).optional(),
  tone: z.string().max(100).optional(),
  variants: z.number().int().min(1).max(5).default(1),
  campaignId: z.string().uuid().optional(),
  estimatedCostCents: z.number().int().min(0).max(100000000).optional(),
});

export const generateImageSchema = z.object({
  channel: z.string().min(1).max(50),
  prompt: z.string().min(1).max(2000),
  title: z.string().max(200).optional(),
  size: z.string().max(50).default("1024x1024"),
  campaignId: z.string().uuid().optional(),
  estimatedCostCents: z.number().int().min(0).max(100000000).optional(),
});

export const generateVideoSchema = z.object({
  channel: z.string().min(1).max(50),
  prompt: z.string().min(1).max(4000),
  title: z.string().max(200).optional(),
  durationSeconds: z.number().int().min(2).max(30).optional(),
  aspectRatio: z.string().max(20).optional(),
  imageUrl: z.string().max(4000000).optional(), // data url or https url for image-to-video
  campaignId: z.string().uuid().optional(),
  estimatedCostCents: z.number().int().min(0).max(100000000).optional(),
});

export const publishContentSchema = z.object({
  mode: z.enum(["publish_now", "schedule"]).default("publish_now"),
  scheduledAt: z.string().datetime().optional(),
});
