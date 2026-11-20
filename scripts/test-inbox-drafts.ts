import assert from 'node:assert/strict';
import { currentAiDraft } from '../web/src/lib/inbox-drafts.js';
import { whatsappDeliveryFailure } from '../src/modules/whatsapp/whatsapp.delivery-errors.js';

const draft = {id:'draft',sender:'ai',status:'draft',body:'Review this reply',createdAt:'2026-11-19T13:00:00Z'};
const inbound = {id:'inbound',sender:'contact',status:'received',body:'Hello',createdAt:'2026-11-19T13:00:00Z'};
assert.equal(currentAiDraft([draft,inbound])?.id, 'draft');
assert.equal(currentAiDraft([{...draft,status:'queued'},inbound]),null,'Auto-replies in the queue are not drafts');
assert.equal(currentAiDraft([{...inbound,createdAt:'2026-11-19T14:00:00Z'},draft]),null,'Do not load a stale draft after a newer customer message');
assert.equal(currentAiDraft([{...inbound,sender:'agent',status:'sent',createdAt:'2026-11-19T14:00:00Z'},draft]),null,'Do not reload a draft already superseded by a sent reply');
assert.equal(currentAiDraft([{...draft,createdAt:'invalid'}]),null);
const failure=whatsappDeliveryFailure([{code:131031,message:'secret provider data'}]);
assert.equal(failure?.code,131031);
assert.match(failure!.message,/locked/);
assert.ok(!failure!.message.includes('secret'));
assert.equal(whatsappDeliveryFailure([]),null);
assert.equal(whatsappDeliveryFailure([{code:131030}])?.code,131030);
assert.ok(!whatsappDeliveryFailure([{code:999999,message:'private'}])!.message.includes('private'));
console.log('PASS: current AI drafts, queued-reply exclusion, stale-draft protection, safe Meta error hints');
