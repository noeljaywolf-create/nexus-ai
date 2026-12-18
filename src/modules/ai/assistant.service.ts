import { getAiConfigRow, getResolvedCapabilities, resolvedToAgentConfig } from "./ai.service.js";
import { reserveAiBudget, settleAiReservation } from "./ai-budget.js";
import { verifyNumbers } from "./grounding.js";
import { getLlmAdapter } from "./llm/registry.js";
import { executeAssistantTools, getAssistantTool, type AssistantToolResult } from "./tools/registry.js";
import { withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";

/**
 * Internal NEXUS assistant: retrieves only what the question needs through
 * the tool registry (never the whole database, never raw SQL), then explains
 * the retrieved facts. The numeric grounding guard rejects any AI sentence
 * citing a number that is not present in the tool output, and unavailable
 * tools are stated explicitly instead of being invented around.
 */

export type AssistantMode = "ai_verified" | "retrieved" | "unavailable";

export interface AssistantAnswer {
  mode: AssistantMode;
  answer: string;
  tools: Array<{ name: string; ok: boolean; error?: string }>;
  facts: string[];
  note?: string;
  provider?: string;
  model?: string | null;
  generatedAt: string;
}

const MAX_TOOLS = 4;
const MAX_FACT_CHARS = 2400;

/** Deterministic tool routing: keyword rules, capped, always tenant-scoped reads. */
export function selectToolsForQuestion(question: string): string[] {
  const q = question.toLowerCase();
  const picked: string[] = [];
  const add = (...names: string[]) => { for (const name of names) if (!picked.includes(name) && picked.length < MAX_TOOLS) picked.push(name); };
  const wants = (re: RegExp) => re.test(q);

  if (wants(/website|web ?site|traffic|visitor|page|link|tracking|analytics|seo|google analytics|ga4/)) add("get_website_analytics", "get_website_health_report");
  if (wants(/campaign|advert|ads?|marketing|spend|budget|roas|conversion|creative|impression|click|ctr/)) add("get_marketing_performance", "list_campaigns");
  if (wants(/order|revenue|sale|invoice|refund/)) add("get_orders");
  if (wants(/inventory|stock|product/)) add("get_inventory");
  if (wants(/approval|pending|decision|policy/)) add("get_pending_approvals");
  if (wants(/setting|config|integration|connected|provider|permission|member|admin/)) add("get_settings");
  if (wants(/follow|inbox|conversation|customer|reply|unanswered|attention|handoff/)) add("get_attention_queue", "get_inbox_counts");
  if (wants(/health|error|problem|alert|status|breaking|wrong|attention/)) add("get_system_health");
  if (wants(/event|activity|recent|what happened/)) add("get_recent_events");
  if (!picked.length) add("get_attention_queue", "get_marketing_performance", "get_system_health");
  return picked;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function factsFromResults(results: AssistantToolResult[]): string[] {
  return results.map((result) =>
    result.ok
      ? `${result.tool}: ${clip(JSON.stringify(result.data), MAX_FACT_CHARS)}`
      : `${result.tool}: UNAVAILABLE (${result.error ?? "failed"}). Do not state any metric for this area; say the data is unavailable.`,
  );
}

export async function askAssistant(organizationId: string, userId: string, question: string, audit?: { ipAddress?: string | null; userAgent?: string | null }): Promise<AssistantAnswer> {
  const generatedAt = new Date().toISOString();
  const toolNames = selectToolsForQuestion(question);

  // Permission check per tool against the caller's role (least privilege).
  const context = { organizationId, userId };
  const allowed = await withTenantTransaction(organizationId, userId, async (client) => {
    const { rows } = await client.query("SELECT role FROM memberships WHERE organization_id=$1 AND user_id=$2", [organizationId, userId]);
    return rows[0]?.role as string | undefined;
  });
  const { roleHasPermission } = await import("../../rbac/permissions.js");
  const permitted = toolNames.filter((name) => {
    const tool = getAssistantTool(name);
    return Boolean(tool && allowed && roleHasPermission(allowed, tool.permission));
  });
  const toolResults: AssistantToolResult[] = permitted.length
    ? await executeAssistantTools(permitted, context)
    : [];
  const facts = factsFromResults(toolResults);
  const toolSummary = toolResults.map((r) => ({ name: r.tool, ok: r.ok, ...(r.error ? { error: r.error } : {}) }));

  if (!facts.length) {
    return { mode: "unavailable", answer: "I could not retrieve any data for this question with your current permissions. Nothing was changed. Check Settings → your role, or ask an owner/admin.", tools: toolSummary, facts, generatedAt };
  }
  const retrievedAnswer = `Retrieved from your workspace (no AI explanation available):\n${facts.map((f) => `- ${f}`).join("\n")}`;

  const snapshot = await withTenantTransaction(organizationId, userId, async (client) => {
    const legacy = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilities(organizationId, client);
    return resolvedToAgentConfig(legacy, caps.find((c) => c.capability === "chat")!);
  });
  if (snapshot.provider === "fallback") {
    return { mode: "retrieved", answer: retrievedAnswer, tools: toolSummary, facts, note: "No AI provider is configured in Settings (Connect AI), so this is the raw retrieved data without an explanation.", generatedAt };
  }
  const reservation = await reserveAiBudget(organizationId, userId, { capability: "chat", provider: snapshot.provider, model: snapshot.model, estimatedTokens: 3000 });
  if (!reservation.ok) {
    return { mode: "retrieved", answer: retrievedAnswer, tools: toolSummary, facts, note: "Monthly AI token budget reached, so no AI explanation was generated; the retrieved data above is unaffected.", generatedAt };
  }

  const startedAt = Date.now();
  let draft: string | null = null;
  let usage: { promptTokens?: number | undefined; completionTokens?: number | undefined; totalTokens?: number | undefined } | undefined;
  let providerName = snapshot.provider;
  try {
    const adapter = getLlmAdapter(snapshot.provider);
    const result = await adapter.complete({
      system: [
        "You are NEXUS AI, the business assistant inside a multi-tenant CRM/marketing platform, answering its owner.",
        "GROUNDING RULES: Use ONLY the retrieved facts provided. Copy every number exactly as written there; never calculate, estimate or invent a number, and never claim an increase/decrease unless a fact states it with a comparison.",
        "Facts marked UNAVAILABLE mean that integration failed or is not connected: say the data is unavailable and suggest reconnecting or retrying. Never fill the gap with a guess.",
        "Clearly separate verified facts from hypotheses (label any hypothesis as a hypothesis).",
        "You may suggest actions a human can take, but you cannot change ad spend, publish, or send messages; such actions need approval.",
        "Keep it to 4-8 sentences, plain language, no markdown.",
      ].join("\n"),
      messages: [{ role: "user", content: `Owner's question: ${question.slice(0, 500)}\n\nRetrieved facts (tool: data):\n${facts.join("\n\n")}` }],
      model: snapshot.model,
      apiKey: snapshot.apiKey,
      baseUrl: snapshot.baseUrl,
      temperature: 0.2,
      maxTokens: 900,
      provider: snapshot.provider,
    });
    draft = result.text.trim();
    usage = result.usage;
    providerName = result.provider;
  } catch {
    draft = null;
  }
  const latencyMs = Date.now() - startedAt;
  const verified = Boolean(draft && draft.length >= 20 && verifyNumbers(draft, facts));

  await withTenantTransaction(organizationId, userId, async (client) => {
    await settleAiReservation(client, reservation.reservationId, {
      organizationId, userId, capability: "chat", provider: providerName, model: snapshot.model,
      usage, latencyMs, source: "assistant", forceRecord: true,
    });
    await recordAudit({
      organizationId, actorUserId: userId, action: "ai.assistant_answered", resourceType: "assistant",
      metadata: { verified, tools: permitted, questionLength: question.length },
      ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null,
    }, client);
  });

  if (!verified) {
    return {
      mode: "retrieved", answer: retrievedAnswer, tools: toolSummary, facts,
      note: draft
        ? "An AI explanation was generated but rejected because it cited a number that is not in the retrieved data. Showing the retrieved data instead."
        : "The AI provider could not be reached, so here is the retrieved data without an explanation.",
      generatedAt,
    };
  }
  return {
    mode: "ai_verified", answer: draft!, tools: toolSummary, facts,
    note: "AI explanation grounded in the retrieved facts below; every number was checked against them before display.",
    provider: providerName, model: snapshot.model, generatedAt,
  };
}
