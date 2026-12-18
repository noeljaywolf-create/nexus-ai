import { withTenantTransaction } from "../../db.js";
import { env } from "../../config/env.js";
import { decryptSecret } from "../../utils/crypto.js";
import { getAiBudgetSnapshot, getMediaUsageSummary } from "../ai/ai-budget.js";

/**
 * Settings discovery: a single, tenant-scoped, REDACTED view of an
 * organization's configuration for the internal AI assistant and MCP.
 *
 * Secrets are never returned. Credential fields are reduced to booleans
 * ("configured") by inspecting key PRESENCE only; values are never read into
 * the response. Each entry declares whether the AI may modify it and which
 * permission is required, so the assistant can explain what it can and
 * cannot change instead of guessing.
 */

export type SettingSource = "organization" | "members" | "ai" | "whatsapp" | "marketing" | "automation" | "integration" | "budget";

export interface SettingEntry {
  key: string;
  label: string;
  value: string | number | boolean | null | Array<string | number>;
  description: string;
  source: SettingSource;
  redacted?: boolean;
  aiCanModify: boolean;
  requiredPermission: string;
  updatedAt?: string | null;
}

export interface SettingsDiscovery {
  categories: Record<SettingSource, SettingEntry[]>;
  generatedAt: string;
}

const entry = (e: Omit<SettingEntry, "aiCanModify" | "requiredPermission"> & { aiCanModify?: boolean; requiredPermission?: string }): SettingEntry => ({
  aiCanModify: false, requiredPermission: "audit:read", ...e,
});

function secretFlags(json: unknown): string[] {
  if (!json || typeof json !== "object") return [];
  return Object.entries(json as Record<string, unknown>)
    .filter(([, v]) => typeof v === "string" && v.length > 0)
    .map(([k]) => k)
    .sort();
}

