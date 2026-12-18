import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import type { ConnectAccountInput } from "./whatsapp.schemas.js";
import { env } from "../../config/env.js";
import { verifyWhatsAppAccount } from "./whatsapp.verification.js";
import { getWhatsappSetup } from "./whatsapp.setup.js";
import { getWhatsappControls } from './whatsapp.controls.js';

/** A rotated/legacy/corrupt stored credential is a recoverable state, not an internal fault. */
function tryDecrypt(value: string | null | undefined): string | null {
  if (!value) return null;
  try { return decryptSecret(value); } catch { return null; }
}
function requireDecrypt(value: string | null | undefined, message: string): string {
  const decrypted = tryDecrypt(value);
  if (decrypted === null) throw conflict(message);
  return decrypted;
}

export interface WhatsappAccountRow {
  id: string;
  organization_id: string;
  phone_number_id: string;
  waba_id: string | null;
  display_phone: string | null;
  access_token_encrypted: string;
  status: string;
}

export interface PublicWhatsappAccount {
  id: string;
  phoneNumberId: string;
  wabaId: string | null;
  displayPhone: string | null;
  status: string;
  verified: boolean;
  verifiedAt: string | null;
}

export async function connectAccount(
  organizationId: string,
  userId: string,
  input: ConnectAccountInput,
): Promise<PublicWhatsappAccount> {
  const setup = await getWhatsappSetup(organizationId);
  const verification = await verifyWhatsAppAccount(input, { appId: setup.appId, appSecret: setup.appSecret });
  const encrypted = encryptSecret(input.accessToken);

  return withTenantTransaction(organizationId, userId, async (client) => {
    const existing = await client.query(
      "SELECT id FROM whatsapp_accounts WHERE phone_number_id = $1",
      [input.phoneNumberId],
    );

    if (existing.rows.length > 0) {
      const { rows } = await client.query(
        `UPDATE whatsapp_accounts
         SET waba_id = $1, display_phone = $2,
             access_token_encrypted = $3, status = 'active', updated_at = now(),
             verified_at = $5, verified_app_id = $6
         WHERE phone_number_id = $4
           RETURNING id, phone_number_id, waba_id, display_phone, status, verified_at, verified_app_id`,
        [
          input.wabaId ?? null,
          verification.displayPhone,
          encrypted,
          input.phoneNumberId,
          verification.verifiedAt,
          verification.appId,
        ],
      );
      await recordAudit(
        {
          organizationId,
          actorUserId: userId,
          action: "whatsapp.account_updated",
          resourceType: "whatsapp_account",
          resourceId: rows[0]?.id as string,
          metadata: { phoneNumberId: input.phoneNumberId, ownershipVerified: Boolean(verification.verifiedAt), verifiedAppId: verification.appId },
        },
        client,
      );
      return toPublic(rows[0] as Record<string, unknown>, setup.appId);
    }

    try {
      const { rows } = await client.query(
        `INSERT INTO whatsapp_accounts
           (organization_id, phone_number_id, waba_id, display_phone,
             access_token_encrypted, verified_at, verified_app_id)
          VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, phone_number_id, waba_id, display_phone, status, verified_at, verified_app_id`,
        [
          organizationId,
          input.phoneNumberId,
          input.wabaId ?? null,
          verification.displayPhone,
          encrypted,
          verification.verifiedAt,
          verification.appId,
        ],
      );
      await recordAudit(
        {
          organizationId,
          actorUserId: userId,
          action: "whatsapp.account_connected",
          resourceType: "whatsapp_account",
          resourceId: rows[0]?.id as string,
          metadata: { phoneNumberId: input.phoneNumberId, ownershipVerified: Boolean(verification.verifiedAt), verifiedAppId: verification.appId },
        },
        client,
      );
      return toPublic(rows[0] as Record<string, unknown>, setup.appId);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw conflict(
          "This WhatsApp number is already connected to another organization",
        );
      }
      throw error;
    }
  });
}

