export const profiles = [
  { id: "retail", name: "WhatsApp retail", description: "Product enquiries, inventory-backed answers and human-reviewed orders.", steps: ["Receive a product enquiry in Inbox", "Check Inventory for current product facts", "Review and record the order in Orders", "Handle exceptions in Operations"], limits: "No payment collection or guaranteed stock reservation. A person confirms order changes and refunds." },
  { id: "service", name: "Service business", description: "Service enquiries, requirements gathering and human follow-up.", steps: ["Receive a service enquiry in Inbox", "Explain services using your business knowledge", "Assign or hand off the conversation to a person", "Have your team confirm availability and quotes"], limits: "No booking, calendar, quotation or payment engine. Preferred dates are requests, not confirmed appointments." },
  { id: "general", name: "Industry-neutral", description: "Business FAQs, triage and a shared conversation workspace.", steps: ["Receive an enquiry in Inbox", "Answer from reviewed business knowledge", "Assign uncertain or sensitive questions to a person", "Review outstanding conversations in Operations"], limits: "No industry-specific transaction engine. Sensitive decisions and commitments remain with your team." },
] as const;

export type ProfileId = typeof profiles[number]["id"];
export interface ReadinessFacts {
  setupSource: "workspace" | "platform";
  appConfigured: boolean;
  accountVerified: boolean;
  knowledgePresent: boolean;
  inventoryPresent: boolean;
  aiConfigured: boolean;
  autoReply: boolean;
  sendMode: "log" | "live";
  receiveEnabled: boolean;
}

export function buildReadiness(profile: ProfileId, facts: ReadinessFacts) {
  const check = (id: string, title: string, complete: boolean, responsibility: "workspace" | "platform" | "shared", detail: string, href: string) => ({ id, title, status: complete ? "configured" as const : "action_needed" as const, responsibility, detail, href });
  const checklist = [
    check("business", "Review business knowledge", facts.knowledgePresent, "workspace", "Add accurate services/products, hours and policies in Settings. Presence does not certify accuracy.", "/settings"),
    check("app", "WhatsApp app configuration", facts.appConfigured, facts.setupSource, facts.setupSource === "platform" ? "Platform operator supplies app configuration; ask them to resolve missing setup. No credentials belong in this guide." : "Workspace-owned app configuration is managed in Settings.", "/settings"),
    check("account", "Verify a WhatsApp account", facts.accountVerified, "workspace", "An active account must have stored credentials and verification for the current Meta app. This does not prove webhook delivery.", "/settings"),
    check("assistant", "Configure the assistant", facts.aiConfigured, "workspace", "Record an enabled supported non-fallback chat provider with credentials (or an explicit local endpoint). Endpoint approval, model availability, billing and response quality still need testing in Settings.", "/settings"),
    ...(profile === "retail" ? [check("inventory", "Add active inventory", facts.inventoryPresent, "workspace", "Review real products, prices and stock before answering product enquiries.", "/inventory")] : []),
    { id: "delivery", title: "Validate Meta delivery outside this guide", status: "review_required" as const, responsibility: "shared" as const, detail: "Public webhook reachability, subscriptions, provider permissions and template approval are not verified by these read-only checks. Review diagnostics in Settings; use consented test recipients only.", href: "/settings" },
    { id: "team", title: "Agree human handoff responsibilities", status: "review_required" as const, responsibility: "workspace" as const, detail: "Choose who monitors Inbox, Approvals and Operations. A guide cannot verify team coverage.", href: "/operations" },
  ];
  return {
    profile: profiles.find(p => p.id === profile)!, checklist,
    configurationComplete: checklist.every(c => c.status !== "action_needed"),
    liveReadiness: "not_verified" as const,
    activation: { availableInGuide: false, sendMode: facts.sendMode, receiveEnabled: facts.receiveEnabled, autoReply: facts.autoReply, detail: "This guide changes nothing. Existing settings may already be live. Owners/admins must deliberately review sending and AI controls in Settings; configured does not mean production-ready." },
    progressStorage: "derived_from_workspace" as const,
  };
}

/** Static rehearsal only: deliberately accepts no customer input or IDs and imports no providers/database. */
export function simulateProfile(profile: ProfileId) {
  const samples = {
    retail: ["Sample customer: Is this product available?", "Operator: Check the real inventory before stating stock or price.", "Operator: Review the requested items in Orders; do not claim payment or reservation.", "Handoff: A person confirms fulfilment and any exceptions."],
    service: ["Sample customer: Can I request a service next Tuesday?", "Operator: Gather requirements and preferred timing.", "Handoff: A person checks availability and provides a quote.", "No booking has been created or confirmed."],
    general: ["Sample customer: What can your business help me with?", "Operator: Consult reviewed business knowledge; do not invent facts.", "Handoff: Assign unclear or sensitive questions to a person.", "Operator: Review outstanding work in Operations."],
  };
  return { mode: "static_sample" as const, profile, sent: false, writes: false, providerCalled: false, disclaimer: "Illustrative walkthrough, not an AI/provider test. No messages, customers, orders or bookings are created or changed.", steps: samples[profile] };
}
