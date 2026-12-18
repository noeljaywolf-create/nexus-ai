import type { LlmAdapter } from "./types.js";
import { anthropicAdapter } from "./anthropic.js";
import { geminiAdapter } from "./gemini.js";
import { ollamaAdapter } from "./ollama.js";
import { openAiAdapter } from "./openai.js";
import { adapterKindFor, chatProviderIds, PROVIDER_CATALOGUE } from "../../../config/provider-catalogue.js";

/**
 * Provider registry, driven by the provider catalogue
 * (src/config/provider-catalogue.ts). Adapters are keyed by wire kind:
 * several catalogue providers (openai, groq, openrouter,
 * openai_compatible) share the OpenAI-compatible adapter. Adding a
 * catalogue provider needs no registry change unless it needs a new kind.
 */
export const LLM_PROVIDERS = [...chatProviderIds()] as string[];

export type LlmProviderName = string;

const ADAPTERS_BY_KIND: Record<string, LlmAdapter> = {
  openai: openAiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
  ollama: ollamaAdapter,
};

export function getLlmAdapter(provider: string): LlmAdapter {
  const kind = adapterKindFor(provider);
  const adapter = ADAPTERS_BY_KIND[kind];
  if (!adapter) {
    throw new Error(`Unsupported LLM provider: ${provider}`);
  }
  return adapter;
}

export { PROVIDER_CATALOGUE };
