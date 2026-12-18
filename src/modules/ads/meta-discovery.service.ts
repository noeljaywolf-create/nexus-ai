import { env } from '../../config/env.js';
import { withTenantTransaction } from '../../db.js';
import { badRequest, conflict } from '../../errors.js';
import { decryptSecret } from '../../utils/crypto.js';
import { recordAudit } from '../audit/audit.service.js';
import { metaAdsConfig } from './marketing.schemas.js';
import { z } from 'zod';

type AdAccount = { adAccountId: string; name: string; currency: string | null };
const fields = 'id,account_id,name,currency';

async function readGraph(path: string, token: string, params: Record<string, string>, fetcher: typeof fetch) {
  const url = new URL(`https://graph.facebook.com/${env.META_GRAPH_VERSION}/${path}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetcher(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch { throw badRequest('Meta could not be reached. Please try again.'); }
  const body = z.record(z.string(), z.any()).parse(await response.json().catch(() => ({})));
  if (!response.ok || body.error) throw badRequest('Meta could not read your ad accounts. Check your account access or reconnect with Meta.');
  return body;
}

function toAccount(row: any): AdAccount {
  const id = String(row.account_id || String(row.id || '').replace(/^act_/, ''));
  if (!/^\d{1,30}$/.test(id)) throw badRequest('Meta returned an invalid ad account. Please try again.');
  return { adAccountId: id, name: typeof row.name === 'string' ? row.name : `Ad account ${id}`, currency: typeof row.currency === 'string' ? row.currency : null };
}

// Only use provider cursors, never follow provider-supplied URLs with credentials.
export async function fetchMetaAdAccounts(token: string, after?: string, fetcher: typeof fetch = fetch) {
  const body = await readGraph('me/adaccounts', token, { fields, limit: '50', ...(after ? { after } : {}) }, fetcher);
  if (!Array.isArray(body.data)) throw badRequest('Meta returned an unexpected account list. Please try again.');
  const next = body.paging?.next && body.paging?.cursors?.after;
  return { accounts: body.data.map(toAccount), nextCursor: typeof next === 'string' ? next : null };
}

async function snapshot(org: string, user: string) {
  const row = await withTenantTransaction(org, user, async c =>
    (await c.query("SELECT * FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'", [org])).rows[0]);
  if (!row) throw badRequest('Connect with Meta before choosing an ad account.');
  let secrets: Record<string, unknown>;
  try {
    const parsed = JSON.parse(decryptSecret(row.secrets_encrypted));
    secrets = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    // Rotated/legacy/corrupt ciphertext is a recoverable connection state,
    // never an internal server fault. Do not substitute an empty token.
    throw conflict('Stored Meta credentials cannot be read. Reconnect with Meta before choosing an ad account.');
  }
  if (typeof secrets.accessToken !== 'string' || !secrets.accessToken) throw badRequest('Reconnect with Meta before choosing an ad account.');
  return { row, token: secrets.accessToken as string };
}

export async function listMetaAdAccounts(org: string, user: string, after?: string) {
  const { token } = await snapshot(org, user);
  return fetchMetaAdAccounts(token, after);
}

export async function selectMetaAdAccount(org: string, user: string, adAccountId: string) {
  if (!/^\d{1,30}$/.test(adAccountId)) throw badRequest('Choose a valid ad account.');
  const { row, token } = await snapshot(org, user);
  // Revalidate access server-side: never trust an ID/name supplied by the browser.
  const account = toAccount(await readGraph(`act_${adAccountId}`, token, { fields }, fetch));
  if (account.adAccountId !== adAccountId) throw badRequest('Meta returned a different ad account. Please try again.');
  const { publishingTokenExpiresAt: _expiry, ...readConfig } = row.config ?? {};
  const config = { ...metaAdsConfig.parse({ ...readConfig, adAccountId }),
    ...(row.config?.publishingTokenExpiresAt ? { publishingTokenExpiresAt: row.config.publishingTokenExpiresAt } : {}) };
  await withTenantTransaction(org, user, async c => {
    const result = await c.query(`UPDATE marketing_integrations SET config=$3, revision=revision+1,
      verified_at=NULL,last_checked_at=NULL,verification=NULL,updated_at=now()
      WHERE organization_id=$1 AND provider='meta_ads' AND revision=$2 RETURNING revision`, [org, row.revision, JSON.stringify(config)]);
    if (!result.rows.length) throw conflict('Your connection changed. Reload and select the ad account again.');
    await recordAudit({ organizationId: org, actorUserId: user, action: 'marketing.meta_account_selected', resourceType: 'marketing_integration', metadata: { adAccountId, revision: result.rows[0].revision } }, c);
  });
  return { account };
}
