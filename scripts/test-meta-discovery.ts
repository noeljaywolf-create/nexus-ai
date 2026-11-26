import assert from 'node:assert/strict';
import { fetchMetaAdAccounts } from '../src/modules/ads/meta-discovery.service.js';

const mock: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  assert.equal(url.origin, 'https://graph.facebook.com');
  assert.equal(url.searchParams.get('after'), 'cursor-1');
  assert.equal(url.searchParams.has('access_token'), false);
  assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer test-token');
  assert.equal(init?.redirect, 'error');
  return Response.json({ data: [{ id: 'act_123', name: 'Test account', currency: 'USD' }], paging: { next: 'https://untrusted.invalid/', cursors: { after: 'cursor-2' } } });
};
assert.deepEqual(await fetchMetaAdAccounts('test-token', 'cursor-1', mock), {
  accounts: [{ adAccountId: '123', name: 'Test account', currency: 'USD' }], nextCursor: 'cursor-2',
});
assert.deepEqual(await fetchMetaAdAccounts('test-token', undefined, async () => Response.json({ data: [] })), { accounts: [], nextCursor: null });
await assert.rejects(() => fetchMetaAdAccounts('test-token', undefined, async () => Response.json({ error: { message: 'secret provider detail' } }, { status: 403 })), /Check your account access/);
await assert.rejects(() => fetchMetaAdAccounts('test-token', undefined, async () => Response.json({ data: [{ id: '../invalid' }] })), /invalid ad account/);
console.log('PASS: Meta account discovery (mocked; no provider calls)');
