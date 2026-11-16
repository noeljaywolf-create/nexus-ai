import type pg from "pg";
import { withTenantTransaction } from "../../db.js";
import { conflict, notFound } from "../../errors.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";
import { recordAudit } from "../audit/audit.service.js";
import type { ConnectAccountInput } from "./whatsapp.schemas.js";
import { env } from "../../config/env.js";
import { verifyWhatsAppAccount } from "./whatsapp.verification.js";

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
  const verification = await verifyWhatsAppAccount(input);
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
      return toPublic(rows[0] as Record<string, unknown>);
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
      return toPublic(rows[0] as Record<string, unknown>);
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
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `SELECT id, phone_number_id, waba_id, display_phone, status, verified_at, verified_app_id
       FROM whatsapp_accounts ORDER BY created_at`,
    );
    return rows.map((row) => toPublic(row as Record<string, unknown>));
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
       AND ($3::boolean OR (verified_at IS NOT NULL AND verified_app_id = $4))
     LIMIT 1`,
    [organizationId, phoneNumberId, env.WHATSAPP_SEND_MODE === "log", env.WHATSAPP_APP_ID ?? null],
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
       AND ($3::boolean OR (verified_at IS NOT NULL AND verified_app_id = $4))
     LIMIT 1`,
    [organizationId, accountId, env.WHATSAPP_SEND_MODE === "log", env.WHATSAPP_APP_ID ?? null],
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
       AND ($2::boolean OR (verified_at IS NOT NULL AND verified_app_id = $3))
     ORDER BY created_at
     LIMIT 1`,
    [organizationId, env.WHATSAPP_SEND_MODE === "log", env.WHATSAPP_APP_ID ?? null],
  );
  return (rows[0] as WhatsappAccountRow | undefined) ?? null;
}

export function accountAccessToken(account: WhatsappAccountRow): string {
  return decryptSecret(account.access_token_encrypted);
}

function toPublic(row: Record<string, unknown>): PublicWhatsappAccount {
  return {
    id: row.id as string,
    phoneNumberId: row.phone_number_id as string,
    wabaId: (row.waba_id as string | null) ?? null,
    displayPhone: (row.display_phone as string | null) ?? null,
    status: row.status as string,
    verified: Boolean(row.verified_at) && row.verified_app_id === env.WHATSAPP_APP_ID,
    verifiedAt: row.verified_at ? (row.verified_at as Date).toISOString() : null,
  };
}
