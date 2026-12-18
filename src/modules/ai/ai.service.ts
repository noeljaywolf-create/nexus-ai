import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import { decideReply } from "./agent.js";
import type { AgentConfig, AgentDecision } from "./agent.js";
import type { UpdateAiConfigInput, CapabilityName } from "./ai.schemas.js";
import { approvedLlmBaseUrl } from "./llm/safe-http.js";
import { badRequest, forbidden } from "../../errors.js";
import { getInventoryPromptContext } from "../inventory/inventory.service.js";
import { getActiveLearnedKnowledgeContext } from "../learning/learning.service.js";
import { env } from "../../config/env.js";
import { normalizeBaseUrl, parseBaseUrls } from "../../config/outbound-urls.js";
import { adapterKindFor, catalogueById } from "../../config/provider-catalogue.js";
import { getWhatsappControls } from "../whatsapp/whatsapp.controls.js";
import { reserveAiBudget, settleAiReservation } from "./ai-budget.js";

export interface AiConfigRow {
  organization_id: string;
  enabled: boolean;
  auto_reply: boolean;
  provider: string;
  model: string | null;
  api_key_encrypted: string | null;
  base_url: string | null;
  system_prompt: string | null;
  knowledge: string | null;
  temperature: string | number;
  handoff_threshold: number;
  followup_enabled: boolean;
  followup_delay_minutes: number;
  followup_max_attempts: number;
  followup_template_name: string | null;
  followup_template_language: string | null;
  followup_text: string | null;
  sla_reply_due_minutes: number;
  sla_reply_overdue_minutes: number;
  sla_handoff_overdue_minutes: number;
}

export interface CapabilityRow {
  organization_id: string;
  capability: string;
  provider: string;
  model: string | null;
  api_key_encrypted: string | null;
  base_url: string | null;
  enabled: boolean;
  settings: Record<string, unknown>;
}

export interface PublicCapabilityConfig {
  capability: CapabilityName;
  provider: string;
  model: string | null;
  baseUrl: string | null;
  enabled: boolean;
  hasApiKey: boolean;
  keyError?: boolean;
  source: "configured" | "legacy" | "default";
}

export interface PublicAiConfig {
  enabled: boolean;
  autoReply: boolean;
  provider: string;
  model: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
  keyError?: boolean;
  systemPrompt: string | null;
  knowledge: string | null;
  temperature: number;
  handoffThreshold: number;
  followup: {
    enabled: boolean;
    delayMinutes: number;
    maxAttempts: number;
    templateName: string | null;
    templateLanguage: string | null;
    text: string | null;
  };
  sla: { replyDueMinutes: number; replyOverdueMinutes: number; handoffOverdueMinutes: number };
  capabilities: PublicCapabilityConfig[];
  /** Set on update responses when this save turned auto-reply off due to a provider/key change. */
  autoReplyReset?: boolean;
}

