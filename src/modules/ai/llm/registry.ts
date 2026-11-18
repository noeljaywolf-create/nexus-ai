import type { LlmAdapter } from "./types.js";
import { anthropicAdapter } from "./anthropic.js";
import { geminiAdapter } from "./gemini.js";
import { ollamaAdapter } from "./ollama.js";
import { openAiAdapter } from "./openai.js";

/**
 * Pluggable provider registry. Adding a provider means adding one adapter
 * file and one entry here; the agent and storage layer never change.
 */
export const LLM_PROVIDERS = [
  "fallback",
  "openai",
  "anthropic",
  "gemini",
  "ollama",
] as const;

export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

const ADAPTERS: Record<string, LlmAdapter> = {
  openai: openAiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
  ollama: ollamaAdapter,
};

export function getLlmAdapter(provider: string): LlmAdapter {
  const adapter = ADAPTERS[provider];
  if (!adapter) {
    throw new Error(`Unsupported LLM provider: ${provider}`);
  }
  return adapter;
}
