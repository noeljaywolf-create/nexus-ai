import { z } from "zod";
import { API_KEY_SCOPES } from "./scopes.js";

export const createApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1).max(API_KEY_SCOPES.length),
  expiresAt: z.iso.datetime({ offset: true }).refine(
    (value) => Date.parse(value) > Date.now(), "Expiry must be in the future",
  ).nullable().optional(),
});

export type CreateApiKeyInput = z.infer<typeof createApiKeySchema>;

export const rotateApiKeySchema = createApiKeySchema.pick({ expiresAt: true });
