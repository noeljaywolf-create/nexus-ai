import { z } from "zod";
import { getLlmAdapter } from "./llm/registry.js";
import type { LlmMessage, LlmUsage } from "./llm/types.js";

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
  /** Caller deadline covering primary + repair calls; aborts the HTTP request. */
  signal?: AbortSignal;
}

export interface AgentDecision {
  /** The actual source, not the requested provider; fallback must never masquerade as an LLM. */
  source?: "llm" | "fallback";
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
  infoUsed?: string[] | undefined;
  infoMissing?: string[] | undefined;
  usage?: LlmUsage | undefined;
}

function addUsage(a: LlmUsage | undefined, b: LlmUsage | undefined): LlmUsage | undefined {
  if (!a) return b;
  if (!b) return a;
  const sum = (x?: number, y?: number) => (x == null && y == null ? undefined : (x ?? 0) + (y ?? 0));
  return { promptTokens: sum(a.promptTokens, b.promptTokens), completionTokens: sum(a.completionTokens, b.completionTokens), totalTokens: sum(a.totalTokens, b.totalTokens) };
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
  info_used: z.array(z.string().max(300)).max(8).optional(),
  info_missing: z.array(z.string().max(300)).max(8).optional(),
});

function normEnum(value: unknown, synonyms: Record<string, string>, allowed: string[]): string | undefined {
  if (typeof value !== "string") return undefined;
  const k = value.trim().toLowerCase();
  if (allowed.includes(k)) return k;
  return synonyms[k];
}

/**
 * Tolerant pre-parse normalization for small/local models: case/synonym enum
 * variants map to the canonical values, unknown optional enums are dropped
 * instead of failing the whole decision, score is coerced/clamped, and
 * boolean-ish strings/numbers coerce. Required fields stay strict.
 */
export function normalizeDecisionInput(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const o: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  const urgency = normEnum(o.urgency, { urgent: "high", critical: "high", asap: "high", normal: "medium", moderate: "medium", standard: "medium", minor: "low", none: "low" }, ["low", "medium", "high"]);
  if (urgency) o.urgency = urgency; else delete o.urgency;
  const sentiment = normEnum(o.sentiment, { happy: "positive", glad: "positive", sad: "negative", angry: "negative", frustrated: "negative", ok: "neutral", okay: "neutral", fine: "neutral" }, ["positive", "neutral", "negative"]);
  if (sentiment) o.sentiment = sentiment; else delete o.sentiment;
  if (typeof o.score === "string" && o.score.trim() && !Number.isNaN(Number(o.score))) o.score = Number(o.score);
  if (typeof o.score === "number") o.score = Math.min(100, Math.max(0, o.score));
  for (const k of ["qualified", "handoff"] as const) {
    const v = o[k];
    if (typeof v === "string") {
      const s = v.trim().toLowerCase();
      if (["true", "yes", "1"].includes(s)) o[k] = true;
      else if (["false", "no", "0"].includes(s)) o[k] = false;
    } else if (typeof v === "number") o[k] = v !== 0;
  }
  return o;
}

function parseDecision(text: string) {
  return decisionSchema.parse(normalizeDecisionInput(parseJsonObject(text)));
}