export interface AiAuditContext {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export interface ResolvedCapability {
  capability: CapabilityName;
  provider: string;
  model: string | null;
  apiKey: string | null;
  baseUrl: string | null;
  enabled: boolean;
  source: "configured" | "legacy" | "default";
  keyError?: boolean;
}

const CAPABILITIES: CapabilityName[] = ["chat", "content_text", "image", "video"];

export async function getAiConfigRow(organizationId: string, client: pg.PoolClient): Promise<AiConfigRow | null> {
  const { rows } = await client.query(
    `SELECT organization_id, enabled, auto_reply, provider, model,
            api_key_encrypted, base_url, system_prompt, knowledge,
            temperature, handoff_threshold,
            followup_enabled, followup_delay_minutes, followup_max_attempts,
            followup_template_name, followup_template_language, followup_text,
            sla_reply_due_minutes, sla_reply_overdue_minutes, sla_handoff_overdue_minutes
     FROM ai_configs WHERE organization_id = $1`,
    [organizationId],
  );
  return (rows[0] as AiConfigRow | undefined) ?? null;
}

export async function getCapabilityRows(organizationId: string, client: pg.PoolClient): Promise<CapabilityRow[]> {
  try {
    const { rows } = await client.query(
      `SELECT organization_id, capability, provider, model, api_key_encrypted, base_url, enabled, settings
       FROM ai_capability_configs WHERE organization_id = $1`,
      [organizationId],
    );
    return rows as CapabilityRow[];
  } catch {
    // table may not exist yet (migration not applied)
    return [];
  }
}

/**
 * Deployment default provider for workspaces with no saved config: Groq
 * (developer-configured catalogue route; the tenant supplies their own key
 * to activate it). Existing saved tenant choices are never overridden.
 */
export function deploymentDefaultProviderId(): string {
  return "groq";
}

/**
 * Resolve the effective route for a provider id. Tenants pick a catalogue
 * provider; the stored base URL is the catalogue route unless the tenant
 * supplied a different operator-approved URL. A stale cross-provider URL
 * (previous provider's catalogue route) remaps to the new provider's route.
 */
function resolveTenantBaseUrl(
  providerId: string,
  requested: string | null | undefined,
  opts: { existingProviderId?: string | null; existingBaseUrl?: string | null } = {},
): string | null {
  if (adapterKindFor(providerId) === "fallback") return null;
  const wanted = requested !== undefined ? requested : (opts.existingBaseUrl ?? null);
  const entry = catalogueById(providerId);
  if (wanted) {
    try {
      return approvedLlmBaseUrl(providerId, wanted);
    } catch (e) {
      const prevBase = catalogueById(opts.existingProviderId)?.baseUrl;
      if (prevBase && wanted === prevBase && entry?.baseUrl) return entry.baseUrl;
      if (requested !== undefined) throw e;
      return entry?.baseUrl ?? null;
    }
  }
  return entry?.baseUrl ?? null;
}

function legacyToAgentDefaults(row: AiConfigRow | null) {
  if (!row) return null;
  const decrypted = tryDecryptSecret(row.api_key_encrypted);
  return {
    provider: row.provider,
    model: row.model,
    apiKey: decrypted.value,
    keyError: decrypted.keyError,
    baseUrl: row.base_url,
    enabled: row.enabled,
  };
}

/** Public-config only: a broken/rotated stored key must surface as keyError, not throw. */
function tryDecryptSecret(value: string | null | undefined): { value: string | null; keyError: boolean } {
  if (!value) return { value: null, keyError: false };
  try {
    return { value: decryptSecret(value), keyError: false };
  } catch {
    return { value: null, keyError: true };
  }
}

function legacyToAgentDefaultsSafe(row: AiConfigRow | null) {
  if (!row) return null;
  const decrypted = tryDecryptSecret(row.api_key_encrypted);
  return {
    provider: row.provider,
    model: row.model,
    apiKey: decrypted.value,
    keyError: decrypted.keyError,
    baseUrl: row.base_url,
    enabled: row.enabled,
  };
}

/**
 * The single capability resolver. Chat is NOT a capability row: it always
 * resolves from the legacy ai_configs row (the same row inbound WhatsApp,
 * Meta, Assist, tests and activation use), so there is exactly one chat
 * truth per workspace. Capability rows only override content_text/image/video.
 * Decrypt failures surface as keyError instead of throwing.
 */
export function resolveCapabilitySafe(capability: CapabilityName, legacy: AiConfigRow | null, capRows: CapabilityRow[]): ResolvedCapability {
  if (capability === "chat") {
    const leg = legacyToAgentDefaultsSafe(legacy);
    if (leg) {
      return { capability, provider: leg.provider, model: leg.model, apiKey: leg.apiKey, keyError: leg.keyError, baseUrl: leg.baseUrl, enabled: leg.enabled, source: "legacy" };
    }
    const defId = deploymentDefaultProviderId();
    return { capability, provider: defId, model: null, apiKey: null, keyError: false, baseUrl: catalogueById(defId)?.baseUrl ?? null, enabled: true, source: "default" };
  }
  const row = capRows.find((r) => r.capability === capability);
  if (row) {
    const decrypted = tryDecryptSecret(row.api_key_encrypted);
    return {
      capability,
      provider: row.provider,
      model: row.model,
      apiKey: decrypted.value,
      keyError: decrypted.keyError,
      baseUrl: row.base_url,
      enabled: row.enabled,
      source: "configured",
    };
  }
  const leg = legacyToAgentDefaultsSafe(legacy);
  if (leg) {
    if (capability === "content_text") {
      return { capability, provider: leg.provider, model: leg.model, apiKey: leg.apiKey, keyError: leg.keyError, baseUrl: leg.baseUrl, enabled: leg.enabled, source: "legacy" };
    }
    if (capability === "image") {
      const canImage = !!leg.apiKey && (adapterKindFor(leg.provider) === "openai" || !!leg.baseUrl);
      return canImage
        ? { capability, provider: "openai_compatible", model: null, apiKey: leg.apiKey, keyError: leg.keyError, baseUrl: leg.baseUrl, enabled: leg.enabled, source: "legacy" }
        : { capability, provider: "openai_compatible", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
    }
    return { capability, provider: "runway", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
  }
  if (capability === "content_text") return { capability, provider: "fallback", model: null, apiKey: null, baseUrl: null, enabled: true, source: "default" };
  if (capability === "image") return { capability, provider: "openai_compatible", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
  return { capability, provider: "runway", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
}

async function getResolvedCapabilitiesSafe(organizationId: string, client: pg.PoolClient): Promise<ResolvedCapability[]> {
  const legacy = await getAiConfigRow(organizationId, client);
  const rows = await getCapabilityRows(organizationId, client);
  return CAPABILITIES.map((c) => resolveCapabilitySafe(c, legacy, rows));
}

/**
 * Execution-path resolver. Identical to the safe resolver: one truth for
 * every consumer. Decrypt failures degrade to keyError + no key instead of
 * throwing (inbound WhatsApp keeps its own strict path via toAgentConfig).
 */
export function resolveCapability(capability: CapabilityName, legacy: AiConfigRow | null, capRows: CapabilityRow[]): ResolvedCapability {
  return resolveCapabilitySafe(capability, legacy, capRows);
}

export async function getResolvedCapabilities(organizationId: string, client: pg.PoolClient): Promise<ResolvedCapability[]> {
  const legacy = await getAiConfigRow(organizationId, client);
  const rows = await getCapabilityRows(organizationId, client);
  return CAPABILITIES.map((c) => resolveCapability(c, legacy, rows));
}

export function toPublicAiConfig(row: AiConfigRow | null, caps: ResolvedCapability[]): PublicAiConfig {
  const legacyCaps: PublicCapabilityConfig[] = caps.map((c) => ({ capability: c.capability, provider: c.provider, model: c.model, baseUrl: c.baseUrl, enabled: c.enabled, hasApiKey: !!c.apiKey && !c.keyError, keyError: Boolean(c.keyError), source: c.source }));
  if (!row) {
    const defId = deploymentDefaultProviderId();
    return {
      enabled: true, autoReply: false, provider: defId, model: null, baseUrl: catalogueById(defId)?.baseUrl ?? null, hasApiKey: false, keyError: false,
      systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40,
      followup: { enabled: false, delayMinutes: 1440, maxAttempts: 2, templateName: null, templateLanguage: "en_US", text: null },
      sla: { replyDueMinutes: 30, replyOverdueMinutes: 120, handoffOverdueMinutes: 60 },
      capabilities: legacyCaps,
    };
  }
  const legacyKey = tryDecryptSecret(row.api_key_encrypted);
  return {
    enabled: row.enabled, autoReply: row.auto_reply, provider: row.provider, model: row.model, baseUrl: row.base_url,
    hasApiKey: Boolean(row.api_key_encrypted) && !legacyKey.keyError, keyError: legacyKey.keyError, systemPrompt: row.system_prompt, knowledge: row.knowledge,
    temperature: Number(row.temperature), handoffThreshold: row.handoff_threshold,
    followup: { enabled: Boolean(row.followup_enabled), delayMinutes: Number(row.followup_delay_minutes ?? 1440), maxAttempts: Number(row.followup_max_attempts ?? 2), templateName: row.followup_template_name ?? null, templateLanguage: row.followup_template_language ?? "en_US", text: row.followup_text ?? null },
    sla: { replyDueMinutes: Number(row.sla_reply_due_minutes ?? 30), replyOverdueMinutes: Number(row.sla_reply_overdue_minutes ?? 120), handoffOverdueMinutes: Number(row.sla_handoff_overdue_minutes ?? 60) },
    capabilities: legacyCaps,
  };
}

/**
 * Internal only: decrypts the provider key for the agent (chat).
 * Fills catalogue defaults (model/route) when the stored row has none, so a
 * tenant who picked e.g. Groq with no explicit model/base URL still routes
 * correctly. Registry resolves the stored provider id to its adapter kind.
 */
export function toAgentConfig(row: AiConfigRow): AgentConfig {
  const entry = catalogueById(row.provider);
  return {
    provider: row.provider, model: row.model ?? entry?.defaultModel ?? null,
    apiKey: row.api_key_encrypted ? decryptSecret(row.api_key_encrypted) : null,
    baseUrl: row.base_url ?? entry?.baseUrl ?? null, systemPrompt: row.system_prompt, knowledge: row.knowledge,
    temperature: Number(row.temperature), handoffThreshold: row.handoff_threshold,
  };
}

/** Safe twin of toAgentConfig for dry-runs: broken key degrades to no-key (fallback decision), never throws. */
export function safeAgentConfigFromRow(row: AiConfigRow): AgentConfig {
  const entry = catalogueById(row.provider);
  const dec = tryDecryptSecret(row.api_key_encrypted);
  return {
    provider: row.provider, model: row.model ?? entry?.defaultModel ?? null,
    apiKey: dec.value,
    baseUrl: row.base_url ?? entry?.baseUrl ?? null, systemPrompt: row.system_prompt, knowledge: row.knowledge,
    temperature: Number(row.temperature), handoffThreshold: row.handoff_threshold,
  };
}

function fallbackAgentConfig(): AgentConfig {
  return { provider: "fallback", model: null, apiKey: null, baseUrl: null, systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 };
}

export function resolvedToAgentConfig(legacy: AiConfigRow | null, cap: ResolvedCapability): AgentConfig {
  const entry = catalogueById(cap.provider);
  return {
    provider: cap.provider,
    model: cap.model ?? entry?.defaultModel ?? null,
    apiKey: cap.apiKey,
    baseUrl: cap.baseUrl ?? entry?.baseUrl ?? null,
    systemPrompt: legacy?.system_prompt ?? null,
    knowledge: legacy?.knowledge ?? null,
    temperature: legacy ? Number(legacy.temperature) : 0.3,
    handoffThreshold: legacy?.handoff_threshold ?? 40,
  };
}

export async function getAiConfig(organizationId: string, userId: string | null): Promise<PublicAiConfig> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const legacy = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilitiesSafe(organizationId, client);
    return toPublicAiConfig(legacy, caps);
  });
}

async function upsertCapability(client: pg.PoolClient, organizationId: string, capability: CapabilityName, input: any) {
  let row: any = undefined;
  try {
    const existing = await client.query(
      `SELECT * FROM ai_capability_configs WHERE organization_id=$1 AND capability=$2`,
      [organizationId, capability],
    );
    row = existing.rows[0];
  } catch (err: any) {
    // Table may not exist before migration 0025; ignore only missing-relation.
    const code = err?.code || err?.routine;
    if (code === "42P01" /* undefined_table */) {
      row = undefined;
    } else {
      throw err;
    }
  }

  let apiKeyEncrypted = row?.api_key_encrypted ?? null;
  if (input?.clearApiKey) apiKeyEncrypted = null;
  else if (input?.apiKey && String(input.apiKey).trim()) apiKeyEncrypted = encryptSecret(String(input.apiKey).trim());

  const providerRaw = input?.provider ?? row?.provider ?? (capability === "video" ? "runway" : capability === "image" ? "openai_compatible" : "fallback");
  const provider = typeof providerRaw === "string" && providerRaw.trim() ? providerRaw.trim() : (capability === "video" ? "runway" : capability === "image" ? "openai_compatible" : "fallback");
  const model = input?.model !== undefined ? (input.model || null) : (row?.model ?? null);
  const baseUrl = resolveTenantBaseUrl(provider, input?.baseUrl, { existingProviderId: row?.provider ?? null, existingBaseUrl: row?.base_url ?? null });
  const enabled = input?.enabled ?? row?.enabled ?? true;

  await client.query(
    `INSERT INTO ai_capability_configs (organization_id, capability, provider, model, api_key_encrypted, base_url, enabled, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,now())
     ON CONFLICT (organization_id, capability) DO UPDATE SET
       provider=EXCLUDED.provider, model=EXCLUDED.model, api_key_encrypted=EXCLUDED.api_key_encrypted,
       base_url=EXCLUDED.base_url, enabled=EXCLUDED.enabled, updated_at=now()`,
    [organizationId, capability, provider, model, apiKeyEncrypted, baseUrl, enabled],
  );
}

export async function updateAiConfig(organizationId: string, userId: string, input: UpdateAiConfigInput, audit?: AiAuditContext): Promise<PublicAiConfig> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const existing = await getAiConfigRow(organizationId, client);
    if (input.autoReply === true && !existing?.auto_reply) throw badRequest('Use Enable auto-reply after a live provider check. Saving settings cannot activate automatic sending.');

    // Backward-compat bridge: a capabilities.chat payload is chat config (the
    // legacy row is the single chat truth), never a separate override row.
    const chatCap = input.capabilities?.chat;
    const eff = {
      provider: input.provider ?? chatCap?.provider,
      model: input.model !== undefined ? input.model : chatCap?.model,
      apiKey: input.apiKey ?? chatCap?.apiKey,
      clearApiKey: input.clearApiKey ?? chatCap?.clearApiKey,
      baseUrl: input.baseUrl !== undefined ? input.baseUrl : chatCap?.baseUrl,
      enabled: input.enabled ?? chatCap?.enabled,
    };
    const hasLegacyFields =
      eff.provider !== undefined || eff.model !== undefined || eff.apiKey !== undefined || eff.clearApiKey !== undefined ||
      eff.baseUrl !== undefined || eff.enabled !== undefined || input.autoReply !== undefined ||
      input.systemPrompt !== undefined || input.knowledge !== undefined || input.temperature !== undefined ||
      input.handoffThreshold !== undefined || input.followupEnabled !== undefined || input.followupDelayMinutes !== undefined ||
      input.followupMaxAttempts !== undefined || input.followupTemplateName !== undefined || input.followupTemplateLanguage !== undefined ||
      input.followupText !== undefined || input.slaReplyDueMinutes !== undefined || input.slaReplyOverdueMinutes !== undefined ||
      input.slaHandoffOverdueMinutes !== undefined;

    // Defense-in-depth (routes already require ai:manage): only the workspace
    // owner may set/clear provider keys. System callers without a membership
    // row keep working; real members below owner are refused before any write.
    const wantsKeyChange =
      !!(eff.clearApiKey || (eff.apiKey && eff.apiKey.trim())) ||
      Object.values(input.capabilities ?? {}).some((c) => !!((c as any)?.apiKey?.trim() || (c as any)?.clearApiKey));
    if (wantsKeyChange && userId) {
      const { rows: memberRows } = await client.query(`SELECT role FROM memberships WHERE organization_id=$1 AND user_id=$2`, [organizationId, userId]);
      const role = memberRows[0]?.role as string | undefined;
      if (role && role !== "owner") {
        throw forbidden("Only the workspace owner can change AI provider keys. Ask the owner to update the key in Settings.");
      }
    }

    // Upsert per-capability override configs (content_text/image/video only)
    if (input.capabilities) {
      for (const [cap, cfg] of Object.entries(input.capabilities)) {
        if (cap === "chat") continue;
        try {
          await upsertCapability(client, organizationId, cap as CapabilityName, cfg);
        } catch (err: any) {
          const detail = err?.detail || err?.hint || err?.message || "Failed to save capability config";
          const e: any = badRequest(`Could not save ${cap} configuration: ${detail}`);
          e.cause = err;
          throw e;
        }
      }
    }

    let apiKeyEncrypted = existing?.api_key_encrypted ?? null;
    let keyChanged = false;
    if (eff.clearApiKey) { apiKeyEncrypted = null; keyChanged = !!existing?.api_key_encrypted; }
    else if (eff.apiKey && eff.apiKey.trim().length > 0) { apiKeyEncrypted = encryptSecret(eff.apiKey.trim()); keyChanged = true; }

    const provider = eff.provider ?? existing?.provider ?? "fallback";
    const model = eff.model !== undefined ? eff.model : existing?.model ?? null;
    const baseUrl = (eff.provider !== undefined || eff.baseUrl !== undefined)
      ? resolveTenantBaseUrl(provider, eff.baseUrl, { existingProviderId: existing?.provider ?? null, existingBaseUrl: existing?.base_url ?? null })
      : existing?.base_url ?? null;
    const enabledNow = eff.enabled ?? existing?.enabled ?? true;
    // Value-based change detection: re-saving identical settings must not
    // reset auto-reply; only an actual provider/model/route/key/enabled change does.
    const providerChanged = existing ? (
      provider !== existing.provider ||
      model !== existing.model ||
      baseUrl !== existing.base_url ||
      keyChanged ||
      (enabledNow === false && existing.enabled === true)
    ) : false;

    // Routing-only save (no legacy fields): never touch the legacy row, its
    // updated_at, or auto_reply.
    if (!hasLegacyFields) {
      const capsOnly = await getResolvedCapabilitiesSafe(organizationId, client);
      await recordAudit({ organizationId, actorUserId: userId, action: "ai.config_updated", resourceType: "ai_config", resourceId: organizationId, metadata: { provider: existing?.provider ?? null, model: existing?.model ?? null, enabled: existing?.enabled ?? true, keyChanged: false, keyCleared: false, autoReplyBefore: existing?.auto_reply ?? false, autoReplyAfter: existing?.auto_reply ?? false, cancelledQueuedJobs: 0, capabilities: input.capabilities ? Object.keys(input.capabilities) : [] }, ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null }, client);
      return toPublicAiConfig(existing, capsOnly);
    }
    const systemPrompt = input.systemPrompt !== undefined ? input.systemPrompt : existing?.system_prompt ?? null;
    const knowledge = input.knowledge !== undefined ? input.knowledge : existing?.knowledge ?? null;
    const temperature = input.temperature ?? (existing ? Number(existing.temperature) : 0.3);
    const handoffThreshold = input.handoffThreshold ?? existing?.handoff_threshold ?? 40;
    const followupEnabled = input.followupEnabled ?? existing?.followup_enabled ?? false;
    const followupDelayMinutes = input.followupDelayMinutes ?? existing?.followup_delay_minutes ?? 1440;
    const followupMaxAttempts = input.followupMaxAttempts ?? existing?.followup_max_attempts ?? 2;
    const followupTemplateName = input.followupTemplateName !== undefined ? input.followupTemplateName : (existing?.followup_template_name ?? null);
    const followupTemplateLanguage = input.followupTemplateLanguage !== undefined ? (input.followupTemplateLanguage ?? "en_US") : (existing?.followup_template_language ?? "en_US");
    const followupText = input.followupText !== undefined ? input.followupText : (existing?.followup_text ?? null);
    const slaReplyDueMinutes = input.slaReplyDueMinutes ?? existing?.sla_reply_due_minutes ?? 30;
    const slaReplyOverdueMinutes = input.slaReplyOverdueMinutes ?? existing?.sla_reply_overdue_minutes ?? 120;
    const slaHandoffOverdueMinutes = input.slaHandoffOverdueMinutes ?? existing?.sla_handoff_overdue_minutes ?? 60;

    const { rows } = await client.query(
      `INSERT INTO ai_configs
         (organization_id, enabled, auto_reply, provider, model,
          api_key_encrypted, base_url, system_prompt, knowledge,
          temperature, handoff_threshold,
          followup_enabled, followup_delay_minutes, followup_max_attempts,
          followup_template_name, followup_template_language, followup_text,
          sla_reply_due_minutes, sla_reply_overdue_minutes, sla_handoff_overdue_minutes,
          updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,now())
       ON CONFLICT (organization_id) DO UPDATE SET
         enabled = EXCLUDED.enabled, auto_reply = EXCLUDED.auto_reply, provider = EXCLUDED.provider, model = EXCLUDED.model,
         api_key_encrypted = EXCLUDED.api_key_encrypted, base_url = EXCLUDED.base_url, system_prompt = EXCLUDED.system_prompt,
         knowledge = EXCLUDED.knowledge, temperature = EXCLUDED.temperature, handoff_threshold = EXCLUDED.handoff_threshold,
         followup_enabled = EXCLUDED.followup_enabled, followup_delay_minutes = EXCLUDED.followup_delay_minutes,
         followup_max_attempts = EXCLUDED.followup_max_attempts, followup_template_name = EXCLUDED.followup_template_name,
         followup_template_language = EXCLUDED.followup_template_language, followup_text = EXCLUDED.followup_text,
         sla_reply_due_minutes = EXCLUDED.sla_reply_due_minutes, sla_reply_overdue_minutes = EXCLUDED.sla_reply_overdue_minutes,
         sla_handoff_overdue_minutes = EXCLUDED.sla_handoff_overdue_minutes, updated_at = now()
       RETURNING organization_id, enabled, auto_reply, provider, model,
                 api_key_encrypted, base_url, system_prompt, knowledge,
                 temperature, handoff_threshold,
                 followup_enabled, followup_delay_minutes, followup_max_attempts,
                 followup_template_name, followup_template_language, followup_text,
                 sla_reply_due_minutes, sla_reply_overdue_minutes, sla_handoff_overdue_minutes`,
       [organizationId, enabledNow, providerChanged ? false : (input.autoReply ?? existing?.auto_reply ?? false), provider, model, apiKeyEncrypted, baseUrl, systemPrompt, knowledge, temperature, handoffThreshold, followupEnabled, followupDelayMinutes, followupMaxAttempts, followupTemplateName, followupTemplateLanguage, followupText, slaReplyDueMinutes, slaReplyOverdueMinutes, slaHandoffOverdueMinutes],
    );
    let cancelledQueuedJobs = 0;
    if(existing?.auto_reply && !rows[0].auto_reply) cancelledQueuedJobs = await cancelQueuedAiReplies(client,organizationId);
    const autoReplyReset = !!(existing?.auto_reply && !rows[0].auto_reply && providerChanged);

    await recordAudit({ organizationId, actorUserId: userId, action: "ai.config_updated", resourceType: "ai_config", resourceId: organizationId, metadata: { provider, model, enabled: enabledNow, keyChanged, keyCleared: !!eff.clearApiKey, autoReplyBefore: existing?.auto_reply ?? false, autoReplyAfter: rows[0].auto_reply, cancelledQueuedJobs, capabilities: input.capabilities ? Object.keys(input.capabilities) : [] }, ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null }, client);

    const caps = await getResolvedCapabilitiesSafe(organizationId, client);
    const pub = toPublicAiConfig(rows[0] as AiConfigRow, caps);
    pub.autoReplyReset = autoReplyReset;
    return pub;
  });
}

