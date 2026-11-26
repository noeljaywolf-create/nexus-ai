import assert from 'node:assert/strict';
import { searchConsoleProviderError } from '../src/modules/ads/search-console.service.js';

const disabled = searchConsoleProviderError(403, { error: { details: [{ reason: 'SERVICE_DISABLED' }] } });
assert.equal(disabled.code, 'SEARCH_CONSOLE_API_DISABLED');
assert.match(disabled.message, /enable the Google Search Console API/);
assert.equal(searchConsoleProviderError(403, { error: { errors: [{ reason: 'accessNotConfigured' }] } }).code, disabled.code);
assert.equal(searchConsoleProviderError(403, { error: { details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }] } }).code, 'SEARCH_CONSOLE_SCOPE_REQUIRED');
assert.equal(searchConsoleProviderError(403, {}).code, 'SEARCH_CONSOLE_ACCESS_DENIED');
assert.equal(searchConsoleProviderError(401, {}).statusCode, 400); // Don't log the NEXUS user out for Google token expiry.
assert.equal(searchConsoleProviderError(429, {}).statusCode, 429);
assert.equal(searchConsoleProviderError(500, { error: { message: 'private-provider-detail' } }).message.includes('private-provider-detail'), false);
console.log('PASS: Search Console provider errors are classified and safe (no live calls)');
