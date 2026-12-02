export type InboxView = "all" | "mine" | "unassigned" | "needs-reply" | "handoffs" | "follow-ups";
export type InboxCounts = Record<InboxView, number>;

export const inboxViews: { id: InboxView; label: string }[] = [
  { id: "all", label: "All" }, { id: "mine", label: "Mine" },
  { id: "unassigned", label: "Unassigned" }, { id: "needs-reply", label: "Needs reply" },
  { id: "handoffs", label: "AI handoffs" }, { id: "follow-ups", label: "Due follow-ups" },
];

export const attentionQueues = [
  { id: "needs-reply", label: "Unanswered chats", description: "Customers waiting for a reply" },
  { id: "follow-ups", label: "Due follow-ups", description: "Scheduled follow-ups due now" },
  { id: "handoffs", label: "AI handoffs", description: "Conversations paused for human handling" },
] as const;