function clipText(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function splitKnowledgeChunks(knowledge: string): string[] {
  return knowledge
    .split(/\n{2,}|(?=^\s*(?:About|Hours|Key policies|Policies|FAQ|Products|Services|Pricing|Delivery|Contact)\b)/gim)
    .flatMap((b) => b.split(/\n/))
    .map((l) => l.replace(/^[-*•]\s*/, "").trim())
    .filter((l) => l.length >= 12);
}

function topicTerms(question: string): string[] {
  const q = question.toLowerCase();
  const terms = new Set<string>();
  const add = (...xs: string[]) => xs.forEach((x) => terms.add(x));
  const qWords = q.match(/[a-z0-9]{3,}/g) || [];
  for (const w of qWords) if (!/^(the|and|for|you|your|are|can|how|what|when|where|with|this|that|have|has|from|our|about|please|want|need|like|much|does|there|any)$/i.test(w)) terms.add(w);
  if (/(hour|open|close|time|when|schedule)/.test(q)) add("hour", "open", "close", "time", "schedule", "mon", "tue", "wed", "thu", "fri", "sat", "sun");
  if (/(price|cost|how much|rate|fee|charge|quote)/.test(q)) add("price", "cost", "rate", "fee", "charge", "quote", "$", "usd", "eur", "gbp");
  if (/(deliver|shipping|ship|pickup|collect|location|address|where)/.test(q)) add("deliver", "delivery", "shipping", "pickup", "collect", "location", "address", "where");
  if (/(book|appoint|reservation|reserve|schedule)/.test(q)) add("book", "booking", "appointment", "reservation", "reserve", "schedule");
  if (/(refund|return|cancel|policy|warranty|guarantee)/.test(q)) add("refund", "return", "cancel", "policy", "warranty", "guarantee");
  if (/(service|product|offer|sell|menu|catalog|option)/.test(q)) add("service", "services", "product", "products", "offer", "menu", "catalog", "option");
  if (/(stock|available|availability|have)/.test(q)) add("stock", "available", "availability");
  return [...terms];
}

function extractRelevantSnippets(text: string | null | undefined, question: string, maxSnippets = 3, maxChars = 700): string[] {
  if (!text || !text.trim()) return [];
  const chunks = splitKnowledgeChunks(text);
  if (chunks.length === 0) return [];
  const terms = topicTerms(question);
  const scored = chunks.map((c) => {
    const lc = c.toLowerCase();
    let score = 0;
    for (const t of terms) if (t.length >= 2 && lc.includes(t)) score += t.length >= 5 ? 3 : 2;
    // slight boost for informative lines (numbers, times, currency, colons)
    if (/\d/.test(c)) score += 1;
    if (/[:$€£]/.test(c)) score += 1;
    return { c, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.c.length - b.c.length);

  const picked: string[] = [];
  let used = 0;
  for (const s of scored) {
    const line = clipText(s.c, 220);
    if (picked.some((p) => p === line)) continue;
    if (used + line.length > maxChars) break;
    picked.push(line);
    used += line.length;
    if (picked.length >= maxSnippets) break;
  }
  // If nothing scored but knowledge exists and question is general/about, include a short overview
  if (picked.length === 0 && /(what do you do|about|services|products|business|who are you|tell me)/i.test(question)) {
    for (const c of chunks.slice(0, 2)) {
      const line = clipText(c, 220);
      if (used + line.length > maxChars) break;
      picked.push(line);
      used += line.length;
    }
  }
  return picked;
}

/**
 * Deterministic, dependency-free decision used when no LLM is configured
 * or the configured provider fails. Grounds replies in provided business
 * knowledge/inventory context when available, and never invents facts.
 */
export function ruleBasedDecision(input: AgentInput): AgentDecision {
  const text = input.latestMessage.toLowerCase();

  const asksHuman = /\b(human|real person|agent|manager|supervisor|speak to|talk to|call me)\b/.test(text);
  const sensitive = /\b(refund|complaint|angry|disappointed|cancel|scam|fraud|legal|sue|are you crazy)\b/.test(text);
  const partnership = /\b(partnership|partnering|collaboration|collaborate|business partner)\b/.test(text);
  const buyingIntent = /(price|pricing|cost|how much|buy|purchase|order|demo|trial|subscribe|subscription|plan|quote|interested|offer|book|appointment|reserve)/.test(text);
  const availability = /\b(available|stock|in stock|have|do you have|delivery|ship|shipping)\b/.test(text);
  const sharedContact = /(\+?\d[\d\s\-()]{7,})|[\w.+-]+@[\w-]+\.[\w.]+/.test(text);
  const greeting = /^(hi|hello|hey|salam|hola|good (morning|afternoon|evening)|how are you)\b/.test(text.trim());
  const stop = /\b(stop|unsubscribe|opt out|remove me)\b/.test(text);

  const qualified = buyingIntent || sharedContact || availability;
  const negative = sensitive;
  const sentiment = negative ? "negative" : (qualified || greeting) ? "positive" : "neutral";
  const urgency = sensitive ? "high" : (buyingIntent || asksHuman) ? "medium" : "low";
  const handoff = asksHuman || sensitive || partnership;
  const score = handoff ? 30 : qualified ? 78 : greeting ? 25 : 35;

  const firstName = input.contactName?.split(" ")[0] ?? null;
  const lead = firstName ? ` ${firstName}` : "";

  const knowledgeSnippets = extractRelevantSnippets(input.config.knowledge, input.latestMessage, 3, 650);
  const inventorySnippets = extractRelevantSnippets(input.inventoryContext, input.latestMessage, 2, 350);
  const hasContext = knowledgeSnippets.length > 0 || inventorySnippets.length > 0;

  const contextBlock = () => {
    const parts: string[] = [];
    if (knowledgeSnippets.length) parts.push(knowledgeSnippets.map((s) => `- ${s}`).join("\n"));
    if (inventorySnippets.length) parts.push(`Inventory/catalog info:\n${inventorySnippets.map((s) => `- ${s}`).join("\n")}`);
    return parts.join("\n");
  };

  let reply: string;
  if (stop) {
    reply = `Understood${lead}. I can help stop further messages. If you'd like, tell me "STOP" to confirm opt-out, or let me know how I can assist now.`;
  } else if (handoff) {
    reply = partnership
      ? `Thanks for your interest in a partnership${lead}. I'll pass this to the team so a person can discuss the opportunity with you.`
      : `I hear you${lead}. I'll pass this to a person on our team so they can help you directly.`;
    if (hasContext) reply += `\n\nWhat I can confirm from our info:\n${contextBlock()}`;
  } else if (greeting) {
    if (knowledgeSnippets.length) {
      reply = `Hi${lead}! How can I help you today?\n\nHere is what I can share from our info:\n${knowledgeSnippets.slice(0, 2).map((s) => `- ${s}`).join("\n")}\n\nIf you tell me what you need (information, pricing, availability, or support), I can help further.`;
    } else {
      reply = `Hi${lead}! How can I help you today — are you looking for information, pricing, availability, or support?`;
    }
  } else if (hasContext) {
    // Grounded response using available business/inventory facts (no guessing).
    reply = `Thanks for reaching out${lead}. Here is what I can confirm from our available information:\n${contextBlock()}\n\n`;
    if (buyingIntent || availability) {
      reply += "If you share what you need (product/service, quantity, and timing), I can help with the next step. If you need a specific price, stock level, or commitment not shown above, I can connect you with a person to confirm.";
    } else {
      reply += "If you need details that are not shown above, tell me and I can help collect the right information or connect you with a person.";
    }
  } else if (buyingIntent || availability) {
    reply = `Thanks for reaching out${lead}! I can help with that. To point you to the best option, could you share what you need (product/service, quantity, and timing)?`;
    if (input.config.knowledge || input.inventoryContext) {
      reply += " I don't have that specific detail in the information available to me right now, but I can help you get an accurate answer from our team.";
    } else {
      reply += " I'll guide you from there and connect you with a person if specific pricing or availability needs confirmation.";
    }
  } else {
    reply = `Thanks for your message${lead}. I can help — could you tell me a bit more about what you're looking for so I can give you the most useful answer?`;
    if (!input.config.knowledge && !input.inventoryContext) {
      reply += " (Tip: adding your business details, hours, and policies in Settings helps me answer common questions more accurately.)";
    } else {
      reply += " I don't want to guess details that aren't available; I can connect you with a person if needed.";
    }
  }

  const intent = stop ? "opt_out" : partnership ? "partnership" : handoff ? "handoff_request" : buyingIntent ? "purchase_intent" : availability ? "availability" : greeting ? "greeting" : "general_inquiry";
  const entities = [buyingIntent ? "buying_intent" : null, availability ? "availability" : null, sharedContact ? "contact_shared" : null].filter(Boolean) as string[];
  const nextActions = handoff
    ? ["Acknowledge and collect details", "Escalate to a human owner", "Resolve within SLA and record outcome"]
    : qualified
      ? ["Answer with accurate info (no guessing)", "Confirm needs and qualify (budget/timeline/fit)", "Offer clear next step (quote, booking, or order)"]
      : ["Understand the request", "Provide helpful information", "Ask a qualifying follow-up question"];

  const infoUsed: string[] = [];
  if (knowledgeSnippets.length) infoUsed.push(...knowledgeSnippets.slice(0, 3).map((s) => `Business info: ${s}`));
  if (inventorySnippets.length) infoUsed.push(...inventorySnippets.slice(0, 2).map((s) => `Catalog: ${s}`));
  const infoMissing: string[] = [];
  if ((buyingIntent || availability) && !hasContext) infoMissing.push("Specific pricing, availability, or offer details are not in the provided business info/catalog.");
  if (/(hour|open|close|time|when|schedule)/.test(text) && knowledgeSnippets.length === 0) infoMissing.push("Hours/schedule details not found in provided info.");
  if (/(price|cost|how much|rate|fee|quote)/.test(text) && !knowledgeSnippets.some((s) => /\d|[$€£]|price|cost|rate|fee/i.test(s)) && !inventorySnippets.some((s) => /\d|[$€£]/.test(s))) infoMissing.push("Exact pricing not confirmed in provided info.");
  if (/(stock|available|availability|have)/.test(text) && !inventorySnippets.length) infoMissing.push("Live stock/availability not confirmed in provided catalog.");
  if (!input.config.knowledge && !input.inventoryContext) infoMissing.push("No business details or catalog have been added yet (add them in Settings/Inventory for more accurate answers).");

  return {
    reply,
    intent,
    qualified,
    score,
    handoff,
    handoffReason: handoff ? (partnership ? "Partnership requires human review" : sensitive ? "Sensitive issue/complaint detected" : "Customer requested a human") : null,
    sentiment,
    urgency,
    entities,
    nextActions,
    reasoning: hasContext
      ? "Rule-based fallback grounded in provided business knowledge/inventory context; no facts invented."
      : "Rule-based fallback: intent inferred from the message; asked for details or offered handoff without guessing missing information.",
    ...(infoUsed.length ? { infoUsed } : {}),
    ...(infoMissing.length ? { infoMissing } : {}),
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
    return { ...ruleBasedDecision(input), source: "fallback" };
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
      provider: input.config.provider,
      signal: input.signal,
    });

    let usage = result.usage;
    let parsed: ReturnType<typeof parseDecision>;
    try {
      parsed = parseDecision(result.text);
    } catch {
      // One repair retry for malformed/invalid JSON (common with small local
      // models). Transport/provider errors never reach here — they fall to
      // the outer catch — and a second failure also falls back safely.
      const retry = await adapter.complete({
        system: buildSystemPrompt(input),
        messages: [
          ...input.history,
          { role: "user", content: input.latestMessage },
          { role: "assistant", content: result.text.slice(0, 2000) },
          { role: "user", content: 'Your previous reply did not match the required JSON schema. Return ONLY corrected JSON with exactly these fields: reply (string), intent (string), qualified (boolean), score (0-100), handoff (boolean), handoff_reason (string or null), sentiment (positive|neutral|negative), urgency (low|medium|high), entities (string array), next_actions (string array), reasoning (string). No markdown, no explanation.' },
        ],
        model: input.config.model,
        apiKey: input.config.apiKey,
        baseUrl: input.config.baseUrl,
        temperature: 0,
        maxTokens: 900,
        provider: input.config.provider,
        signal: input.signal,
      });
      usage = addUsage(usage, retry.usage);
      parsed = parseDecision(retry.text);
    }
    return {
      source: "llm",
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
      infoUsed: parsed.info_used,
      infoMissing: parsed.info_missing,
      usage,
    };
  } catch (error) {
    console.warn(`[ai] provider "${input.config.provider}" failed, using rule-based fallback: ${(error as Error).message}`);
    const detail = (error as Error).message;
    // Provider adapters return controlled status/missing-key errors. Never expose
    // arbitrary upstream response text, tokens or prompt contents in the UI.
    const reason = /HTTP \d{3}/.exec(detail)?.[0] ?? (/key is missing|DNS resolution failed|empty completion|model name is invalid/.exec(detail)?.[0] ?? 'provider unavailable or invalid response');
    return { ...ruleBasedDecision(input), source: "fallback", handoff: true, handoffReason: `${input.config.provider} ${reason}; no automatic reply sent` };
  }
}

/** Only a working LLM may speak automatically; sensitive/repeated replies need a person. */
export function needsHumanReview(latestMessage: string, decision: AgentDecision, history: LlmMessage[]): boolean {
  if (decision.handoff || decision.source !== "llm") return true;
  // The model may still assert availability or a price that the catalog has not
  // verified. Until structured fact-checking exists, do not auto-send answers
  // to transactional enquiries, even when the provider returns valid JSON.
  if (/\b(stock|available|availability|inventory|price|cost|how much|reserve|reservation|deliver|delivery|shipping|refund|return)\b/i.test(latestMessage)) return true;
  if (/\b(partnership|partnering|collaboration|collaborate|are you crazy)\b|\bi said\b/i.test(latestMessage)) return true;
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
  return history.some((message) => message.role === "assistant" && normalize(message.content) === normalize(decision.reply));
}
