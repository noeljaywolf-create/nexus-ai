import { z } from "zod";
import { PROVIDER_CATALOGUE } from "../../config/provider-catalogue.js";

export const capabilityNameSchema = z.enum(["chat", "content_text", "image", "video"]);

/** Every catalogue provider id (chat + media kinds), derived from the single route table. */
export const capabilityProviderSchema = z.enum(
  PROVIDER_CATALOGUE.map((e) => e.id) as [string, ...string[]],
);

/** Legacy chat providers: catalogue entries that can serve chat. */
export const chatProviderSchema = z.enum(
  PROVIDER_CATALOGUE.filter((e) => e.capabilities.includes("chat")).map((e) => e.id) as [string, ...string[]],
);

export const capabilityConfigSchema = z.object({
  provider: capabilityProviderSchema.optional(),
  model: z.string().max(200).nullable().optional(),
  apiKey: z.string().max(1000).optional(),
  clearApiKey: z.boolean().optional(),
  baseUrl: z.string().max(500).nullable().optional(),
  enabled: z.boolean().optional(),
});

export const updateAiConfigSchema = z
  .object({
    // Legacy/global fields (backward compatible) - treated as chat/default
    enabled: z.boolean().optional(),
    autoReply: z.boolean().optional(),
    provider: chatProviderSchema.optional(),
    model: z.string().max(200).nullable().optional(),
    /** Write-only: encrypted at rest, never returned. */
    apiKey: z.string().max(500).optional(),
    clearApiKey: z.boolean().optional(),
    baseUrl: z.string().max(500).nullable().optional(),
    systemPrompt: z.string().max(8000).nullable().optional(),
    knowledge: z.string().max(20000).nullable().optional(),
    temperature: z.number().min(0).max(2).optional(),
    handoffThreshold: z.number().int().min(0).max(100).optional(),
    followupEnabled: z.boolean().optional(),
    followupDelayMinutes: z.number().int().min(5).max(60 * 24 * 30).optional(),
    followupMaxAttempts: z.number().int().min(1).max(10).optional(),
    followupTemplateName: z.string().max(512).nullable().optional(),
    followupTemplateLanguage: z.string().max(20).nullable().optional(),
    followupText: z.string().max(1000).nullable().optional(),
    slaReplyDueMinutes: z.number().int().min(1).max(10080).optional(),
    slaReplyOverdueMinutes: z.number().int().min(1).max(10080).optional(),
    slaHandoffOverdueMinutes: z.number().int().min(1).max(10080).optional(),
    // New: per-capability routing (chat/content_text/image/video)
    capabilities: z.record(capabilityNameSchema, capabilityConfigSchema).optional(),
  })
  .refine((value) => !(value.apiKey && value.clearApiKey), {
    message: "apiKey and clearApiKey cannot be sent together",
    path: ["apiKey"],
  });

export const testAiSchema = z.object({
  message: z.string().min(1).max(2000),
  capability: capabilityNameSchema.optional(),
});

export type UpdateAiConfigInput = z.infer<typeof updateAiConfigSchema>;
export type TestAiInput = z.infer<typeof testAiSchema>;
export type CapabilityName = z.infer<typeof capabilityNameSchema>;
