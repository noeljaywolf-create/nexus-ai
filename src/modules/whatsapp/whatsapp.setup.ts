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

/**
 * A broken/rotated stored secret must surface as secretError with a null secret, not throw:
 * public/health/listAccounts paths only need plaintext app_id/source, and secret consumers
 * (webhook signature/verify-token, account verification, diagnostics) already fail closed on null.
 */
function tryDecryptSecret(value: string | null | undefined): { value: string | null; secretError: boolean } {
  if (!value) return { value: null, secretError: false };
  try {
    return { value: decryptSecret(value), secretError: false };
  } catch {
    return { value: null, secretError: true };
  }
}

export interface WhatsappSetupSafe {
  appId: string | null;
  appSecret: string | null;
  verifyToken: string | null;
  source: "workspace" | "server";
  secretError: boolean;
}

export async function getWhatsappSetup(organizationId: string): Promise<WhatsappSetupSafe> {
  return withTenantTransaction(organizationId, null, async (client) => {
    const { rows } = await client.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1", [organizationId]);
    const row = rows[0];
    if (!row) {
      return {
        appId: env.WHATSAPP_APP_ID ?? null,
        appSecret: env.WHATSAPP_APP_SECRET ?? null,
        verifyToken: env.WHATSAPP_VERIFY_TOKEN ?? null,
        source: "server" as const,
        secretError: false,
      };
    }
    const appSecret = tryDecryptSecret(row.app_secret_encrypted as string | null);
    const verifyToken = tryDecryptSecret(row.verify_token_encrypted as string | null);
    return {
      appId: row.app_id as string,
      appSecret: appSecret.value,
      verifyToken: verifyToken.value,
      source: "workspace" as const,
      secretError: appSecret.secretError || verifyToken.secretError,
    };
  });
}

export async function getWhatsappSetupSafe(organizationId: string): Promise<WhatsappSetupSafe> {
  return getWhatsappSetup(organizationId);
}

/** App ID is stored in plaintext; controls save must not decrypt stored secrets it is not changing. */
export async function getWhatsappAppId(organizationId: string): Promise<string | null> {
  return withTenantTransaction(organizationId, null, async (client) => {
    const { rows } = await client.query("SELECT app_id FROM whatsapp_setup WHERE organization_id=$1", [organizationId]);
    return rows[0] ? (rows[0].app_id as string) : (env.WHATSAPP_APP_ID ?? null);
  });
}

export function toPublicWhatsappSetup(organizationId: string, setup: WhatsappSetupSafe) {
  return {
    appId: setup.appId,
    hasAppSecret: Boolean(setup.appSecret),
    hasVerifyToken: Boolean(setup.verifyToken),
    source: setup.source,
    secretError: Boolean(setup.secretError),
    // Workspace token is deliberately displayed only through the authenticated admin endpoint.
    verifyToken: setup.source === "workspace" ? setup.verifyToken : null,
    webhookPath: setup.source === "workspace" ? `/webhooks/whatsapp/${organizationId}` : "/webhooks/whatsapp",
  };
}

export async function publicWhatsappSetup(organizationId: string) {
  const setup = await getWhatsappSetupSafe(organizationId);
  return toPublicWhatsappSetup(organizationId, setup);
}

export async function saveWhatsappSetup(organizationId: string, userId: string, input: z.infer<typeof whatsappSetupSchema>) {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1 FOR UPDATE", [organizationId]);
    const previous = rows[0];
    if (!input.appSecret && (!previous || previous.app_id !== input.appId)) {
      throw badRequest("Enter the matching App Secret when setting up or changing your Meta App ID");
    }
    // Passthrough stored secrets unchanged; only newly supplied plaintext is encrypted.
    // Exception: the server-generated verify token is regenerated when the stored copy can
    // no longer be decrypted (e.g. key rotated), otherwise it would stay broken forever and
    // Meta could never re-verify the webhook with it.
    const previousVerifyToken = (previous?.verify_token_encrypted as string | null | undefined) ?? null;
    const verifyTokenEncrypted = !previousVerifyToken || tryDecryptSecret(previousVerifyToken).secretError
      ? encryptSecret(randomBytes(32).toString("hex"))
      : previousVerifyToken;
    await client.query(`INSERT INTO whatsapp_setup (organization_id, app_id, app_secret_encrypted, verify_token_encrypted)
      VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id) DO UPDATE SET
      app_id=EXCLUDED.app_id, app_secret_encrypted=EXCLUDED.app_secret_encrypted,
      verify_token_encrypted=EXCLUDED.verify_token_encrypted, updated_at=now()`,
    [organizationId, input.appId, input.appSecret ? encryptSecret(input.appSecret) : previous.app_secret_encrypted,
      verifyTokenEncrypted]);
    // Reverification is explicit after app credentials change; never claim an old verification remains valid.
    await client.query("UPDATE whatsapp_accounts SET verified_at=NULL, verified_app_id=NULL WHERE organization_id=$1", [organizationId]);
    await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.setup_saved", resourceType: "whatsapp_setup", metadata: { appId: input.appId } }, client);
  });
  return publicWhatsappSetup(organizationId);
}
