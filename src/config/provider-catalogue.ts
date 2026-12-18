/**
 * Provider catalogue — the single developer-configured route table for AI.
 *
 * Routes (base URLs, adapter kinds, auth styles) live here and ONLY here.
 * Tenants never type a URL: they pick a catalogue entry, choose a model from
 * its list (or keep the default), paste their own API key, and toggle
 * auto-reply. Adding a provider is one entry in this file (plus, for
 * OpenAI-compatible routes, zero adapter code).
 *
 * Operator allowlist env vars (LLM_*_BASE_URLS) EXTEND this catalogue with
 * additional approved base URLs per adapter kind; they never replace it.
 */

export type AdapterKind = "fallback" | "openai" | "anthropic" | "gemini" | "ollama";
export type AiCapability = "chat" | "content_text" | "image" | "video";

export interface ProviderCatalogueEntry {
  /** Stable provider id stored per workspace. */
  id: string;
  label: string;
  /** Wire adapter used at runtime. Multiple ids can share a kind. */
  adapterKind: AdapterKind;
  /** Media-only provider (no chat adapter); e.g. runway. */
  mediaKind?: "openai" | "runway";
  capabilities: AiCapability[];
  /** Developer-approved default route. Null = no direct route (fallback / operator-supplied). */
  baseUrl: string | null;
  /** Models offered in the UI pickers. Empty = free choice / runtime-detected (Ollama). */
  models: string[];
  /** Per-capability default models for media generation (chat defaults live in defaultModel). */
  mediaDefaults?: { image?: string | null; video?: string | null };
  defaultModel: string | null;
  requiresKey: boolean;
  keyUrl?: string;
  /** This deployment's recommended default when a workspace has no config yet. */
  isDeploymentDefault?: boolean;
}

export const PROVIDER_CATALOGUE: ProviderCatalogueEntry[] = [
  {
    id: "fallback",
    label: "Built-in drafts (no AI provider)",
    adapterKind: "fallback",
    capabilities: ["chat", "content_text"],
    baseUrl: null,
    models: [],
    defaultModel: null,
    requiresKey: false,
  },
  {
    id: "ollama",
    label: "Local agent (Ollama on this server)",
    adapterKind: "ollama",
    capabilities: ["chat", "content_text"],
    baseUrl: "http://127.0.0.1:11434",
    models: [], // populated at runtime from local availability detection
    defaultModel: null, // an installed model must be selected
    requiresKey: false,
  },
  {
    id: "openai",
    label: "OpenAI",
    adapterKind: "openai",
    capabilities: ["chat", "content_text", "image"],
    baseUrl: "https://api.openai.com",
    models: ["gpt-4o-mini", "gpt-4o"],
    defaultModel: "gpt-4o-mini",
    mediaDefaults: { image: "gpt-image-1" },
    requiresKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    adapterKind: "anthropic",
    capabilities: ["chat", "content_text"],
    baseUrl: "https://api.anthropic.com",
    models: ["claude-3-5-sonnet-latest"],
    defaultModel: "claude-3-5-sonnet-latest",
    requiresKey: true,
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    adapterKind: "gemini",
    capabilities: ["chat", "content_text"],
    baseUrl: "https://generativelanguage.googleapis.com",
    models: ["gemini-3.8-flash"],
    defaultModel: "gemini-3.8-flash",
    requiresKey: true,
    keyUrl: "https://aistudio.google.com/apikey",
  },
  {
    id: "groq",
    label: "Groq",
    adapterKind: "openai",
    capabilities: ["chat", "content_text"],
    baseUrl: "https://api.groq.com",
    models: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
    defaultModel: "openai/gpt-oss-20b",
    requiresKey: true,
    keyUrl: "https://console.groq.com/keys",
    isDeploymentDefault: true,
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    adapterKind: "openai",
    capabilities: ["chat", "content_text"],
    baseUrl: "https://openrouter.ai/api",
    models: ["openai/gpt-4o-mini", "anthropic/claude-3.5-sonnet"],
    defaultModel: "openai/gpt-4o-mini",
    requiresKey: true,
    keyUrl: "https://openrouter.ai/keys",
  },
  {
    id: "openai_compatible",
    label: "OpenAI-compatible (operator-approved route)",
    adapterKind: "openai",
    capabilities: ["chat", "content_text", "image", "video"],
    baseUrl: null, // route must be supplied from the operator allowlist
    models: [],
    defaultModel: null,
    requiresKey: true,
  },
  {
    id: "runway",
    label: "Runway",
    // No chat adapter: media-only provider.
    adapterKind: "fallback",
    mediaKind: "runway",
    capabilities: ["image", "video"],
    baseUrl: "https://api.dev.runwayml.com",
    models: ["gen4_image", "gen4_turbo"],
    defaultModel: "gen4_image",
    mediaDefaults: { image: "gen4_image", video: "gen4_turbo" },
    requiresKey: true,
    keyUrl: "https://dev.runwayml.com/",
  },
];

const byId = new Map(PROVIDER_CATALOGUE.map((e) => [e.id, e]));

export function catalogueById(id: string | null | undefined): ProviderCatalogueEntry | undefined {
  if (!id) return undefined;
  return byId.get(id);
}

/** Runtime adapter kind for a stored provider id. Unknown ids fail closed to fallback. */
export function adapterKindFor(providerId: string | null | undefined): AdapterKind {
  return catalogueById(providerId)?.adapterKind ?? "fallback";
}

export function chatProviderIds(): string[] {
  return PROVIDER_CATALOGUE.filter((e) => e.capabilities.includes("chat")).map((e) => e.id);
}

export function capabilityProviderIds(capability: AiCapability): string[] {
  return PROVIDER_CATALOGUE.filter((e) => e.capabilities.includes(capability)).map((e) => e.id);
}

/** All operator-approved base URLs for one adapter kind (catalogue routes). */
export function catalogueBaseUrlsForKind(kind: AdapterKind): string[] {
  return PROVIDER_CATALOGUE.filter((e) => e.adapterKind === kind && e.baseUrl).map((e) => e.baseUrl!);
}
