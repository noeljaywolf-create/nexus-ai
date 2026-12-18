import { withTenantTransaction } from "../../db.js";
import { env } from "../../config/env.js";
import { buildReadiness, type ProfileId, type ReadinessFacts } from "./onboarding.model.js";
import { chatProviderIds } from "../../config/provider-catalogue.js";
import { effectiveWhatsappSendMode } from "../whatsapp/whatsapp.controls.js";

export async function getOnboardingReadiness(orgId: string, userId: string, profile: ProfileId) {
  return withTenantTransaction(orgId, userId, async client => {
    // Project only booleans/control values: never load, decrypt or return credentials or business text.
    const { rows } = await client.query(`
      SELECT
        EXISTS(SELECT 1 FROM whatsapp_setup WHERE organization_id=$1) AS workspace_setup,
        EXISTS(SELECT 1 FROM whatsapp_setup WHERE organization_id=$1 AND app_id <> '' AND app_secret_encrypted <> '' AND verify_token_encrypted <> '') AS workspace_app,
        EXISTS(SELECT 1 FROM whatsapp_accounts a WHERE a.organization_id=$1 AND a.status='active'
          AND a.access_token_encrypted <> '' AND a.verified_at IS NOT NULL
          AND a.verified_app_id=COALESCE((SELECT app_id FROM whatsapp_setup WHERE organization_id=$1), $2)) AS account_verified,
        EXISTS(SELECT 1 FROM ai_configs WHERE organization_id=$1 AND length(trim(COALESCE(knowledge,'')))>0) AS knowledge_present,
        EXISTS(SELECT 1 FROM inventory_items WHERE organization_id=$1 AND status='active') AS inventory_present,
        EXISTS(SELECT 1 FROM ai_configs WHERE organization_id=$1 AND enabled AND provider IN (${chatProviderIds().filter((p) => p !== "fallback").map((p) => `'${p}'`).join(",")})
          AND CASE WHEN provider='ollama' THEN base_url IS NOT NULL AND base_url <> '' ELSE api_key_encrypted IS NOT NULL AND api_key_encrypted <> '' END) AS ai_configured,
         COALESCE((SELECT auto_reply AND enabled FROM ai_configs WHERE organization_id=$1),false) AS auto_reply,
        (SELECT send_mode FROM whatsapp_controls WHERE organization_id=$1) AS raw_send_mode,
        (SELECT live_enabled_at FROM whatsapp_controls WHERE organization_id=$1) AS live_enabled_at,
        (SELECT armed_at FROM whatsapp_platform_live_gate WHERE id=true) AS gate_armed_at,
        COALESCE((SELECT receive_enabled FROM whatsapp_controls WHERE organization_id=$1),true) AS receive_enabled
    `, [orgId, env.WHATSAPP_APP_ID ?? null]);
    // NOTE: send mode is applied in JS below from env + DB columns; it is not a query parameter.
    const row = rows[0]!;
    const facts: ReadinessFacts = {
      setupSource: row.workspace_setup ? "workspace" : "platform",
      appConfigured: row.workspace_setup ? row.workspace_app : Boolean(env.WHATSAPP_APP_ID && env.WHATSAPP_APP_SECRET && env.WHATSAPP_VERIFY_TOKEN),
      accountVerified: row.account_verified, knowledgePresent: row.knowledge_present,
      inventoryPresent: row.inventory_present, aiConfigured: row.ai_configured,
      autoReply: row.auto_reply,
      // Effective mode (platform env + gate + activation), never the raw DB column.
      sendMode: effectiveWhatsappSendMode(env.WHATSAPP_SEND_MODE, row.raw_send_mode ?? null, Boolean(row.live_enabled_at && row.gate_armed_at && new Date(row.live_enabled_at) >= new Date(row.gate_armed_at))),
      receiveEnabled: row.receive_enabled,
    };
    return buildReadiness(profile, facts);
  });
}
