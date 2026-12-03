import assert from "node:assert/strict";
import { DEMO_ENQUIRY_ID, DEMO_REPLY, demoConversation, initialDemo, proposedEvents } from "../web/src/app/(app)/inbox/retailer-demo";

const initial = initialDemo();
const unassigned = demoConversation(initial);
assert.equal(unassigned.assignedUserName, null);
assert.equal(unassigned.messages.length, 1);
assert.equal(unassigned.messages[0].body, "Hi, do you have two 5L paint tins in stock?");
assert.equal(unassigned.contactPhone, null);
assert.equal(unassigned.contactWaId, null);

const assigned = demoConversation({ ...initial, stage: 1 });
assert.ok(assigned.assignedUserName);
assert.equal(assigned.messages.length, 1, "assignment must not answer the enquiry");

const replied = demoConversation({ ...initial, stage: 2 });
assert.deepEqual(replied.messages.map(message => message.body), ["Yes, please.", DEMO_REPLY, unassigned.messages[0].body]);
assert.equal(replied.messages[1].status, "demo_recorded");
assert.equal(demoConversation({ ...initial, stage: 3 }).messages.length, 3);

const events = proposedEvents();
assert.deepEqual(events.map(item => item.event), ["enquiry_received", "enquiry_assigned", "reply_sent", "order_linked"]);
assert.ok(events.every(item => item.enquiry_id === DEMO_ENQUIRY_ID));
assert.ok(events.every(item => Object.keys(item).sort().join(",") === "enquiry_id,event"));
console.log("Retailer Inbox demo fixture and analytics payload: OK");
