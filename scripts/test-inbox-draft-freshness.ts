import assert from 'node:assert/strict';
import { currentAiDraft } from '../web/src/lib/inbox-drafts.js';

const inbound = { id: 'inbound', sender: 'customer', direction: 'inbound', type: 'text', status: 'received', body: 'New question', createdAt: '2026-12-03T12:03:00Z' };
const draft = { id: 'draft', sender: 'ai', direction: 'outbound', type: 'text', status: 'draft', body: 'A proposed answer', createdAt: '2026-12-03T12:02:00Z' };
const note = { id: 'note', sender: 'system', direction: 'internal', type: 'note', status: 'sent', body: 'AI automation resumed', createdAt: '2026-12-03T12:04:00Z' };
assert.equal(currentAiDraft([note, draft])?.id, 'draft', 'system notes must not suppress a current draft');
assert.equal(currentAiDraft([inbound, note, draft]), null, 'a newer inbound message invalidates the old draft');
assert.equal(currentAiDraft([{ ...inbound, direction: 'outbound' }, note, draft]), null, 'a sent reply invalidates the old draft');
assert.equal(currentAiDraft([{ ...draft, createdAt: 'invalid' }]), null, 'invalid timestamps cannot prove freshness');
console.log('PASS: inbox draft freshness and system-note isolation (offline)');
