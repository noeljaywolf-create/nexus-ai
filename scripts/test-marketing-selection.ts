import assert from 'node:assert/strict';
import { pool } from '../src/db.js';
import { verifyMarketingConfiguration } from '../src/modules/ads/marketing.service.js';

const connect = pool.connect;
const fetch = globalThis.fetch;
(pool as any).connect = async () => ({ query: async (sql: string) => ({ rows: sql.includes('SELECT * FROM marketing_integrations') ? [{ config: { mappings: [] }, revision: 1 }] : [] }), release() {} });
globalThis.fetch = async () => { throw new Error('Selection checks must not call a provider'); };
try {
  await assert.rejects(() => verifyMarketingConfiguration('test-org', 'test-user', 'search_console'), /Choose your Search Console site before checking read access/);
  await assert.rejects(() => verifyMarketingConfiguration('test-org', 'test-user', 'meta_ads'), /Choose your Meta ad account before checking read access/);
  console.log('PASS: OAuth-only connections require asset selection before verification (mocked)');
} finally { pool.connect = connect; globalThis.fetch = fetch; await pool.end(); }
