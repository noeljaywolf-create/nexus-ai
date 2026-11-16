import { z } from "zod";
import { getLlmAdapter } from "./llm/registry.js";
import type { LlmMessage } from "./llm/types.js";

export interface AgentConfig {
  provider: string;
  model: string | null;
  apiKey: string | null;
  baseUrl: string | null;
  systemPrompt: string | null;
  knowledge: string | null;
  temperature: number;
  handoffThreshold: number;
}

export interface AgentInput {
  organizationName: string;
  contactName: string | null;
  campaignGoal: string | null;
  config: AgentConfig;
  history: LlmMessage[];
  latestMessage: string;
  inventoryContext?: string | null;
}

export interface AgentDecision {
  reply: string;
  intent: string;
  qualified: boolean;
  score: number;
  handoff: boolean;
  handoffReason: string | null;
  sentiment?: "positive" | "neutral" | "negative" | undefined;
  urgency?: "low" | "medium" | "high" | undefined;
  entities?: string[] | undefined;
  nextActions?: string[] | undefined;
  reasoning?: string | null;
}

const decisionSchema = z.object({
  reply: z.string().trim().min(1).max(4000),
  intent: z.string().trim().max(100).default("general"),
  qualified: z.boolean().default(false),
  score: z.number().min(0).max(100).default(0),
  handoff: z.boolean().default(false),
  handoff_reason: z.string().max(500).nullish(),
  sentiment: z.enum(["positive", "neutral", "negative"]).optional(),
  urgency: z.enum(["low", "medium", "high"]).optional(),
  entities: z.array(z.string().max(120)).max(10).optional(),
  next_actions: z.array(z.string().max(240)).max(5).optional(),
  reasoning: z.string().max(800).nullish(),
});

/**
 * Deterministic, dependency-free decision used when no LLM is configured
 * or the configured provider fails. Keeps the channel functional (and the
 * test suite network-free) instead of dropping inbound messages.
 */
export function ruleBasedDecision(input: AgentInput): AgentDecision {
  const text = input.latestMessage.toLowerCase();

  const asksHuman = /(human|real person|agent|manager|supervisor|speak to|talk to|call me)/.test(text);
  const sensitive = /(refund|complaint|angry|disappointed|cancel|scam|fraud|legal|sue)/.test(text);
  const buyingIntent = /(price|pricing|cost|how much|buy|purchase|order|demo|trial|subscribe|subscription|plan|quote|interested|offer|book|appointment|reserve)/.test(text);
  const availability = /(available|stock|in stock|have|do you have|delivery|ship|shipping)/.test(text);
  const sharedContact = /(\+?\d[\d\s\-()]{7,})|[\w.+-]+@[\w-]+\.[\w.]+/.test(text);
  const greeting = /^(hi|hello|hey|salam|hola|good (morning|afternoon|evening)|how are you)\b/.test(text.trim());
  const stop = /\b(stop|unsubscribe|opt out|remove me)\b/.test(text);

  const qualified = buyingIntent || sharedContact || availability;
  const negative = sensitive;
  const sentiment = negative ? "negative" : (qualified || greeting) ? "positive" : "neutral";
  const urgency = sensitive ? "high" : (buyingIntent || asksHuman) ? "medium" : "low";
  const handoff = asksHuman || sensitive;
  const score = handoff ? 30 : qualified ? 78 : greeting ? 25 : 35;

  const firstName = input.contactName?.split(" ")[0] ?? null;
  const lead = firstName ? ` ${firstName}` : "";

  let reply: string;
  if (stop) {
    reply = `Understood${lead}. I can help stop further messages. If you'd like, tell me "STOP" to confirm opt-out, or let me know how I can assist now.`;
  } else if (handoff) {
    reply = `Of course${lead} — I can connect you with a teammate who can help with this personally. Could you share a bit more detail so we can assist you quickly?`;
  } else if (buyingIntent || availability) {
    reply = `Thanks for reaching out${lead}! I can help with that. To point you to the best option, could you share what you need (product/service, quantity, and timing)? I'll guide you from there.`;
  } else if (greeting) {
    reply = `Hi${lead}! How can I help you today — are you looking for information, pricing, availability, or support?`;
  } else {
    reply = `Thanks for your message${lead}. I can help — could you tell me a bit more about what you're looking for so I can give you the most useful answer?`;
  }

  const intent = stop ? "opt_out" : handoff ? "handoff_request" : buyingIntent ? "purchase_intent" : availability ? "availability" : greeting ? "greeting" : "general_inquiry";
  const entities = [buyingIntent ? "buying_intent" : null, availability ? "availability" : null, sharedContact ? "contact_shared" : null].filter(Boolean) as string[];
  const nextActions = handoff
    ? ["Acknowledge and collect details", "Escalate to a human owner", "Resolve within SLA and record outcome"]
    : qualified
      ? ["Answer with accurate info (no guessing)", "Confirm needs and qualify (budget/timeline/fit)", "Offer clear next step (quote, booking, or order)"]
      : ["Understand the request", "Provide helpful information", "Ask a qualifying follow-up question"];

  return {
    reply,
    intent,
    qualified,
    score,
    handoff,
    handoffReason: handoff ? (sensitive ? "Sensitive issue/complaint detected" : "Customer requested a human") : null,
    sentiment,
    urgency,
    entities,
    nextActions,
    reasoning: "Rule-based fallback: intent and urgency inferred from the message; response prioritizes helpfulness and safe handoff.",
  };
}