export interface AiUsageInput {
  organizationId: string;
  userId?: string | null | undefined;
  capability: string;
  provider: string;
  model?: string | null | undefined;
  usage?: { promptTokens?: number | undefined; completionTokens?: number | undefined; totalTokens?: number | undefined } | undefined;
  latencyMs?: number | null;
  source: string;
  /** Record a row even when the provider reported no token usage (media calls). */
  forceRecord?: boolean;
}

/** Record provider-reported token usage. No-op when the provider reported none. */
export async function recordAiUsage(client: pg.PoolClient, input: AiUsageInput): Promise<void> {
  if (!input.usage && !input.forceRecord) return;
  await client.query(
    `INSERT INTO ai_usage_events (organization_id, user_id, capability, provider, model, prompt_tokens, completion_tokens, total_tokens, latency_ms, source)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [input.organizationId, input.userId ?? null, input.capability, input.provider, input.model ?? null,
     input.usage?.promptTokens ?? null, input.usage?.completionTokens ?? null, input.usage?.totalTokens ?? null,
     input.latencyMs ?? null, input.source],
  );
}

/** True when the workspace has exhausted its operator-set monthly token budget (0 = unlimited). */
export async function aiBudgetExceeded(client: pg.PoolClient, organizationId: string): Promise<boolean> {
  const budget = env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH;
  if (!budget || budget <= 0) return false;
  const { rows } = await client.query(
    `SELECT COALESCE(SUM(total_tokens),0)::bigint AS used FROM ai_usage_events
     WHERE organization_id = $1 AND created_at >= date_trunc('month', now())`,
    [organizationId],
  );
  return Number(rows[0]?.used ?? 0) >= budget;
}

/** True when the workspace hit its per-hour inbound AI call cap (abuse isolation between tenants). */
export async function aiInboundRateExceeded(client: pg.PoolClient, organizationId: string): Promise<boolean> {
  const max = env.AI_INBOUND_MAX_CALLS_PER_HOUR_PER_ORG;
  if (!max || max <= 0) return false;
  const { rows } = await client.query(
    `SELECT count(*)::int AS n FROM ai_usage_events
     WHERE organization_id = $1 AND source IN ('whatsapp_inbound','meta_inbound')
       AND created_at >= now() - interval '1 hour'`,
    [organizationId],
  );
  return Number(rows[0]?.n ?? 0) >= max;
}

async function cancelQueuedAiReplies(client:pg.PoolClient,organizationId:string):Promise<number> {
  const jobs=await client.query(`UPDATE outbound_jobs j SET status='cancelled',lease_token=NULL,leased_until=NULL,last_error='AI_PAUSED',updated_at=now()
    FROM messages m WHERE j.message_id=m.id AND m.organization_id=$1 AND m.sender='ai' AND j.status IN ('pending','retry','claimed') RETURNING j.message_id`,[organizationId]);
  if(jobs.rows.length) await client.query(`UPDATE messages SET status='cancelled' WHERE organization_id=$1 AND id=ANY($2::uuid[]) AND status='queued'`,[organizationId,jobs.rows.map(r=>r.message_id)]);
  return jobs.rows.length;
}

/** Explicit workspace activation. A live provider probe must succeed; a fallback draft never qualifies. */
export async function setAiAutoReply(organizationId: string, userId: string, enabled: boolean, audit?: AiAuditContext) {
  if (!enabled) return withTenantTransaction(organizationId,userId,async client => {
    await client.query(`INSERT INTO ai_configs(organization_id,enabled,auto_reply,provider) VALUES($1,true,false,'fallback')
      ON CONFLICT(organization_id) DO UPDATE SET auto_reply=false,updated_at=now()`,[organizationId]);
    // Cancel unsent AI jobs only. Sending/unknown outcomes must be reconciled, never called cancelled.
    const cancelled=await cancelQueuedAiReplies(client,organizationId);
    await recordAudit({organizationId,actorUserId:userId,action:'ai.auto_reply_disabled',resourceType:'ai_config',resourceId:organizationId,metadata:{cancelledQueuedJobs:cancelled},ipAddress:audit?.ipAddress ?? null,userAgent:audit?.userAgent ?? null},client);
    return {enabled:false,providerVerified:false,cancelledQueuedJobs:cancelled,message:'Automatic replies disabled. In-flight sends may still need provider reconciliation.'};
  });
  const snapshot=await withTenantTransaction(organizationId,userId,async client => {
    const row=await getAiConfigRow(organizationId,client);
    if(!row?.enabled || !row.api_key_encrypted && row.provider !== 'ollama' || row.provider === 'fallback')
      throw badRequest('Configure and save an enabled, working AI chat provider before enabling auto-reply. Rule-based drafts cannot auto-send.');
    if(row.provider !== 'ollama' && row.api_key_encrypted && tryDecryptSecret(row.api_key_encrypted).keyError)
      throw badRequest('The saved API key cannot be read (it was encrypted with a previous server key). Re-enter the provider API key in AI settings, save, then enable auto-reply again. Automatic replies remain off.');
    return {provider:row.provider,model:row.model,apiKeyEncrypted:row.api_key_encrypted,baseUrl:row.base_url,updatedAt:(await client.query('SELECT updated_at FROM ai_configs WHERE organization_id=$1',[organizationId])).rows[0].updated_at};
  });
  const decision=await testAi(organizationId,userId,'Hello, I would like to know more about your business.', undefined, audit);
  if(decision.source !== 'llm' || !decision.reply?.trim()) {
    const rejectedKey = snapshot.provider === 'openai' && decision.handoffReason?.includes('HTTP 401');
    throw badRequest(rejectedKey
      ? 'OpenAI rejected the saved API key (HTTP 401). No AI reply was generated. Replace the key with a valid OpenAI API key, or configure an installed local Ollama model and test it. Automatic replies remain off.'
      : `AI provider check failed for ${snapshot.provider}: ${decision.handoffReason || 'no usable provider reply'}. Automatic replies remain off. Check the provider setup and run a dry-run test.`);
  }
  return withTenantTransaction(organizationId,userId,async client => {
    const row=await getAiConfigRow(organizationId,client);
    const current=(await client.query('SELECT updated_at FROM ai_configs WHERE organization_id=$1 FOR UPDATE',[organizationId])).rows[0];
    if(!row || row.provider!==snapshot.provider || row.model!==snapshot.model || row.api_key_encrypted!==snapshot.apiKeyEncrypted ||
      row.base_url!==snapshot.baseUrl || current.updated_at.getTime()!==snapshot.updatedAt.getTime())
      throw badRequest('AI settings changed during the provider test. Run activation again.');
    await client.query('UPDATE ai_configs SET auto_reply=true,updated_at=now() WHERE organization_id=$1',[organizationId]);
    await recordAudit({organizationId,actorUserId:userId,action:'ai.auto_reply_enabled',resourceType:'ai_config',resourceId:organizationId,metadata:{provider:row.provider,model:row.model,providerVerified:true},ipAddress:audit?.ipAddress ?? null,userAgent:audit?.userAgent ?? null},client);
    const controls = await getWhatsappControls(organizationId, client);
    const warnings: string[] = [];
    if (controls.sendMode !== 'live') warnings.push('WhatsApp sending is currently recorded-only (log mode): auto-replies will be recorded, not delivered, until live sending is enabled for this workspace.');
    if (!controls.receiveEnabled) warnings.push('WhatsApp receiving is paused for this workspace: inbound messages will not be accepted while paused.');
    const baseMessage = 'Provider responded; automatic replies enabled for this workspace. Existing consent, handoff and WhatsApp window checks remain in force.';
    return {enabled:true,providerVerified:true,provider:row.provider,deliveryMode:controls.sendMode,warnings,message:warnings.length ? `${baseMessage} ${warnings.join(' ')}` : baseMessage};
  });
}

/** Dry-run: returns the decision the agent would make for a sample message. */
export async function testAi(organizationId: string, userId: string | null, message: string, capability?: string, audit?: AiAuditContext): Promise<AgentDecision> {
  // Snapshot config/contexts in a short transaction, call the provider with
  // NO transaction held, then record usage+audit in a second short tx.
  const snapshot = await withTenantTransaction(organizationId, userId, async (client) => {
    // Tests spend real provider tokens too — enforce the same monthly budget
    // as inbound traffic (check-then-act races remain a documented limitation).
    if (await aiBudgetExceeded(client, organizationId)) {
      throw badRequest("Monthly AI token budget exceeded for this workspace. Provider tests are paused until the budget resets or the operator raises it.");
    }
    const configRow = await getAiConfigRow(organizationId, client);
    // The default/chat test must exercise the same legacy chat provider used
    // by inbound WhatsApp. Capability overrides are resolved only when asked.
    let config: AgentConfig;
    if (!capability || capability === "chat") {
      config = configRow ? safeAgentConfigFromRow(configRow) : fallbackAgentConfig();
    } else if (capability === "content_text") {
      const caps = await getResolvedCapabilities(organizationId, client);
      const contentCap = caps.find((c) => c.capability === "content_text")!;
      config = resolvedToAgentConfig(configRow, contentCap);
    } else {
      throw badRequest(`The ${capability} provider cannot be tested with the chat dry-run.`);
    }

    let organizationName = "this business";
    try {
      const { rows: orgRows } = await client.query("SELECT name FROM organizations WHERE id = $1", [organizationId]);
      organizationName = (orgRows[0]?.name as string | undefined) ?? organizationName;
    } catch {
      // ignore and use fallback name
    }

    const inventoryContext = await getInventoryPromptContext(client, organizationId).catch(() => null);
    const learnedContext = await getActiveLearnedKnowledgeContext(client, organizationId).catch(() => null);
    const combinedContext = [inventoryContext, learnedContext].filter(Boolean).join("\n\n") || null;
    return { config, organizationName, combinedContext };
  });

  // Atomic reservation before the provider call (same budget as inbound).
  const reservation = await reserveAiBudget(organizationId, userId, {
    capability: capability ?? "chat", provider: snapshot.config.provider, model: snapshot.config.model, estimatedTokens: 4096,
  });
  if (!reservation.ok) {
    throw badRequest("Monthly AI token budget exceeded for this workspace. Provider tests are paused until the budget resets or the operator raises it.");
  }
  const startedAt = Date.now();
  const decision = await decideReply({
    organizationName: snapshot.organizationName,
    contactName: null,
    campaignGoal: null,
    config: snapshot.config.provider ? snapshot.config : { provider: "fallback", model: null, apiKey: null, baseUrl: null, systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 },
    history: [],
    latestMessage: message,
    inventoryContext: snapshot.combinedContext,
  });
  const latencyMs = Date.now() - startedAt;

  await withTenantTransaction(organizationId, userId, async (client) => {
    await settleAiReservation(client, reservation.reservationId, {
      organizationId, userId, capability: capability ?? "chat",
      provider: snapshot.config.provider, model: snapshot.config.model,
      usage: decision.usage, latencyMs, source: "test", forceRecord: true,
    });
    await recordAudit({ organizationId, actorUserId: userId, action: "ai.test_run", resourceType: "ai_config", resourceId: organizationId, metadata: { capability: capability ?? "chat", provider: snapshot.config.provider, source: decision.source ?? "fallback", handoff: decision.handoff === true, ok: decision.source === "llm" }, ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null }, client);
  });
  return decision;
}

/** Audits a local-availability probe (operator-machine fingerprint surface). */
export async function recordLocalAvailabilityCheck(organizationId: string, userId: string | null, available: boolean, audit?: AiAuditContext): Promise<void> {
  await withTenantTransaction(organizationId, userId, async (client) => {
    await recordAudit({ organizationId, actorUserId: userId, action: "ai.local_availability_checked", resourceType: "ai_config", resourceId: organizationId, metadata: { available }, ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null }, client);
  });
}

export interface AiUsageSummary {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  budgetTokensPerMonth: number;
  remainingTokens: number | null;
  budgetExceeded: boolean;
  /** Tokens held by in-flight reservations (counted against the budget). */
  reservedTokensActive: number;
  byCapability: Array<{ capability: string; provider: string; calls: number; totalTokens: number }>;
}

/** This month's AI usage for the workspace (tenant-visible quota state). */
export async function getAiUsageSummary(organizationId: string, userId: string | null): Promise<AiUsageSummary> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const totals = await client.query(
      `SELECT count(*)::int AS calls,
              COALESCE(SUM(prompt_tokens),0)::bigint AS prompt_tokens,
              COALESCE(SUM(completion_tokens),0)::bigint AS completion_tokens,
              COALESCE(SUM(total_tokens),0)::bigint AS total_tokens
       FROM ai_usage_events WHERE organization_id = $1 AND created_at >= date_trunc('month', now())`,
      [organizationId],
    );
    const byCap = await client.query(
      `SELECT capability, provider, count(*)::int AS calls, COALESCE(SUM(total_tokens),0)::bigint AS total_tokens
       FROM ai_usage_events WHERE organization_id = $1 AND created_at >= date_trunc('month', now())
       GROUP BY capability, provider ORDER BY total_tokens DESC`,
      [organizationId],
    );
    const budget = env.AI_BUDGET_TOKENS_PER_ORG_PER_MONTH;
    const used = Number(totals.rows[0]?.total_tokens ?? 0);
    const reservedRows = await client.query(
      `SELECT COALESCE(SUM(reserved_tokens),0)::bigint AS reserved FROM ai_budget_reservations
       WHERE organization_id = $1 AND status='reserved' AND expires_at > now()`,
      [organizationId],
    );
    const reserved = Number(reservedRows.rows[0]?.reserved ?? 0);
    return {
      calls: Number(totals.rows[0]?.calls ?? 0),
      promptTokens: Number(totals.rows[0]?.prompt_tokens ?? 0),
      completionTokens: Number(totals.rows[0]?.completion_tokens ?? 0),
      totalTokens: used,
      budgetTokensPerMonth: budget,
      remainingTokens: budget > 0 ? Math.max(0, budget - used - reserved) : null,
      budgetExceeded: budget > 0 && used + reserved >= budget,
      reservedTokensActive: reserved,
      byCapability: byCap.rows.map((r) => ({ capability: r.capability as string, provider: r.provider as string, calls: Number(r.calls), totalTokens: Number(r.total_tokens) })),
    };
  });
}

export async function getResolvedCapability(organizationId: string, userId: string | null, capability: CapabilityName): Promise<ResolvedCapability> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const caps = await getResolvedCapabilities(organizationId, client);
    return caps.find((c) => c.capability === capability)!;
  });
}
