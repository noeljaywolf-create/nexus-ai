import { withTenantTransaction } from "../../db.js";
import { notFound } from "../../errors.js";
import { recordAudit } from "../audit/audit.service.js";
import { sendViaAdapter } from "./adapter.js";

export async function listChannelAccounts(organizationId: string, userId: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(`SELECT id, channel, name, external_id, status, metadata, created_at, updated_at FROM channel_accounts ORDER BY created_at DESC`);
    return { accounts: rows.map((r) => ({ id: r.id, channel: r.channel, name: r.name, externalId: r.external_id, status: r.status, metadata: r.metadata ?? {}, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() })) };
  });
}

export async function createChannelAccount(organizationId: string, userId: string, input: any) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query(
      `INSERT INTO channel_accounts (organization_id, channel, name, external_id, status, metadata)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb)
       ON CONFLICT (organization_id, channel, external_id) DO UPDATE SET name=EXCLUDED.name, status=EXCLUDED.status, metadata=EXCLUDED.metadata, updated_at=now()
       RETURNING id, channel, name, external_id, status, metadata, created_at, updated_at`,
      [organizationId, input.channel, input.name ?? null, input.externalId, input.status ?? "active", JSON.stringify(input.metadata ?? {})],
    );
    const r = rows[0];
    await recordAudit({ organizationId, actorUserId: userId, action: "channel_account.upserted", resourceType: "channel_account", resourceId: r.id, metadata: { channel: r.channel } }, client);
    return { id: r.id, channel: r.channel, name: r.name, externalId: r.external_id, status: r.status, metadata: r.metadata ?? {}, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() };
  });
}

export async function sendChannelMessage(organizationId: string, userId: string, input: any) {
  // Unified send via channel adapter framework. WhatsApp production sending remains in dedicated WA flows/outbox; other channels scaffold/log until live connectors are configured.
  return withTenantTransaction(organizationId, userId, async (client) => {
    let account: any = null;
    if (input.channelAccountId) {
      const a = await client.query(`SELECT * FROM channel_accounts WHERE id=$1`, [input.channelAccountId]);
      account = a.rows[0] ?? null;
      if (!account) throw notFound("Channel account not found");
    }
    const result = await sendViaAdapter({ organizationId, userId, client, channelAccountId: account?.id ?? null }, { channel: input.channel, to: input.to, text: input.text, metadata: input.metadata ?? {} });
    // Only a real provider acceptance counts as dispatched. The current
    // adapters are scaffold-logged (and sendViaAdapter can return
    // blocked/requires_approval), none of which delivered anything.
    const dispatched = result.status === "sent" || result.status === "queued";
    await recordAudit({ organizationId, actorUserId: userId, action: "channel.message_dispatch", resourceType: "channel_message", metadata: { channel: input.channel, to: input.to, status: result.status, dispatched } }, client);
    return { dispatched, status: result.status, result, account: account ? { id: account.id, channel: account.channel, externalId: account.external_id } : null };
  });
}