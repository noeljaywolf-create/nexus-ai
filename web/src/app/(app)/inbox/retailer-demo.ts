import type { ConversationDetail } from "./thread";

// Fictional, browser-only fixture. Never pass this identifier or its messages to the API.
export const DEMO_ENQUIRY_ID = "d078d0e2-1211-46db-a932-d83e84f3cbe0";
export const DEMO_REPLY = "Yes, we have two. Would you like us to reserve them for pickup?";
export const DEMO_STORAGE = "nexus-retailer-inbox-demo-v1";
export type DemoStage = 0 | 1 | 2 | 3;
export type DemoState = { stage: DemoStage; startedAt: string };
export const initialDemo = (): DemoState => ({ stage: 0, startedAt: new Date().toISOString() });

export function demoConversation(state: DemoState): ConversationDetail {
  const time = new Date(state.startedAt).getTime();
  const at = (offset: number) => new Date(time + offset * 1000).toISOString();
  const messages: ConversationDetail["messages"] = [
    { id: `${DEMO_ENQUIRY_ID}-in`, createdAt: at(0), direction: "inbound", status: "received", sender: "customer", type: "text", body: "Hi, do you have two 5L paint tins in stock?" },
  ];
  if (state.stage >= 2) messages.unshift(
    { id: `${DEMO_ENQUIRY_ID}-yes`, createdAt: at(120), direction: "inbound", status: "received", sender: "customer", type: "text", body: "Yes, please." },
    { id: `${DEMO_ENQUIRY_ID}-reply`, createdAt: at(60), direction: "outbound", status: "demo_recorded", sender: "human", type: "text", body: DEMO_REPLY },
  );
  return {
    id: DEMO_ENQUIRY_ID, contactName: "Fictional customer", contactPhone: null, contactWaId: null,
    status: "open", automationPaused: true, assignedUserName: state.stage >= 1 ? "Demo staff member (you)" : null,
    lastMessageAt: messages[0].createdAt, lastInboundAt: messages[0].direction === "inbound" ? messages[0].createdAt : at(0),
    lastMessagePreview: messages[0].body, unread: state.stage === 0, notes: null, tags: ["Fictional demo"],
    messages, nextCursor: null,
    customer: { email: null, consentStatus: "demo only", nextFollowUpAt: null, lastFollowUpAt: null },
    sending: { replyBlocked: null, templateBlocked: "Demo only — no WhatsApp templates" },
  };
}

export const demoEvents = ["enquiry_received", "enquiry_assigned", "reply_sent", "order_linked"] as const;
export function proposedEvents() {
  return demoEvents.map(event => ({ event, enquiry_id: DEMO_ENQUIRY_ID }));
}
