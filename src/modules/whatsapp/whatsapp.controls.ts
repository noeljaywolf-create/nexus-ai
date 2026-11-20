import type pg from 'pg';
import { withTenantTransaction } from '../../db.js';
import { env } from '../../config/env.js';
import { badRequest } from '../../errors.js';
import { recordAudit } from '../audit/audit.service.js';
import { getWhatsappSetup } from './whatsapp.setup.js';

export async function getWhatsappControls(organizationId: string, client?: pg.PoolClient): Promise<{sendMode: 'log' | 'live'; receiveEnabled: boolean}> {
  const read = async (c: pg.PoolClient) => {
    const {rows} = await c.query('SELECT send_mode, receive_enabled FROM whatsapp_controls WHERE organization_id=$1', [organizationId]);
    return {sendMode: (rows[0]?.send_mode ?? env.WHATSAPP_SEND_MODE) as 'log' | 'live', receiveEnabled: rows[0]?.receive_enabled ?? true};
  };
  return client ? read(client) : withTenantTransaction(organizationId, null, read);
}

export async function saveWhatsappControls(organizationId: string, userId: string | null, input: {sendMode: 'log' | 'live'; receiveEnabled: boolean}) {
  const setup = await getWhatsappSetup(organizationId);
  return withTenantTransaction(organizationId, userId, async client => {
    if (input.sendMode === 'live') {
      const {rows} = await client.query("SELECT id FROM whatsapp_accounts WHERE organization_id=$1 AND status='active' AND verified_at IS NOT NULL AND verified_app_id=$2 LIMIT 1", [organizationId, setup.appId]);
      if (!rows.length) throw badRequest('Verify an active WhatsApp account for the current Meta app before enabling real sending');
    }
    await client.query(`INSERT INTO whatsapp_controls (organization_id,send_mode,receive_enabled) VALUES ($1,$2,$3)
      ON CONFLICT (organization_id) DO UPDATE SET send_mode=$2,receive_enabled=$3,updated_at=now()`, [organizationId,input.sendMode,input.receiveEnabled]);
    await recordAudit({organizationId,actorUserId:userId,action:'whatsapp.controls_updated',resourceType:'whatsapp_controls',resourceId:organizationId,metadata:input}, client);
    return input;
  });
}
