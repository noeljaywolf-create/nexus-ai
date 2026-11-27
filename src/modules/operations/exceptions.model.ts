import type { ExceptionsQuery } from "./exceptions.schemas.js";

export type ExceptionSignal = "waiting_customer" | "human_handoff" | "delivery_unknown" | "delivery_failed" | "unassigned" | "inactive";
export interface ExceptionFact {
  id: string; status: string; automation_paused: boolean; assigned_user_id: string | null;
  contact_name: string | null; updated_at: Date | string; last_message_at: Date | string | null;
  inbound_id: string | null; inbound_at: Date | string | null; outbound_id: string | null;
  outbound_at: Date | string | null; outbound_status: string | null; job_id: string | null; waiting: boolean;
}
export interface ExceptionItem {
  id: string; type: "conversation_handoff" | "conversation_needs_reply" | "delivery_unknown" | "delivery_failed" | "conversation_unassigned" | "conversation_stale";
  priority: "high" | "medium" | "low"; entityType: "conversation"; entityId: string;
  title: string; reason: string; suggestedAction: string; assignedUserId: string | null;
  assignedUserName: null; sla: { state: "ok" | "due_soon" | "overdue"; ageMinutes: number | null };
  signals: ExceptionSignal[]; evidence: Array<{ label: string; value: string; recordedAt: string | null }>;
  href: string; metadata: { status: string; automationPaused: boolean; outboundStatus: string | null };
  updatedAt: string; observedAt: string;
}
export interface ExceptionQueue {
  generatedAt: string; summary: { total: number; high: number; medium: number; low: number };
  items: ExceptionItem[];
  coverage: { candidateCount: number; returnedCount: number; perBucketLimit: number; possiblyTruncated: boolean; scope: string; limitations: string[] };
}
function iso(value: Date | string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}
function age(value: string | null, now: Date): number | null {
  return value ? Math.max(0, Math.floor((now.getTime() - new Date(value).getTime()) / 60000)) : null;
}
const bounded = (value: string, max = 120) => value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);