export async function discoverSettings(organizationId: string, userId: string | null): Promise<SettingsDiscovery> {
  const categories: SettingsDiscovery["categories"] = { organization: [], members: [], ai: [], whatsapp: [], marketing: [], automation: [], integration: [], budget: [] };

  await withTenantTransaction(organizationId, userId, async (client) => {
    const org = (await client.query(`SELECT name, email, created_at FROM organizations WHERE id=$1`, [organizationId])).rows[0] ?? {};
    categories.organization.push(
      entry({ key: "organization.name", label: "Workspace name", value: (org.name as string) ?? null, description: "Displayed name of this workspace.", source: "organization" }),
      entry({ key: "organization.email", label: "Workspace email", value: (org.email as string) ?? null, description: "Account email for the workspace.", source: "organization" }),
      entry({ key: "organization.createdAt", label: "Workspace created", value: org.created_at ? new Date(org.created_at).toISOString() : null, description: "When this workspace was created.", source: "organization" }),
    );

    const members = await client.query(
      `SELECT m.role, u.full_name, u.email, m.created_at FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.organization_id=$1 ORDER BY m.role, u.email LIMIT 100`,
      [organizationId],
    );
    const roles = members.rows.reduce<Record<string, number>>((acc, r) => { const role = String(r.role); acc[role] = (acc[role] ?? 0) + 1; return acc; }, {});
    categories.members.push(
      entry({ key: "members.total", label: "Members", value: members.rows.length, description: "People with access to this workspace.", source: "members", requiredPermission: "member:update" }),
      ...Object.entries(roles).map(([role, count]) => entry({ key: `members.role.${role}`, label: `Members with role ${role}`, value: count, description: "Role counts determine who can administer the workspace.", source: "members", requiredPermission: "member:update" })),
    );

    const ai = (await client.query(`SELECT provider, model, enabled, auto_reply, base_url, (api_key_encrypted IS NOT NULL) AS has_key, temperature, handoff_threshold FROM ai_configs WHERE organization_id=$1`, [organizationId])).rows[0];
    categories.ai.push(
      entry({ key: "ai.provider", label: "Chat AI provider", value: (ai?.provider as string) ?? null, description: "Provider used for chat replies (single source of truth for inbound AI).", source: "ai", aiCanModify: false }),
      entry({ key: "ai.model", label: "Chat AI model", value: (ai?.model as string) ?? null, description: "Model id used for chat replies.", source: "ai" }),
      entry({ key: "ai.enabled", label: "AI enabled", value: Boolean(ai?.enabled), description: "Whether AI features are enabled for the workspace.", source: "ai" }),
      entry({ key: "ai.autoReply", label: "Auto-reply", value: Boolean(ai?.auto_reply), description: "Whether AI may send automatic replies (consent/window/handoff checks still apply).", source: "ai" }),
      entry({ key: "ai.apiKeyConfigured", label: "AI key configured", value: Boolean(ai?.has_key), description: "Whether a provider key is stored. The key itself is never exposed.", source: "ai", redacted: true }),
      entry({ key: "ai.customBaseUrl", label: "Custom AI base URL", value: Boolean(ai?.base_url), description: "Whether a custom (operator-approved) AI endpoint is set.", source: "ai" }),
      entry({ key: "ai.handoffThreshold", label: "Handoff threshold", value: ai?.handoff_threshold == null ? null : Number(ai.handoff_threshold), description: "Score at which AI hands a conversation to a person.", source: "ai" }),
    );
    const caps = await client.query(`SELECT capability, provider, model, enabled, (api_key_encrypted IS NOT NULL) AS has_key FROM ai_capability_configs WHERE organization_id=$1 ORDER BY capability`, [organizationId]);
    for (const c of caps.rows) {
      categories.ai.push(entry({ key: `ai.capability.${c.capability}`, label: `AI capability: ${c.capability}`, value: `${c.provider as string}${c.model ? ` / ${c.model as string}` : ""} · ${c.enabled ? "enabled" : "disabled"} · key ${c.has_key ? "configured" : "missing"}`, description: "Capability-specific provider override (text, image, video).", source: "ai", redacted: true }));
    }

    const waSetup = (await client.query(`SELECT app_id, (app_secret_encrypted IS NOT NULL) AS has_app_secret, (verify_token_encrypted IS NOT NULL) AS has_verify_token FROM whatsapp_setup WHERE organization_id=$1`, [organizationId])).rows[0];
    const waAccounts = await client.query(`SELECT display_phone, status, verified_at FROM whatsapp_accounts WHERE organization_id=$1 ORDER BY created_at LIMIT 20`, [organizationId]);
    const waControls = (await client.query(`SELECT send_mode, receive_enabled FROM whatsapp_controls WHERE organization_id=$1`, [organizationId])).rows[0];
    categories.whatsapp.push(
      entry({ key: "whatsapp.appConfigured", label: "WhatsApp app credentials", value: Boolean(waSetup?.app_id && waSetup?.has_app_secret && waSetup?.has_verify_token), description: "Whether app id/secret/verify token are stored (values are never exposed).", source: "whatsapp", redacted: true, requiredPermission: "whatsapp:manage" }),
      entry({ key: "whatsapp.accounts", label: "Connected WhatsApp numbers", value: waAccounts.rows.map((a) => `${String(a.display_phone ?? "unknown")} (${a.status as string}${a.verified_at ? ", verified" : ", unverified"})`), description: "Numbers registered to this workspace.", source: "whatsapp", requiredPermission: "whatsapp:manage" }),
      entry({ key: "whatsapp.sendMode", label: "WhatsApp send mode (workspace control)", value: (waControls?.send_mode as string) ?? "default", description: `Effective delivery is also gated by the deployment (env ${env.WHATSAPP_SEND_MODE}) and the platform live gate.`, source: "whatsapp", requiredPermission: "whatsapp:manage" }),
      entry({ key: "whatsapp.receiveEnabled", label: "Receiving enabled", value: waControls?.receive_enabled ?? true, description: "Whether inbound messages are processed.", source: "whatsapp", requiredPermission: "whatsapp:manage" }),
    );

    const integrations = await client.query(`SELECT provider, config, secrets_encrypted FROM marketing_integrations WHERE organization_id=$1 ORDER BY provider`, [organizationId]);
    for (const row of integrations.rows) {
      const config = (row.config ?? {}) as Record<string, unknown>;
      const safeConfig: Record<string, string> = {};
      for (const key of ["propertyId", "measurementId", "propertyDisplayName", "adAccountId", "accountName", "siteUrl", "datasetId", "customerId"]) {
        if (config[key] != null && typeof config[key] !== "object") safeConfig[key] = String(config[key]);
      }
      let secretNames: string[] = [];
      try { secretNames = secretFlags(JSON.parse(decryptSecret(row.secrets_encrypted as string))); } catch { secretNames = []; }
      categories.integration.push(entry({
        key: `integration.${row.provider}`,
        label: `Integration: ${row.provider}`,
        value: `${Object.entries(safeConfig).map(([k, v]) => `${k}=${v}`).join(" · ") || "no public configuration"} · credentials configured for: ${secretNames.join(", ") || "none"}`,
        description: "Connection metadata only; tokens and secrets are never exposed to the AI.",
        source: "integration", redacted: true, requiredPermission: "integration:manage",
        updatedAt: (config.updatedAt as string | undefined) ?? null,
      }));
    }

    const policy = (await client.query(`SELECT action_rules, approval_spend_threshold_cents, auto_publish_content, auto_send_broadcasts, auto_manage_ads, updated_at FROM automation_policies WHERE organization_id=$1`, [organizationId])).rows[0];
    categories.automation.push(
      entry({ key: "automation.approvalSpendThresholdCents", label: "Approval spend threshold (cents)", value: Number(policy?.approval_spend_threshold_cents ?? 0), description: "Spend above this needs approval (0 = policy default).", source: "automation", requiredPermission: "approval:policy" }),
      entry({ key: "automation.autoPublishContent", label: "Auto-publish content", value: Boolean(policy?.auto_publish_content), description: "When on, content recording skips approval.", source: "automation", requiredPermission: "approval:policy" }),
      entry({ key: "automation.autoSendBroadcasts", label: "Auto-send broadcasts", value: Boolean(policy?.auto_send_broadcasts), description: "When on, bulk messaging skips approval.", source: "automation", requiredPermission: "approval:policy" }),
      entry({ key: "automation.autoManageAds", label: "Auto-manage ads", value: Boolean(policy?.auto_manage_ads), description: "When on, ad actions within the spend threshold skip approval.", source: "automation", requiredPermission: "approval:policy" }),
      entry({ key: "automation.updatedAt", label: "Policy last updated", value: policy?.updated_at ? new Date(policy.updated_at).toISOString() : null, description: "When automation policy last changed (audited).", source: "automation", requiredPermission: "approval:read" }),
    );
    for (const [action, rule] of Object.entries((policy?.action_rules ?? {}) as Record<string, { mode?: string; spendCapCents?: number }>)) {
      categories.automation.push(entry({ key: `automation.rule.${action}`, label: `Rule: ${action}`, value: `${rule.mode ?? "default"}${rule.spendCapCents != null ? ` · cap ${rule.spendCapCents} cents` : ""}`, description: "Per-action automation mode.", source: "automation", requiredPermission: "approval:policy" }));
    }

    // Budget/media reads reuse THIS transaction: nested transactions would
    // each borrow another pool connection (pool exhaustion under parallel AI
    // tool calls).
    const budget = await getAiBudgetSnapshot(organizationId, userId, client);
    const media = await getMediaUsageSummary(organizationId, userId, client);
    categories.budget.push(
      entry({ key: "budget.tokensPerMonth", label: "AI token budget / month", value: budget.budgetTokensPerMonth, description: "Operator-set monthly token cap (0 = unlimited).", source: "budget", requiredPermission: "ai:manage" }),
      entry({ key: "budget.settledThisMonth", label: "AI tokens used this month", value: budget.settledTokensThisMonth, description: "Settled provider-reported usage.", source: "budget", requiredPermission: "ai:manage" }),
      entry({ key: "budget.reservedActive", label: "Tokens reserved by in-flight calls", value: budget.reservedTokensActive, description: "Held by active reservations (expire after 10 minutes if abandoned).", source: "budget", requiredPermission: "ai:manage" }),
      entry({ key: "budget.remaining", label: "Remaining tokens", value: budget.remainingTokens, description: "Budget minus settled and reserved tokens (null = unlimited).", source: "budget", requiredPermission: "ai:manage" }),
      entry({ key: "media.eventsThisMonth", label: "Media operations this month", value: media.eventsThisMonth, description: "Stored inbound media and generated assets, metered per tenant.", source: "budget", requiredPermission: "ai:manage" }),
      entry({ key: "media.bytesThisMonth", label: "Media bytes stored this month", value: media.totalBytesThisMonth, description: "Bytes attributed to successfully stored media only.", source: "budget", requiredPermission: "ai:manage" }),
    );
  });

  return { categories, generatedAt: new Date().toISOString() };
}