export async function listAccounts(
  organizationId: string,
  userId: string | null,
): Promise<PublicWhatsappAccount[]> {
  const setup = await getWhatsappSetup(organizationId);
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT id, phone_number_id, waba_id, display_phone, status, verified_at, verified_app_id
       FROM whatsapp_accounts ORDER BY created_at`,
    );
    return rows.map((row) => toPublic(row as Record<string, unknown>, setup.appId));
  });
}

/** Verify saved credentials against Meta without sending a message or changing send mode. */
export async function verifyAccount(organizationId: string, userId: string, accountId: string) {
  const setup = await getWhatsappSetup(organizationId);
  const account = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT * FROM whatsapp_accounts WHERE id=$1", [accountId]);
    if (!rows[0]) throw notFound("WhatsApp account not found");
    return rows[0];
  });
  if (setup.secretError) throw conflict('Stored Meta app credentials cannot be read. Reconfigure WhatsApp setup before verifying an account.');
  const verification = await verifyWhatsAppAccount({
    phoneNumberId: account.phone_number_id,
    accessToken: requireDecrypt(account.access_token_encrypted, 'Stored WhatsApp credentials cannot be read. Reconnect the account before verification.'),
    ...(account.waba_id ? { wabaId: account.waba_id } : {}),
  }, { force: true, appId: setup.appId, appSecret: setup.appSecret });
  return withTenantTransaction(organizationId, userId, async (client) => {
    const config = await client.query("SELECT * FROM whatsapp_setup WHERE organization_id=$1 FOR UPDATE", [organizationId]);
    const current = config.rows[0];
    if ((current?.app_id ?? env.WHATSAPP_APP_ID ?? null) !== setup.appId ||
        (current ? tryDecrypt(current.app_secret_encrypted) : env.WHATSAPP_APP_SECRET ?? null) !== setup.appSecret) {
      throw conflict("Meta app settings changed during verification. Please verify again.");
    }
    const { rows } = await client.query(`UPDATE whatsapp_accounts SET verified_at=$2, verified_app_id=$3,
      display_phone=COALESCE($4,display_phone), updated_at=now()
      WHERE id=$1 AND access_token_encrypted=$5 AND waba_id IS NOT DISTINCT FROM $6 RETURNING *`,
    [accountId, verification.verifiedAt, verification.appId, verification.displayPhone, account.access_token_encrypted, account.waba_id]);
    if (!rows[0]) throw conflict("Account changed during verification. Please verify again.");
    await recordAudit({ organizationId, actorUserId: userId, action: "whatsapp.account_verified", resourceType: "whatsapp_account", resourceId: accountId, metadata: { appId: setup.appId } }, client);
    return toPublic(rows[0], setup.appId);
  });
}

export async function removeAccount(
  organizationId: string,
  userId: string,
  accountId: string,
): Promise<void> {
  await withTenantTransaction(organizationId, userId, async (client) => {
    const { rowCount } = await client.query(
      "DELETE FROM whatsapp_accounts WHERE id = $1",
      [accountId],
    );
    if (!rowCount) throw notFound("WhatsApp account not found");
    await recordAudit(
      {
        organizationId,
        actorUserId: userId,
        action: "whatsapp.account_removed",
        resourceType: "whatsapp_account",
        resourceId: accountId,
        metadata: {},
      },
      client,
    );
  });
}

/** Account that received a webhook, resolved inside the tenant transaction. */
export async function getAccountByPhoneNumberId(
  organizationId: string,
  phoneNumberId: string,
  client: pg.PoolClient,
): Promise<WhatsappAccountRow | null> {
  const { rows } = await client.query(
    `SELECT id, organization_id, phone_number_id, waba_id, display_phone,
            access_token_encrypted, status
     FROM whatsapp_accounts
     WHERE organization_id = $1 AND phone_number_id = $2 AND status = 'active'
        AND ($3::boolean OR (verified_at IS NOT NULL AND verified_app_id = COALESCE((SELECT app_id FROM whatsapp_setup WHERE organization_id=$1),$4)))
     LIMIT 1`,
    [organizationId, phoneNumberId, (await getWhatsappControls(organizationId, client)).sendMode === 'log', env.WHATSAPP_APP_ID ?? null],
  );
  return (rows[0] as WhatsappAccountRow | undefined) ?? null;
}

/**
 * Loads the active account a conversation belongs to. A missing/inactive
 * linked account must fail closed, never silently route to another number.
 */
export async function getAccountById(
  organizationId: string,
  accountId: string,
  client: pg.PoolClient,
): Promise<WhatsappAccountRow | null> {
  const { rows } = await client.query(
    `SELECT id, organization_id, phone_number_id, waba_id, display_phone,
            access_token_encrypted, status
     FROM whatsapp_accounts
     WHERE organization_id = $1 AND id = $2 AND status = 'active'
        AND ($3::boolean OR (verified_at IS NOT NULL AND verified_app_id = COALESCE((SELECT app_id FROM whatsapp_setup WHERE organization_id=$1),$4)))
     LIMIT 1`,
    [organizationId, accountId, (await getWhatsappControls(organizationId, client)).sendMode === 'log', env.WHATSAPP_APP_ID ?? null],
  );
  return (rows[0] as WhatsappAccountRow | undefined) ?? null;
}

/** First active account for the org — the fallback for older conversations. */
export async function getActiveAccount(
  organizationId: string,
  client: pg.PoolClient,
): Promise<WhatsappAccountRow | null> {
  const { rows } = await client.query(
    `SELECT id, organization_id, phone_number_id, waba_id, display_phone,
            access_token_encrypted, status
     FROM whatsapp_accounts
     WHERE organization_id = $1 AND status = 'active'
        AND ($2::boolean OR (verified_at IS NOT NULL AND verified_app_id = COALESCE((SELECT app_id FROM whatsapp_setup WHERE organization_id=$1),$3)))
     ORDER BY created_at
     LIMIT 1`,
    [organizationId, (await getWhatsappControls(organizationId, client)).sendMode === 'log', env.WHATSAPP_APP_ID ?? null],
  );
  return (rows[0] as WhatsappAccountRow | undefined) ?? null;
}

export function accountAccessToken(account: WhatsappAccountRow): string {
  return requireDecrypt(account.access_token_encrypted, 'Stored WhatsApp credentials cannot be read. Reconnect the account before sending.');
}

function toPublic(row: Record<string, unknown>, appId: string | null = env.WHATSAPP_APP_ID ?? null): PublicWhatsappAccount {
  return {
    id: row.id as string,
    phoneNumberId: row.phone_number_id as string,
    wabaId: (row.waba_id as string | null) ?? null,
    displayPhone: (row.display_phone as string | null) ?? null,
    status: row.status as string,
    verified: Boolean(row.verified_at) && Boolean(appId) && row.verified_app_id === appId,
    verifiedAt: row.verified_at ? (row.verified_at as Date).toISOString() : null,
  };
}
