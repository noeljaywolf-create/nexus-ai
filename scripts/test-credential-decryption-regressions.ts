import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { buildApp } from '../src/app.js';

/**
 * Regression for HTTP 500s caused by undecryptable stored integration secrets.
 * Workspace 12345 has rotated/legacy ciphertext; reads and discovery must
 * report a recoverable state (200 with keyError, or controlled 409) instead of
 * leaking an AES-GCM error as a 500, and must never silently substitute empty
 * credentials.
 */

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const originalFetch = globalThis.fetch;
const created: Array<{ org: string; user: string }> = [];
let providerCalls = 0;

globalThis.fetch = (async (input: any, init: any) => {
  providerCalls++;
  const url = new URL(String(input));
  assert.ok(['analyticsadmin.googleapis.com', 'graph.facebook.com', 'oauth2.googleapis.com'].includes(url.hostname), 'Only fixed provider hosts are allowed');
  assert.equal(init.redirect, 'error');
  // Expired credential: must map to a controlled 409, never a 500.
  return new Response(JSON.stringify({ error: { status: 'UNAUTHENTICATED', code: 401, message: 'invalid credential' } }), { status: 401 });
}) as typeof fetch;

const BROKEN = 'v1:bm90LWFuLWl2Om5vdC1hLXRhZzpub3QtY3RleHQ';

try {
  await app.ready();
  const register = async () => {
    const r = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/register',
      payload: { email: `cred-${randomUUID()}@regress.test`, password: 'TestPassword123!', fullName: 'Credential Test', organizationName: 'Credential Regression' },
    });
    assert.equal(r.statusCode, 201, r.body);
    const b = r.json();
    const org = b.memberships[0].organizationId as string;
    created.push({ org, user: b.user.id });
    return { org, headers: { authorization: `Bearer ${b.accessToken}`, 'x-org-id': org } };
  };
  const a = await register();
  const b = await register();

  for (const provider of ['meta_ads', 'ga4']) {
    await admin.query(
      `INSERT INTO marketing_integrations (organization_id, provider, config, secrets_encrypted)
       VALUES ($1,$2,$3,$4)`,
      [a.org, provider, JSON.stringify(provider === 'meta_ads' ? { adAccountId: '123456', mappings: [] } : { propertyId: '123456789', measurementId: 'G-TEST123', mappings: [] }), BROKEN],
    );
  }

  // 1. Configuration read: 200 with honest invalid state, never 500.
  const config = await app.inject({ method: 'GET', url: '/api/v1/ads/configuration', headers: a.headers });
  assert.equal(config.statusCode, 200, config.body);
  const integrations = config.json().integrations as Array<Record<string, any>>;
  const meta = integrations.find(i => i.provider === 'meta_ads')!;
  const ga4 = integrations.find(i => i.provider === 'ga4')!;
  assert.equal(meta.keyError, true);
  assert.equal(meta.status, 'credentials_invalid');
  assert.equal(meta.credentialState, 'invalid');
  assert.equal(ga4.keyError, true);
  assert.equal(ga4.status, 'credentials_invalid');
  assert.ok(Object.values(meta.hasSecrets).every(v => v === false), 'No broken credential may look present');
  assert.ok(!config.body.includes(BROKEN), 'Ciphertext must not leak to the client');

  // 2. Discovery of an unreadable credential: controlled 409, not 500.
  const metaAccounts = await app.inject({ method: 'GET', url: '/api/v1/ads/meta/accounts', headers: a.headers });
  assert.equal(metaAccounts.statusCode, 409, metaAccounts.body);
  assert.match(metaAccounts.json().error, /cannot be read/i);
  const ga4Props = await app.inject({ method: 'GET', url: '/api/v1/ads/google/ga4/properties', headers: a.headers });
  assert.equal(ga4Props.statusCode, 409, ga4Props.body);
  assert.match(ga4Props.json().error, /cannot be read|reconnect|read access is required/i);
  assert.equal(providerCalls, 0, 'No provider call with an unreadable token');

  // 3. Verification must refuse instead of verifying an empty credential.
  const verify = await app.inject({ method: 'POST', url: '/api/v1/ads/configuration/meta_ads/verify', headers: a.headers, payload: {} });
  assert.equal(verify.statusCode, 409, verify.body);

  // 4. Saving without a replacement credential must not silently erase the record.
  const noRepair = await app.inject({
    method: 'PUT', url: '/api/v1/ads/configuration/meta_ads', headers: a.headers,
    payload: { config: { adAccountId: '123456', mappings: [] } },
  });
  assert.equal(noRepair.statusCode, 409, noRepair.body);
  const stillBroken = await admin.query(`SELECT secrets_encrypted FROM marketing_integrations WHERE organization_id=$1 AND provider='meta_ads'`, [a.org]);
  assert.equal(stillBroken.rows[0].secrets_encrypted, BROKEN, 'Original ciphertext preserved');

  // 5. Explicit re-entry repairs the record atomically and is auditable.
  const repaired = await app.inject({
    method: 'PUT', url: '/api/v1/ads/configuration/meta_ads', headers: a.headers,
    payload: { config: { adAccountId: '123456', mappings: [] }, secrets: { accessToken: 'replacement-token' } },
  });
  assert.equal(repaired.statusCode, 200, repaired.body);
  assert.equal(repaired.json().integration.keyError, false);
  const audit = await admin.query(`SELECT metadata FROM audit_events WHERE organization_id=$1 AND action='marketing.configuration_saved' ORDER BY created_at DESC LIMIT 1`, [a.org]);
  assert.equal(audit.rows[0]?.metadata?.credentialRepair, true);

  // 6. Provider 401 after repair maps to a controlled 409, never 500.
  const afterRepair = await app.inject({ method: 'GET', url: '/api/v1/ads/meta/accounts', headers: a.headers });
  assert.ok([400, 409].includes(afterRepair.statusCode) && afterRepair.statusCode !== 500, afterRepair.body);
  assert.ok(providerCalls > 0);

  // 7. Tenant isolation: the other workspace sees no credentials and cannot read this one.
  const otherConfig = await app.inject({ method: 'GET', url: '/api/v1/ads/configuration', headers: b.headers });
  assert.equal(otherConfig.statusCode, 200, otherConfig.body);
  assert.equal((otherConfig.json().integrations.find((i: any) => i.provider === 'meta_ads')).status, 'not_configured');
  const crossOrg = await app.inject({ method: 'GET', url: '/api/v1/ads/meta/accounts', headers: b.headers });
  assert.equal(crossOrg.statusCode, 400, crossOrg.body); // not configured in b, never a/500

  console.log('credential-decryption regressions: 7 checks passed');
} finally {
  globalThis.fetch = originalFetch;
  for (const { org, user } of created) {
    await admin.query(`DELETE FROM conversation_assist_snapshots WHERE actor_user_id=$1`, [user]);
    await admin.query(`DELETE FROM ai_usage_events WHERE user_id=$1`, [user]);
    await admin.query(`DELETE FROM audit_events WHERE organization_id=$1 OR actor_user_id=$2`, [org, user]);
    await admin.query(`DELETE FROM marketing_integrations WHERE organization_id=$1`, [org]);
    await admin.query(`DELETE FROM sessions WHERE user_id=$1`, [user]);
    await admin.query(`DELETE FROM memberships WHERE user_id=$1`, [user]);
    await admin.query(`DELETE FROM organizations WHERE id=$1`, [org]);
    await admin.query(`DELETE FROM users WHERE id=$1`, [user]);
  }
  await admin.end();
  await app.close();
}
