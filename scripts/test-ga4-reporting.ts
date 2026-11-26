import assert from 'node:assert/strict';
import { pool } from '../src/db.js';
import { encryptSecret } from '../src/utils/crypto.js';
import { getGa4DashboardReport, invalidateGa4ReportCache } from '../src/modules/ads/ga4-reports.service.js';
import { formatAnalyticsDimension, formatAnalyticsMetric } from '../web/src/lib/analytics-format.js';

assert.equal(formatAnalyticsDimension('pageTitle', 'Home page'), 'Home page');
assert.equal(formatAnalyticsDimension('landingPagePlusQueryString', '/pricing?source=google'), '/pricing?source=google');
assert.equal(formatAnalyticsDimension('date', '20261125'), '2026-11-25');
assert.equal(formatAnalyticsMetric('0.5'), '0.5');
assert.equal(formatAnalyticsMetric('0.5', true), '50%');
assert.equal(formatAnalyticsMetric(undefined), '—');

const originalConnect = pool.connect;
const originalFetch = globalThis.fetch;
const requests: any[] = [];
const org = '00000000-0000-4000-8000-000000000123';
const row = { revision: 1, config: { propertyId: '123', measurementId: 'G-TEST', mappings: [] }, secrets_encrypted: encryptSecret(JSON.stringify({ accessToken: 'mock-only' })) };
(pool as any).connect = async () => ({ query: async (sql: string) => ({ rows: sql.includes('SELECT * FROM marketing_integrations') ? [row] : [] }), release() {} });
globalThis.fetch = async (input, init) => {
  assert.equal(new URL(String(input)).origin, 'https://analyticsdata.googleapis.com');
  if (String(input).endsWith('/metadata')) return Response.json({ metrics: [], dimensions: [] });
  const body = JSON.parse(String(init?.body)); requests.push(body);
  return Response.json({ dimensionHeaders: body.dimensions || [], metricHeaders: body.metrics,
    rows: [{ dimensionValues: (body.dimensions || []).map((d: any) => ({ value: d.name === 'date' ? '20261125' : 'Home page' })), metricValues: body.metrics.map(() => ({ value: '2' })) }], rowCount: 1 });
};
try {
  invalidateGa4ReportCache(org);
  const today = await getGa4DashboardReport(org, null, 1);
  assert.equal(today.reports.pages.rows[0].pageTitle, 'Home page');
  assert.deepEqual(requests[0].dateRanges, [{ startDate: 'today', endDate: 'today' }]);
  const count = requests.length;
  assert.equal((await getGa4DashboardReport(org, null, 1)).cached, true);
  assert.equal(requests.length, count);
  await getGa4DashboardReport(org, null, 1, true);
  assert.ok(requests.length > count);
  requests.length = 0;
  await getGa4DashboardReport(org, null, 7);
  assert.deepEqual(requests[0].dateRanges, [{ startDate: '6daysAgo', endDate: 'today' }]);
  assert.ok(requests.every(r => r.metrics.length <= 10));
  console.log('PASS: GA4 text/date formatting, exact periods, cache bypass, metric limits (mocked)');
} finally {
  pool.connect = originalConnect; globalThis.fetch = originalFetch;
  invalidateGa4ReportCache(org); await pool.end();
}
