import { z } from "zod";
import { getLlmAdapter } from "./llm/registry.js";
import type { AgentConfig } from "./agent.js";
import type { LlmUsage } from "./llm/types.js";

export interface AssistInput {
  organizationName: string;
  contactName: string | null;
  campaignGoal: string | null;
  conversationStatus: string;
  automationPaused: boolean;
  config: AgentConfig;
  messages: Array<{ role: "user" | "assistant" | "system"; content: string; createdAt?: string }>;
  inventoryContext?: string | null;
}

export interface AgentAssist {
  summary: string;
  intent: string;
  confidence: "low" | "medium" | "high";
  nextBestAction: string;
  suggestedReplies: string[];
  opportunities?: string[] | undefined;
  risks?: string[] | undefined;
  keyFacts?: string[] | undefined;
  reasoning?: string | null;
  provider: string;
  /** Provider that was requested when `fallback` is true (attribution honesty). */
  requestedProvider?: string;
  fallback: boolean;
  snapshotId?: string | undefined;
  usage?: LlmUsage | undefined;
}

const assistSchema = z.object({
  summary: z.string().trim().min(1).max(1500),
  intent: z.string().trim().min(1).max(100),
  confidence: z.enum(["low", "medium", "high"]).default("medium"),
  next_best_action: z.string().trim().min(1).max(600),
  suggested_replies: z.array(z.string().trim().min(1).max(1200)).min(1).max(3),
  opportunities: z.array(z.string().max(240)).max(5).optional(),
  risks: z.array(z.string().max(240)).max(5).optional(),
  key_facts: z.array(z.string().max(240)).max(8).optional(),
  reasoning: z.string().max(800).nullish(),
});

