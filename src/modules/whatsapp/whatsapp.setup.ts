import { randomBytes } from "node:crypto";
import { z } from "zod";
import { withTenantTransaction } from "../../db.js";
import { env } from "../../config/env.js";
import { encryptSecret, decryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import { badRequest } from "../../errors.js";

export const whatsappSetupSchema = z.object({
  appId: z.string().trim().regex(/^\d+$/, "Meta App ID must contain only digits").max(100),
  appSecret: z.string().trim().regex(/^[a-f0-9]{32}$/i, "Meta App Secret must be 32 hexadecimal characters").optional(),
});

export async function getWhatsappSetup(organizationId: string) {
  return withTenantTransaction(organizationId, null, async (client) => {
    const { rows } = await client.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1", [organizationId]);
    const row = rows[0];
    return row ? {
      appId: row.app_id as string,
      appSecret: decryptSecret(row.app_secret_encrypted),
      verifyToken: decryptSecret(row.verify_token_encrypted),
      source: "workspace" as const,
    } : {
      appId: env.WHATSAPP_APP_ID ?? null,
      appSecret: env.WHATSAPP_APP_SECRET ?? null,
      verifyToken: env.WHATSAPP_VERIFY_TOKEN ?? null,
      source: "server" as const,
    };
  });
}

export async function publicWhatsappSetup(organizationId: string) {
  const setup = await getWhatsappSetup(organizationId);
  return {
    appId: setup.appId, hasAppSecret: Boolean(setup.appSecret), source: setup.source,
    // Workspace token is deliberately displayed only through the authenticated admin endpoint.
    verifyToken: setup.source === "workspace" ? setup.verifyToken : null,
    webhookPath: setup.source === "workspace" ? `/webhooks/whatsapp/${organizationId}` : "/webhooks/whatsapp",
  };
}

export async function saveWhatsappSetup(organizationId: string, userId: string, input: z.infer<typeof whatsappSetupSchema>) {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1 FOR UPDATE", [organizationId]);
    const previous = rows[0];
    if (!input.appSecret && (!previous || previous.app_id !== input.appId)) {
      throw badRequest("Enter the matching App Secret when setting up or changing your Meta App ID");
    }
    await client.query(`INSERT INTO whatsapp_setup (organization_id, app_id, app_secret_encrypted, verify_token_encrypted)
      VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id) DO UPDATE SET
      app_id=EXCLUDED.app_id, app_secret_encrypted=EXCLUDED.app_secret_encrypted, updated_at=now()`,
    [organizationId, input.appId, input.appSecret ? encryptSecret(input.appSecret) : previous.app_secret_encrypted,
      previous?.verify_token_encrypted ?? encryptSecret(randomBytes(32).toString("hex"))]);
    // Reverification is explicit after app credentials change; never claim an old verification remains valid.
    await client.query("UPDATE whatsapp_accounts SET verified_at=NULL, verified_app_id=NULL WHERE organization_id=$1", [organizationId]);
    await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.setup_saved", resourceType: "whatsapp_setup", metadata: { appId: input.appId } }, client);
  });
  return publicWhatsappSetup(organizationId);
}