function buildSystemPrompt(input: AgentInput): string {
  const lines = [
    `You are NEXUS AI, an intelligent, helpful, and safe business operator assistant for ${input.organizationName}.`,
    "Your job: understand the customer's intent and context, give the most useful accurate response, qualify opportunities, and protect the business and customer.",
    "Be concise, clear, and action-oriented. Personalize when the contact name is known.",
    "Never invent prices, stock, policies, availability, discounts, timelines, or commitments. Use only provided business knowledge/inventory/campaign context; if unknown, say so and ask or propose a next step.",
    "Respect consent and safety: do not pressure opted-out users; handle complaints/refunds/legal/sensitive issues with care and handoff.",
    "Think step-by-step: identify intent, needs, urgency/sentiment, what is known vs unknown, and the best next step to move toward a good outcome.",
  ];

  if (input.config.systemPrompt) lines.push("", "Operator instructions:", input.config.systemPrompt);
  if (input.campaignGoal) lines.push("", `Campaign goal: ${input.campaignGoal}`);
  if (input.contactName) lines.push(`Contact name: ${input.contactName}`);
  if (input.config.knowledge) lines.push("", "Business knowledge:", input.config.knowledge.slice(0, 5000));
  if (input.inventoryContext) lines.push("", "Inventory/context:", input.inventoryContext.slice(0, 4000));

  lines.push(
    "",
    "Respond with ONLY a JSON object (no markdown fences) using exactly these keys:",
    '{"reply":"message to send","intent":"short intent label","qualified":true|false,"score":0-100,"handoff":true|false,"handoff_reason":"why or null","sentiment":"positive|neutral|negative","urgency":"low|medium|high","entities":["key needs/topics"],"next_actions":["1-3 concrete next steps"],"reasoning":"brief rationale"}',
    `Set handoff=true for complaints, refunds, legal/sensitive issues, explicit requests for a human, or when confidence is below ${input.config.handoffThreshold}%.`,
  );

  return lines.join("\n");
}

function parseJsonObject(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("LLM response contained no JSON object");
  return JSON.parse(cleaned.slice(start, end + 1));
}

export async function decideReply(input: AgentInput): Promise<AgentDecision> {
  if (input.config.provider === "fallback") {
    return ruleBasedDecision(input);
  }

  try {
    const adapter = getLlmAdapter(input.config.provider);
    const result = await adapter.complete({
      system: buildSystemPrompt(input),
      messages: [...input.history, { role: "user", content: input.latestMessage }],
      model: input.config.model,
      apiKey: input.config.apiKey,
      baseUrl: input.config.baseUrl,
      temperature: input.config.temperature,
      maxTokens: 900,
    });

    const parsed = decisionSchema.parse(parseJsonObject(result.text));
    return {
      reply: parsed.reply,
      intent: parsed.intent,
      qualified: parsed.qualified,
      score: Math.round(parsed.score),
      handoff: parsed.handoff,
      handoffReason: parsed.handoff_reason ?? null,
      sentiment: parsed.sentiment,
      urgency: parsed.urgency,
      entities: parsed.entities,
      nextActions: parsed.next_actions,
      reasoning: parsed.reasoning ?? null,
    };
  } catch (error) {
    console.warn(`[ai] provider "${input.config.provider}" failed, using rule-based fallback: ${(error as Error).message}`);
    return ruleBasedDecision(input);
  }
}