function parseJsonObject(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("LLM response contained no JSON object");
  return JSON.parse(cleaned.slice(start, end + 1));
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function relevantFacts(question: string, sources: Array<string | null | undefined>, max = 3): string[] {
  const q = question.toLowerCase();
  const terms = Array.from(new Set((q.match(/[a-z0-9]{3,}/g) || []).filter((w) => !/^(the|and|for|you|your|are|can|how|what|when|where|with|this|that|have|has|from|our|about|please|want|need|like|much|does|there|any)$/i.test(w))));
  const out: string[] = [];
  for (const src of sources) {
    if (!src) continue;
    const lines = src.split(/\n+/).map((l) => l.replace(/^[-*•]\s*/, "").trim()).filter((l) => l.length >= 10);
    for (const l of lines) {
      const lc = l.toLowerCase();
      const score = terms.reduce((n, t) => n + (lc.includes(t) ? 1 : 0), 0) + (/(price|hour|open|deliver|policy|book|address|stock|available)/.test(q) && /(price|hour|open|deliver|policy|book|address|stock|avail|\d|[$€£])/.test(lc) ? 1 : 0);
      if (score <= 0) continue;
      const fact = clip(l.replace(/\s+/g, " "), 180);
      if (!out.includes(fact)) out.push(fact);
      if (out.length >= max) return out;
    }
  }
  return out;
}

export function ruleBasedAssist(input: AssistInput): AgentAssist {
  const convo = input.messages.filter((m) => m.role !== "system" && m.content.trim());
  const lastUser = [...convo].reverse().find((m) => m.role === "user")?.content ?? "";
  const lastAssistant = [...convo].reverse().find((m) => m.role === "assistant")?.content ?? "";
  const text = lastUser.toLowerCase();
  const asksHuman = /(human|real person|agent|manager|supervisor|refund|complaint|speak to|talk to|call me)/.test(text);
  const buying = /(price|pricing|cost|how much|buy|purchase|order|demo|trial|subscribe|subscription|plan|quote|interested|offer|available|stock|book)/.test(text);
  const greeting = /^(hi|hello|hey|salam|hola|good (morning|afternoon|evening))\b/.test(text.trim());
  const optedOut = /(stop|unsubscribe|opt out)/.test(text);
  const intent = asksHuman ? "handoff_request" : buying ? "purchase_intent" : optedOut ? "opt_out" : greeting ? "greeting" : lastUser ? "general_inquiry" : "no_recent_message";

  const facts = relevantFacts(lastUser || "services hours pricing availability", [input.config.knowledge ?? null, input.inventoryContext ?? null], 3);
  const factBlock = facts.length ? `\n\nRelevant info I can confirm:\n${facts.map((f) => `- ${f}`).join("\n")}` : "";

  const parts: string[] = [];
  if (input.contactName) parts.push(`Contact: ${input.contactName}.`);
  if (input.campaignGoal) parts.push(`Campaign goal: ${clip(input.campaignGoal, 140)}.`);
  parts.push(`Status: ${input.conversationStatus}${input.automationPaused ? " (AI paused)" : ""}.`);
  if (lastUser) parts.push(`Latest customer message: "${clip(lastUser.replace(/\s+/g, " "), 200)}".`);
  if (lastAssistant) parts.push(`Latest assistant reply: "${clip(lastAssistant.replace(/\s+/g, " "), 160)}".`);
  if (convo.length) parts.push(`${convo.length} recent messages in context.`);
  if (facts.length) parts.push(`Matched ${facts.length} relevant business fact(s).`);
  const summary = parts.join(" ") || "No conversation messages available.";

  let nextBestAction: string;
  let suggestedReplies: string[];
  const name = input.contactName?.split(" ")[0] ? ` ${input.contactName.split(" ")[0]}` : "";
  if (input.conversationStatus === "handoff" || input.automationPaused || asksHuman) {
    nextBestAction = "Take ownership: review context, address the concern with empathy, confirm resolution, then resume AI only when safe and appropriate.";
    suggestedReplies = [
      `Hi${name}, thanks for reaching out — I'm here to help. Could you share a bit more detail so I can assist you right away?`,
      `Thanks for your patience${name}. I'm looking into this now and will get back to you with the best next step shortly.${facts.length ? ` Based on what I can confirm: ${facts[0]}` : ""}`,
      `I understand${name}. Let me confirm the details and make sure we resolve this for you.`,
    ];
  } else if (buying) {
    nextBestAction = facts.length
      ? "Share the confirmed details above, clarify anything missing (exact price/stock/timing), and guide to a clear next step (quote/booking/order)."
      : "Confirm needs (product/service, quantity, timing, budget), share only accurate known info, and guide to a clear next step (quote/booking/order). If details are unavailable, connect with a person to confirm.";
    suggestedReplies = [
      `Great question${name}!${facts.length ? ` Here's what I can confirm: ${facts.slice(0, 2).join(" ")}` : " I can help with that."} What are you looking for (product/service, quantity, and timing) so I can guide the next step?`,
      `Thanks for your interest${name}. ${facts.length ? `From our info: ${facts[0]}.` : "I don't want to guess specific pricing or availability."} Which option are you considering so I can help you move forward?`,
      `Happy to help${name}.${facts.length ? ` ${facts[0]}` : ""} If you share your requirements, I can suggest the best fit and the next step${facts.length ? "" : ", and connect you with a person to confirm any details not shown"}.`,
    ];
  } else if (!lastUser) {
    nextBestAction = "No inbound message to act on; consider an approved, consent-respecting follow-up or wait for the customer.";
    suggestedReplies = [
      `Hi${name}, just checking in — is there anything I can help you with today?`,
      `Hello${name}, we're here if you have any questions. How can we help?`,
      `Hi${name}, let me know if you'd like details or support with anything.`,
    ];
  } else {
    nextBestAction = facts.length
      ? "Answer using the confirmed business facts, be clear about anything unknown, and ask a focused follow-up toward the customer's goal."
      : "Answer clearly and helpfully without guessing missing details, and ask a focused follow-up (or offer human help) to move toward the goal.";
    suggestedReplies = [
      `Thanks for your message${name}.${facts.length ? ` ${facts[0]}` : ""} Could you tell me a bit more about what you need so I can give you the most helpful answer?`,
      `Happy to help${name}! ${facts.length ? `What I can confirm: ${facts[0]}.` : "I don't want to guess details that aren't available."} What outcome are you hoping for?`,
      `Got it${name}.${facts.length ? ` ${facts.slice(0, 2).join(" ")}` : ""} What would be the most useful next step for you?`,
    ];
  }

  const keyFacts = [lastUser ? `Latest need/request: ${clip(lastUser.replace(/\s+/g, " "), 160)}` : null, ...facts.map((f) => `Known info: ${f}`)].filter(Boolean) as string[];

  return {
    summary,
    intent,
    confidence: convo.length >= 4 ? "medium" : "low",
    nextBestAction,
    suggestedReplies,
    ...(buying ? { opportunities: ["Potential conversion: qualify needs and propose a clear next step"] } : {}),
    ...(asksHuman || optedOut ? { risks: ["Customer may need human handling or has expressed opt-out/sensitivity"] } : {}),
    ...(keyFacts.length ? { keyFacts } : {}),
    reasoning: facts.length
      ? "Rule-based assist grounded in available business knowledge/inventory context; missing details flagged for confirmation."
      : "Rule-based assist: prioritized responsiveness, qualification, and safe escalation without guessing missing information.",
    provider: "fallback",
    fallback: true,
  };
}

function buildSystemPrompt(input: AssistInput): string {
  return [
    `You are NEXUS AI, an intelligent copilot assisting a human agent in ${input.organizationName}'s CRM/inbox.`,
    "Analyze the full conversation and produce a high-quality, actionable assist: what’s happening, what matters, and what to do next.",
    "Be insightful: identify customer intent, needs, sentiment/urgency, opportunities, and risks. Never invent facts, prices, stock, policies, or commitments.",
    "Ground suggestions in provided context (messages, campaign goal, inventory/knowledge). If information is missing, state it and recommend how to obtain it.",
    "Suggested replies must be ready to send, empathetic, clear, and tailored to move toward a good outcome (and campaign goal when relevant).",
    input.campaignGoal ? `Campaign goal: ${input.campaignGoal}` : "",
    input.inventoryContext ? `Inventory/business context:\n${input.inventoryContext.slice(0, 4000)}` : "",
    `Conversation status: ${input.conversationStatus}; automation paused: ${input.automationPaused}`,
    "",
    "Respond with ONLY a JSON object (no markdown fences):",
    '{"summary":"2-4 sentence situational summary","intent":"short intent label","confidence":"low|medium|high","next_best_action":"specific recommended action","suggested_replies":["reply 1","reply 2","reply 3"],"opportunities":["opportunity/value signals"],"risks":["risks or blockers"],"key_facts":["important known facts"],"reasoning":"brief rationale"}',
  ].filter(Boolean).join("\n");
}

export async function generateAssist(input: AssistInput): Promise<AgentAssist> {
  if (input.config.provider === "fallback") return ruleBasedAssist(input);
  const transcript = input.messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n").slice(-14000) || "(no messages)";
  try {
    const adapter = getLlmAdapter(input.config.provider);
    const result = await adapter.complete({
      system: buildSystemPrompt(input),
      messages: [{ role: "user", content: `Conversation transcript:\n${transcript}\n\nProvide the best assist for the human operator.` }],
      model: input.config.model,
      apiKey: input.config.apiKey,
      baseUrl: input.config.baseUrl,
      temperature: Math.min(0.5, input.config.temperature ?? 0.3),
      maxTokens: 1100,
      provider: input.config.provider,
    });
    const parsed = assistSchema.parse(parseJsonObject(result.text));
    return {
      summary: parsed.summary,
      intent: parsed.intent,
      confidence: parsed.confidence,
      nextBestAction: parsed.next_best_action,
      suggestedReplies: parsed.suggested_replies.slice(0, 3),
      opportunities: parsed.opportunities,
      risks: parsed.risks,
      keyFacts: parsed.key_facts,
      reasoning: parsed.reasoning ?? null,
      provider: input.config.provider,
      fallback: false,
      usage: result.usage,
    };
  } catch (error) {
    console.warn(`[ai] assist provider "${input.config.provider}" failed, using fallback: ${(error as Error).message}`);
    const fb = ruleBasedAssist(input);
    // Keep provider="fallback": rule-based output must never be attributed to
    // the paid provider in usage/audit/UI. The intended provider is recorded
    // separately as requestedProvider.
    return { ...fb, requestedProvider: input.config.provider };
  }
}
