import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import { decideReply } from "./agent.js";
import type { AgentConfig, AgentDecision } from "./agent.js";
import type { UpdateAiConfigInput, CapabilityName } from "./ai.schemas.js";
import { approvedLlmBaseUrl } from "./llm/safe-http.js";
import { badRequest } from "../../errors.js";
import { getInventoryPromptContext } from "../inventory/inventory.service.js";
import { getActiveLearnedKnowledgeContext } from "../learning/learning.service.js";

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
  source: "configured" | "legacy" | "default";
}

export interface PublicAiConfig {
  enabled: boolean;
  autoReply: boolean;
  provider: string;
  model: string | null;
  baseUrl: string | null;
  hasApiKey: boolean;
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
}

export interface ResolvedCapability {
  capability: CapabilityName;
  provider: string;
  model: string | null;
  apiKey: string | null;
  baseUrl: string | null;
  enabled: boolean;
  source: "configured" | "legacy" | "default";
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

function legacyToAgentDefaults(row: AiConfigRow | null) {
  if (!row) return null;
  return {
    provider: row.provider,
    model: row.model,
    apiKey: row.api_key_encrypted ? decryptSecret(row.api_key_encrypted) : null,
    baseUrl: row.base_url,
    enabled: row.enabled,
  };
}

export function resolveCapability(capability: CapabilityName, legacy: AiConfigRow | null, capRows: CapabilityRow[]): ResolvedCapability {
  const row = capRows.find((r) => r.capability === capability);
  if (row) {
    return {
      capability,
      provider: row.provider,
      model: row.model,
      apiKey: row.api_key_encrypted ? decryptSecret(row.api_key_encrypted) : null,
      baseUrl: row.base_url,
      enabled: row.enabled,
      source: "configured",
    };
  }
  const leg = legacyToAgentDefaults(legacy);
  if (leg) {
    if (capability === "chat" || capability === "content_text") {
      return { capability, ...leg, source: "legacy" };
    }
    if (capability === "image") {
      // legacy config can drive OpenAI-compatible image gen if key+compatible endpoint/provider present
      const canImage = !!leg.apiKey && (leg.provider === "openai" || !!leg.baseUrl);
      return canImage
        ? { capability, provider: leg.provider === "openai" ? "openai_compatible" : "openai_compatible", model: leg.model, apiKey: leg.apiKey, baseUrl: leg.baseUrl, enabled: leg.enabled, source: "legacy" }
        : { capability, provider: "openai_compatible", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
    }
    // video has no legacy mapping
    return { capability, provider: "runway", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
  }
  if (capability === "chat" || capability === "content_text") return { capability, provider: "fallback", model: null, apiKey: null, baseUrl: null, enabled: true, source: "default" };
  if (capability === "image") return { capability, provider: "openai_compatible", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
  return { capability, provider: "runway", model: null, apiKey: null, baseUrl: null, enabled: false, source: "default" };
}

export async function getResolvedCapabilities(organizationId: string, client: pg.PoolClient): Promise<ResolvedCapability[]> {
  const legacy = await getAiConfigRow(organizationId, client);
  const rows = await getCapabilityRows(organizationId, client);
  return CAPABILITIES.map((c) => resolveCapability(c, legacy, rows));
}

export function toPublicAiConfig(row: AiConfigRow | null, caps: ResolvedCapability[]): PublicAiConfig {
  const legacyCaps: PublicCapabilityConfig[] = caps.map((c) => ({ capability: c.capability, provider: c.provider, model: c.model, baseUrl: c.baseUrl, enabled: c.enabled, hasApiKey: !!c.apiKey, source: c.source }));
  if (!row) {
    return {
      enabled: true, autoReply: false, provider: "fallback", model: null, baseUrl: null, hasApiKey: false,
      systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40,
      followup: { enabled: false, delayMinutes: 1440, maxAttempts: 2, templateName: null, templateLanguage: "en_US", text: null },
      sla: { replyDueMinutes: 30, replyOverdueMinutes: 120, handoffOverdueMinutes: 60 },
      capabilities: legacyCaps,
    };
  }
  return {
    enabled: row.enabled, autoReply: row.auto_reply, provider: row.provider, model: row.model, baseUrl: row.base_url,
    hasApiKey: Boolean(row.api_key_encrypted), systemPrompt: row.system_prompt, knowledge: row.knowledge,
    temperature: Number(row.temperature), handoffThreshold: row.handoff_threshold,
    followup: { enabled: Boolean(row.followup_enabled), delayMinutes: Number(row.followup_delay_minutes ?? 1440), maxAttempts: Number(row.followup_max_attempts ?? 2), templateName: row.followup_template_name ?? null, templateLanguage: row.followup_template_language ?? "en_US", text: row.followup_text ?? null },
    sla: { replyDueMinutes: Number(row.sla_reply_due_minutes ?? 30), replyOverdueMinutes: Number(row.sla_reply_overdue_minutes ?? 120), handoffOverdueMinutes: Number(row.sla_handoff_overdue_minutes ?? 60) },
    capabilities: legacyCaps,
  };
}

/** Internal only: decrypts the provider key for the agent (chat). */
export function toAgentConfig(row: AiConfigRow): AgentConfig {
  return {
    provider: row.provider, model: row.model,
    apiKey: row.api_key_encrypted ? decryptSecret(row.api_key_encrypted) : null,
    baseUrl: row.base_url, systemPrompt: row.system_prompt, knowledge: row.knowledge,
    temperature: Number(row.temperature), handoffThreshold: row.handoff_threshold,
  };
}

export function resolvedToAgentConfig(legacy: AiConfigRow | null, cap: ResolvedCapability): AgentConfig {
  return {
    provider: cap.provider === "openai_compatible" ? "openai" : cap.provider,
    model: cap.model,
    apiKey: cap.apiKey,
    baseUrl: cap.baseUrl,
    systemPrompt: legacy?.system_prompt ?? null,
    knowledge: legacy?.knowledge ?? null,
    temperature: legacy ? Number(legacy.temperature) : 0.3,
    handoffThreshold: legacy?.handoff_threshold ?? 40,
  };
}

export async function getAiConfig(organizationId: string, userId: string | null): Promise<PublicAiConfig> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const legacy = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilities(organizationId, client);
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
  const baseUrl = input?.baseUrl !== undefined ? (input.baseUrl || null) : (row?.base_url ?? null);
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

export async function updateAiConfig(organizationId: string, userId: string, input: UpdateAiConfigInput): Promise<PublicAiConfig> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const existing = await getAiConfigRow(organizationId, client);
    if (input.autoReply === true && !existing?.auto_reply) throw badRequest('Use Enable auto-reply after a live provider check. Saving settings cannot activate automatic sending.');
    const providerChanged = input.provider !== undefined || input.model !== undefined || input.baseUrl !== undefined || input.apiKey !== undefined ||
      input.clearApiKey === true || input.enabled === false || input.capabilities?.chat !== undefined;

    // Upsert per-capability configs if provided
    if (input.capabilities) {
      for (const [cap, cfg] of Object.entries(input.capabilities)) {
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
    if (input.clearApiKey) apiKeyEncrypted = null;
    else if (input.apiKey && input.apiKey.trim().length > 0) apiKeyEncrypted = encryptSecret(input.apiKey.trim());

    const provider = input.provider ?? existing?.provider ?? "fallback";
    const model = input.model !== undefined ? input.model : existing?.model ?? null;
    const baseUrl = input.baseUrl !== undefined ? (input.baseUrl || null) : existing?.base_url ?? null;
    // Only enforce legacy LLM allowlist validation when explicitly configuring legacy chat provider
    if (input.provider !== undefined || input.baseUrl !== undefined) {
      if (provider === "fallback") {
        // allow null base
      } else if (provider === "openai" || provider === "anthropic" || provider === "gemini" || provider === "ollama") {
        try { approvedLlmBaseUrl(provider as "openai" | "anthropic" | "gemini" | "ollama", baseUrl); } catch (e) { /* allow custom endpoints in capability mode; legacy strictness best-effort */ if (input.provider !== undefined) throw e; }
      }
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
       [organizationId, input.enabled ?? existing?.enabled ?? true, providerChanged ? false : (input.autoReply ?? existing?.auto_reply ?? false), provider, model, apiKeyEncrypted, baseUrl, systemPrompt, knowledge, temperature, handoffThreshold, followupEnabled, followupDelayMinutes, followupMaxAttempts, followupTemplateName, followupTemplateLanguage, followupText, slaReplyDueMinutes, slaReplyOverdueMinutes, slaHandoffOverdueMinutes],
    );
    if(existing?.auto_reply && !rows[0].auto_reply) await cancelQueuedAiReplies(client,organizationId);

    await recordAudit({ organizationId, actorUserId: userId, action: "ai.config_updated", resourceType: "ai_config", resourceId: organizationId, metadata: { provider, enabled: input.enabled ?? existing?.enabled ?? true, capabilities: input.capabilities ? Object.keys(input.capabilities) : [] } }, client);

    const caps = await getResolvedCapabilities(organizationId, client);
    return toPublicAiConfig(rows[0] as AiConfigRow, caps);
  });
}

async function cancelQueuedAiReplies(client:pg.PoolClient,organizationId:string):Promise<number> {
  const jobs=await client.query(`UPDATE outbound_jobs j SET status='cancelled',lease_token=NULL,leased_until=NULL,last_error='AI_PAUSED',updated_at=now()
    FROM messages m WHERE j.message_id=m.id AND m.organization_id=$1 AND m.sender='ai' AND j.status IN ('pending','retry','claimed') RETURNING j.message_id`,[organizationId]);
  if(jobs.rows.length) await client.query(`UPDATE messages SET status='cancelled' WHERE organization_id=$1 AND id=ANY($2::uuid[]) AND status='queued'`,[organizationId,jobs.rows.map(r=>r.message_id)]);
  return jobs.rows.length;
}

/** Explicit workspace activation. A live provider probe must succeed; a fallback draft never qualifies. */
export async function setAiAutoReply(organizationId: string, userId: string, enabled: boolean) {
  if (!enabled) return withTenantTransaction(organizationId,userId,async client => {
    await client.query(`INSERT INTO ai_configs(organization_id,enabled,auto_reply,provider) VALUES($1,true,false,'fallback')
      ON CONFLICT(organization_id) DO UPDATE SET auto_reply=false,updated_at=now()`,[organizationId]);
    // Cancel unsent AI jobs only. Sending/unknown outcomes must be reconciled, never called cancelled.
    const cancelled=await cancelQueuedAiReplies(client,organizationId);
    await recordAudit({organizationId,actorUserId:userId,action:'ai.auto_reply_disabled',resourceType:'ai_config',resourceId:organizationId,metadata:{cancelledQueuedJobs:cancelled}},client);
    return {enabled:false,providerVerified:false,cancelledQueuedJobs:cancelled,message:'Automatic replies disabled. In-flight sends may still need provider reconciliation.'};
  });
  const snapshot=await withTenantTransaction(organizationId,userId,async client => {
    const row=await getAiConfigRow(organizationId,client);
    if(!row?.enabled || !row.api_key_encrypted && row.provider !== 'ollama' || row.provider === 'fallback')
      throw badRequest('Configure and save an enabled, working AI chat provider before enabling auto-reply. Rule-based drafts cannot auto-send.');
    return {provider:row.provider,model:row.model,apiKeyEncrypted:row.api_key_encrypted,baseUrl:row.base_url,updatedAt:(await client.query('SELECT updated_at FROM ai_configs WHERE organization_id=$1',[organizationId])).rows[0].updated_at};
  });
  const decision=await testAi(organizationId,userId,'Hello, I would like to know more about your business.');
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
    await recordAudit({organizationId,actorUserId:userId,action:'ai.auto_reply_enabled',resourceType:'ai_config',resourceId:organizationId,metadata:{provider:row.provider,model:row.model,providerVerified:true}},client);
    return {enabled:true,providerVerified:true,provider:row.provider,message:'Provider responded; automatic replies enabled for this workspace. Existing consent, handoff and WhatsApp window checks remain in force.'};
  });
}

/** Dry-run: returns the decision the agent would make for a sample message. */
export async function testAi(organizationId: string, userId: string | null, message: string, capability?: string): Promise<AgentDecision> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const configRow = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilities(organizationId, client);
    const chatCap = caps.find((c) => c.capability === "chat");
    const contentCap = caps.find((c) => c.capability === "content_text");
    const useCap = capability === "content_text" ? (contentCap || chatCap) : chatCap;
    const fallbackCap: ResolvedCapability = { capability: "chat", provider: "fallback", model: null, apiKey: null, baseUrl: null, enabled: true, source: "default" };
    // The default test must exercise the same legacy chat provider used by
    // inbound WhatsApp, not a separately resolved capability or fallback.
    const config = !capability && configRow
      ? toAgentConfig(configRow)
      : resolvedToAgentConfig(configRow, useCap || fallbackCap);

    let organizationName = "this business";
    try {
      const { rows: orgRows } = await client.query("SELECT name FROM organizations WHERE id = $1", [organizationId]);
      organizationName = (orgRows[0]?.name as string | undefined) ?? organizationName;
    } catch {
      // ignore and use fallback name
    }

    const inventoryContext = await getInventoryPromptContext(client).catch(() => null);
    const learnedContext = await getActiveLearnedKnowledgeContext(client).catch(() => null);
    const combinedContext = [inventoryContext, learnedContext].filter(Boolean).join("\n\n") || null;
    return decideReply({
      organizationName,
      contactName: null,
      campaignGoal: null,
      config: config.provider ? config : { provider: "fallback", model: null, apiKey: null, baseUrl: null, systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 },
      history: [],
      latestMessage: message,
      inventoryContext: combinedContext,
    });
  });
}

export async function getResolvedCapability(organizationId: string, userId: string | null, capability: CapabilityName): Promise<ResolvedCapability> {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const caps = await getResolvedCapabilities(organizationId, client);
    return caps.find((c) => c.capability === capability)!;
  });
}
