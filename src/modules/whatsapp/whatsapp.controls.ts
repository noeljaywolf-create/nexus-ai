import type pg from 'pg';
import { pool, withTenantTransaction } from '../../db.js';
import { env } from '../../config/env.js';
import { badRequest, conflict } from '../../errors.js';
import { recordAudit } from '../audit/audit.service.js';
import { getWhatsappAppId } from './whatsapp.setup.js';

export interface WhatsappControls {
  sendMode: 'log' | 'live';
  receiveEnabled: boolean;
  liveEnabledAt: Date | null;
}

/** Platform live is only an ability; every tenant must explicitly opt in. */
export function effectiveWhatsappSendMode(platformMode: 'log' | 'live', configuredMode: 'log' | 'live' | null, activatedAfterArm: boolean): 'log' | 'live' {
  return platformMode === 'live' && configuredMode === 'live' && activatedAfterArm ? 'live' : 'log';
}

export async function platformLiveAvailable(client?: pg.PoolClient): Promise<boolean> {
  if (env.WHATSAPP_SEND_MODE !== 'live') return false;
  const {rows} = await (client ?? pool).query('SELECT armed_at FROM whatsapp_platform_live_gate WHERE id=true');
  return rows[0]?.armed_at != null;
}

/** Called before listening: a log-mode process permanently revokes older activations. */
export async function revokePlatformLiveOnLogStartup(): Promise<void> {
  if (env.WHATSAPP_SEND_MODE === 'log') {
    try {
      await pool.query('SELECT whatsapp_revoke_platform_live()');
    } catch {
      // Function may not exist in older/different database setups; ignore in log mode
    }
  }
}

export function outboundModeForJob(controls: WhatsappControls, createdAfterActivation: boolean): 'log' | 'live' {
  return controls.sendMode === 'live' && createdAfterActivation
    ? 'live' : 'log';
}

export async function getWhatsappControls(organizationId: string, client?: pg.PoolClient): Promise<WhatsappControls> {
  const read = async (c: pg.PoolClient) => {
    // Compare timestamps in PostgreSQL, retaining microsecond precision at the activation boundary.
    const {rows} = await c.query(`SELECT wc.send_mode, wc.receive_enabled, wc.live_enabled_at,
      (wc.live_enabled_at >= gate.armed_at) AS activated_after_arm
      FROM whatsapp_platform_live_gate gate
      LEFT JOIN whatsapp_controls wc ON wc.organization_id=$1 WHERE gate.id=true`, [organizationId]);
    const liveEnabledAt = (rows[0]?.live_enabled_at as Date | null | undefined) ?? null;
    return {sendMode: effectiveWhatsappSendMode(env.WHATSAPP_SEND_MODE, rows[0]?.send_mode ?? null, rows[0]?.activated_after_arm === true),
      receiveEnabled: rows[0]?.receive_enabled ?? true, liveEnabledAt};
  };
  return client ? read(client) : withTenantTransaction(organizationId, null, read);
}

export async function saveWhatsappControls(organizationId: string, userId: string | null, input: {sendMode: 'log' | 'live'; receiveEnabled: boolean}) {
  // Only the plaintext app_id is needed here; do not decrypt stored app_secret/verify_token.
  const appId = await getWhatsappAppId(organizationId);
  return withTenantTransaction(organizationId, userId, async client => {
    // Serializes simultaneous activations for the same tenant, including its first controls row.
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 9043))', [organizationId]);
    const current = await client.query(`SELECT send_mode,
      (live_enabled_at >= (SELECT armed_at FROM whatsapp_platform_live_gate WHERE id=true)) AS still_active
      FROM whatsapp_controls WHERE organization_id=$1 FOR UPDATE`, [organizationId]);
    if (input.sendMode === 'live') {
      if (!await platformLiveAvailable(client)) throw badRequest('Platform live delivery has not been armed by an operator.');
      const {rows} = await client.query("SELECT id FROM whatsapp_accounts WHERE organization_id=$1 AND status='active' AND verified_at IS NOT NULL AND verified_app_id=$2 LIMIT 1", [organizationId, appId]);
      if (!rows.length) throw badRequest('Verify an active WhatsApp account for the current Meta app before enabling real sending');
      if (current.rows[0]?.send_mode !== 'live' || current.rows[0]?.still_active !== true) {
        const pending = await client.query(`SELECT 1 FROM outbound_jobs
          WHERE organization_id=$1 AND status IN ('pending','retry','claimed','sending','unknown') LIMIT 1`, [organizationId]);
        if (pending.rowCount) throw conflict('Review and clear unresolved outbound jobs before enabling live delivery. Old queued replies must not be released to Meta.');
      }
    }
    await client.query(`INSERT INTO whatsapp_controls (organization_id,send_mode,receive_enabled,live_enabled_at)
      VALUES ($1,$2,$3,CASE WHEN $2='live' THEN clock_timestamp() ELSE NULL END)
      ON CONFLICT (organization_id) DO UPDATE SET send_mode=$2,receive_enabled=$3,
        live_enabled_at=CASE WHEN $2='log' THEN NULL
          WHEN whatsapp_controls.send_mode='live' AND whatsapp_controls.live_enabled_at IS NOT NULL
            AND whatsapp_controls.live_enabled_at >= (SELECT armed_at FROM whatsapp_platform_live_gate WHERE id=true)
            THEN whatsapp_controls.live_enabled_at ELSE clock_timestamp() END,
        updated_at=now()`, [organizationId,input.sendMode,input.receiveEnabled]);
    await recordAudit({organizationId,actorUserId:userId,action:'whatsapp.controls_updated',resourceType:'whatsapp_controls',resourceId:organizationId,metadata:input}, client);
    return getWhatsappControls(organizationId, client);
  });
}
