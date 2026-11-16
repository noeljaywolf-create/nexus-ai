import { z } from "zod";

export const createChannelAccountSchema = z.object({
  channel: z.enum(["whatsapp", "messenger", "instagram", "facebook", "email", "sms", "webchat"]),
  name: z.string().max(200).optional(),
  externalId: z.string().min(1).max(200),
  status: z.enum(["active", "inactive", "error", "pending"]).default("active"),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const sendChannelMessageSchema = z.object({
  channel: z.enum(["whatsapp", "messenger", "instagram", "facebook", "email", "sms", "webchat"]),
  channelAccountId: z.string().uuid().optional(),
  to: z.string().min(1).max(300),
  text: z.string().min(1).max(4000),
  contactId: z.string().uuid().optional(),
  conversationId: z.string().uuid().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});