export function buildExceptionQueue(facts: ExceptionFact[], query: ExceptionsQuery,
  policy: { replyDueMinutes: number; replyOverdueMinutes: number }, now = new Date(), userId: string | null = null): ExceptionQueue {
  const items: ExceptionItem[] = [];
  const due = Number.isFinite(policy.replyDueMinutes) ? Math.max(1, policy.replyDueMinutes) : 30;
  const overdue = Number.isFinite(policy.replyOverdueMinutes) ? Math.max(due, policy.replyOverdueMinutes) : Math.max(due, 120);
  const counts: Record<string, number> = {};
  for (const row of facts.slice(0, 404)) {
    const inboundAt = iso(row.inbound_at), outboundAt = iso(row.outbound_at), updatedAt = iso(row.updated_at) ?? now.toISOString();
    const waitingAge = row.waiting ? age(inboundAt, now) : null;
    const sla = { state: waitingAge !== null && waitingAge >= overdue ? "overdue" as const : waitingAge !== null && waitingAge >= due ? "due_soon" as const : "ok" as const, ageMinutes: waitingAge };
    const signals: ExceptionSignal[] = [];
    if (row.waiting && row.inbound_id) signals.push("waiting_customer");
    if (row.status === "handoff" || row.automation_paused) signals.push("human_handoff");
    if (row.outbound_status === "unknown") signals.push("delivery_unknown");
    if (row.outbound_status === "failed") signals.push("delivery_failed");
    if (!row.assigned_user_id) signals.push("unassigned");
    if ((age(iso(row.last_message_at), now) ?? 0) >= 1440) signals.push("inactive");
    if (!signals.length) continue;
    for (const signal of signals) counts[signal] = (counts[signal] ?? 0) + 1;
    const unknown = signals.includes("delivery_unknown"), failed = signals.includes("delivery_failed"), handoff = signals.includes("human_handoff");
    const type = unknown ? "delivery_unknown" : failed ? "delivery_failed" : handoff ? "conversation_handoff" : row.waiting ? "conversation_needs_reply" : !row.assigned_user_id ? "conversation_unassigned" : "conversation_stale";
    const reasons: string[] = [];
    const evidence: ExceptionItem["evidence"] = [{ label: "Conversation status (snapshot)", value: bounded(row.status, 24), recordedAt: null }];
    if (row.waiting) {
      reasons.push(`Customer message has no later recorded sent, delivered, or read reply${sla.state === "overdue" ? "; reply target exceeded" : sla.state === "due_soon" ? "; reply target due soon" : ""}.`);
      evidence.push({ label: "Latest inbound message", value: bounded(row.inbound_id ?? "Unavailable", 36), recordedAt: inboundAt });
    }
    if (handoff) {
      reasons.push(row.automation_paused ? "Automation is paused for human review." : "Conversation is marked for handoff; pause flag is not set. Review automation controls.");
      evidence.push({ label: "Automation paused (snapshot)", value: row.automation_paused ? "Yes" : "No", recordedAt: null });
    }
    if (unknown || failed) {
      reasons.push(unknown ? "Latest outbound outcome is unknown: it may already have reached the customer." : "Latest outbound has a recorded failure; it is not a successful reply.");
      evidence.push({ label: "Latest outbound message", value: bounded(row.outbound_id ?? "Unavailable", 36), recordedAt: outboundAt },
        { label: "Recorded outbound status", value: unknown ? "unknown" : "failed", recordedAt: null });
    }
    if (!row.assigned_user_id) reasons.push("No owner is assigned.");
    if (signals.includes("inactive")) {
      reasons.push("No conversation activity recorded for at least 24 hours.");
      evidence.push({ label: "Last recorded conversation activity", value: iso(row.last_message_at) ?? "Unavailable", recordedAt: iso(row.last_message_at) });
    }
    evidence.push({ label: "Owner", value: row.assigned_user_id ? bounded(row.assigned_user_id, 36) : "Unassigned", recordedAt: null });
    const suggestedAction = unknown ? "Open the conversation and reconcile delivery with the provider or customer before considering another send. Do not automatically resend."
      : failed ? "Review the conversation and delivery history. Check consent and channel policy before a human decides whether to send a new reply."
      : handoff ? "Assign an owner if needed, review the conversation, and decide on a human reply. Do not resume AI automatically."
      : row.waiting ? "Review context and queued messages before replying. Check consent and the service window; use an approved template when required."
      : "Assign or confirm an owner and review whether this conversation still needs work; no message is sent by this workspace.";
    const priority = unknown || failed || handoff || sla.state === "overdue" ? "high" : row.waiting || !row.assigned_user_id ? "medium" : "low";
    items.push({ id: `conversation:${row.id}:exception`, type, priority, entityType: "conversation", entityId: row.id,
      title: bounded(row.contact_name || "Customer conversation"), reason: reasons.join(" "), suggestedAction,
      assignedUserId: row.assigned_user_id, assignedUserName: null, sla, signals, evidence,
      href: `/inbox?conversationId=${encodeURIComponent(row.id)}`, metadata: { status: bounded(row.status, 24), automationPaused: row.automation_paused, outboundStatus: row.outbound_status ? bounded(row.outbound_status, 24) : null },
      updatedAt, observedAt: (row.waiting ? inboundAt : (unknown || failed) ? outboundAt : !handoff && signals.includes("inactive") ? iso(row.last_message_at) : updatedAt) ?? updatedAt });
  }
  const rank = (item: ExceptionItem) => (item.sla.state === "overdue" ? 0 : item.signals.includes("delivery_unknown") ? 1 : item.signals.includes("human_handoff") ? 2 : item.signals.includes("delivery_failed") ? 3 : item.signals.includes("waiting_customer") ? 4 : item.signals.includes("unassigned") ? 5 : 6);
  const selected = items.filter(item => (!query.signal || item.signals.includes(query.signal)) && (!query.priority || item.priority === query.priority)
    && (query.owner !== "unassigned" || !item.assignedUserId) && (query.owner !== "mine" || (!!userId && item.assignedUserId === userId)))
    .sort((a,b) => rank(a) - rank(b) || a.observedAt.localeCompare(b.observedAt) || a.id.localeCompare(b.id));
  const limited = selected.slice(0, query.limit);
  return { generatedAt: now.toISOString(), summary: { total: limited.length, high: limited.filter(i => i.priority === "high").length,
    medium: limited.filter(i => i.priority === "medium").length, low: limited.filter(i => i.priority === "low").length }, items: limited,
    coverage: { candidateCount: items.length, returnedCount: limited.length, perBucketLimit: 101,
      possiblyTruncated: selected.length > limited.length || Object.values(counts).some(count => count >= 101)
        || items.filter(item => item.signals.includes("unassigned") || item.signals.includes("inactive")).length >= 101,
      scope: "Open, pending, and handoff conversations; up to 101 candidates per exception bucket (including a truncation sentinel). Summary counts are for displayed items only.",
      limitations: ["Waiting time starts at the latest inbound message, not the first unanswered message; it is a lower bound.",
        "Sent means recorded as sent, not proof of delivery. Queued, draft, cancelled, failed, and unknown messages do not count as replies. Equal timestamps are not proof of a later reply.",
        "Only the latest sent, delivered, read, failed, or uncertain outbound is checked for delivery exceptions; queued or draft messages do not hide an older failure. Historical failures before a later successful send and closed conversations are outside this view.",
        "Handoff start time is not reliably recorded; conversation update time is not used as a handoff SLA clock.",
        "Filters apply to bounded candidates, not the complete backlog. Review links never send messages or resume automation."] } };
}
