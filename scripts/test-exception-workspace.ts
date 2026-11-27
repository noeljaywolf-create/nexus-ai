import assert from "node:assert/strict";
import { buildExceptionQueue, type ExceptionFact } from "../src/modules/operations/exceptions.model.js";
import { exceptionsQuerySchema } from "../src/modules/operations/exceptions.schemas.js";
import { attentionQuerySchema } from "../src/modules/operations/attention.schemas.js";
import { roleHasPermission } from "../src/rbac/permissions.js";

const now = new Date("2026-01-01T12:00:00Z");
const policy = { replyDueMinutes: 30, replyOverdueMinutes: 120 };
const fact = (id: string, overrides: Partial<ExceptionFact> = {}): ExceptionFact => ({
  id, status: "open", automation_paused: false, assigned_user_id: "owner", contact_name: "Customer",
  updated_at: now, last_message_at: now, inbound_id: null, inbound_at: null,
  outbound_id: null, outbound_at: null, outbound_status: null, job_id: null, waiting: false, ...overrides,
});
const query = exceptionsQuerySchema.parse({ limit: 100 });
const waiting = (id: string, at: string) => fact(id, { waiting: true, inbound_id: `${id}-in`, inbound_at: at });
const queue = buildExceptionQueue([
  waiting("recent", "2026-01-01T11:50:00Z"),
  fact("unknown", { outbound_id: "unknown-out", outbound_at: "2026-01-01T11:00:00Z", outbound_status: "unknown" }),
  waiting("overdue", "2026-01-01T09:00:00Z"),
  fact("handoff", { status: "handoff", automation_paused: true }),
  fact("failed", { outbound_id: "failed-out", outbound_status: "failed" }),
  fact("unassigned", { assigned_user_id: null }),
  fact("inactive", { last_message_at: "2025-12-29T12:00:00Z" }),
  fact("healthy"),
], query, policy, now);
assert.deepEqual(queue.items.map(item => item.entityId), ["overdue", "unknown", "handoff", "failed", "recent", "unassigned", "inactive"]);
assert.equal(queue.summary.total, 7);
assert.equal(queue.summary.high, 4);
assert.equal(queue.items[0].sla.ageMinutes, 180);
assert.match(queue.items[1].suggestedAction, /Do not automatically resend/);
assert.match(queue.items[2].suggestedAction, /Do not resume AI automatically/);
assert.equal(queue.items[1].evidence.find(e => e.label === "Recorded outbound status")?.recordedAt, null, "Do not invent a delivery-status event timestamp");
assert.equal(queue.items[0].evidence[1].recordedAt, "2026-01-01T09:00:00.000Z", "Clock uses actual inbound, not conversation update");
assert.equal(queue.items[0].href, "/inbox?conversationId=overdue");
assert.ok(queue.coverage.limitations.some(limit => limit.includes("lower bound")));
assert.ok(queue.coverage.limitations.some(limit => limit.includes("Handoff start")));

const merged = buildExceptionQueue([fact("merged", { waiting: true, inbound_id: "in", inbound_at: "2026-01-01T08:00:00Z", status: "handoff", automation_paused: true, assigned_user_id: null, outbound_status: "unknown" })], query, policy, now);
assert.equal(merged.items.length, 1);
assert.deepEqual(merged.items[0].signals, ["waiting_customer", "human_handoff", "delivery_unknown", "unassigned"]);
assert.equal(merged.items[0].type, "delivery_unknown");
assert.match(merged.items[0].reason, /No owner/);

assert.equal(buildExceptionQueue([fact("x", { assigned_user_id: null }), fact("y")], { ...query, owner: "unassigned" }, policy, now).items.length, 1);
assert.equal(buildExceptionQueue([fact("mine", { status: "handoff" })], { ...query, owner: "mine" }, policy, now, "owner").items.length, 1);
assert.equal(buildExceptionQueue([fact("mine", { status: "handoff" })], { ...query, owner: "mine" }, policy, now, null).items.length, 0);
assert.equal(buildExceptionQueue([fact("failed", { outbound_status: "failed" })], { ...query, signal: "delivery_unknown" }, policy, now).items.length, 0);
const bounded = buildExceptionQueue(Array.from({ length: 110 }, (_, i) => fact(`c${i}`, { assigned_user_id: null, contact_name: "x".repeat(10_000) })), { limit: 2 }, policy, now);
assert.equal(bounded.items.length, 2);
assert.ok(bounded.coverage.possiblyTruncated);
assert.equal(bounded.items[0].title.length, 120);
assert.ok(JSON.stringify(bounded).length < 10_000);
assert.equal(buildExceptionQueue([waiting("future", "2026-01-02T12:00:00Z")], query, policy, now).items[0].sla.ageMinutes, 0);
assert.equal(buildExceptionQueue([waiting("bad", "not-a-date")], query, policy, now).items[0].sla.ageMinutes, null);
assert.equal(attentionQuerySchema.safeParse({ limit: 101 }).success, false);
assert.equal(exceptionsQuerySchema.safeParse({ signal: "resend" }).success, false);
assert.deepEqual(attentionQuerySchema.parse({ limit: "10", signal: "delivery_unknown", owner: "mine" }), { limit: 10 }, "Legacy attention schema remains limit-only and strips unknown fields");
assert.deepEqual(attentionQuerySchema.parse({}), { limit: 30 });
assert.equal(roleHasPermission("viewer", "conversation:read"), true);
assert.equal(roleHasPermission("viewer", "conversation:write"), false);
assert.equal(roleHasPermission("not-a-role", "conversation:read"), false);
console.log("PASS exception workspace isolated policy, priority, evidence, bounds, filters, and permission policy checks (no database / no E2E)");
