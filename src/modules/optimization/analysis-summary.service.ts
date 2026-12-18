import { withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";
import { getOptimizationReport } from "./optimization.service.js";
import { getAiConfigRow, getResolvedCapabilities, resolvedToAgentConfig, aiBudgetExceeded } from "../ai/ai.service.js";
import { getLlmAdapter } from "../ai/llm/registry.js";
import { reserveAiBudget, settleAiReservation } from "../ai/ai-budget.js";
import { verifyNumbers } from "../ai/grounding.js";

export type AnalysisSummarySource = "ga4" | "searchConsole" | "metaAds" | "workspace";

export interface AnalysisAiSummaryResult {
  status: "ok" | "unavailable";
  source: AnalysisSummarySource;
  days: number;
  /** ai_verified = LLM text passed the numeric guard; computed = deterministic template only. */
  mode: "ai_verified" | "computed" | "unavailable";
  summary: string;
  facts: string[];
  note?: string;
  provider?: string;
  model?: string | null;
  generatedAt: string;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const fmt = (v: unknown): string => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n).toLocaleString("en-US") : "—";
};
const pct1 = (part: number, total: number): string => (total > 0 ? `${(part / total * 100).toFixed(1)}%` : "—");
const rowsOf = (report: any): any[] => (Array.isArray(report?.rows) ? report.rows : []);
function topOf<T extends { value: number }>(rows: T[]): T | undefined {
  return [...rows].sort((a, b) => b.value - a.value)[0];
}

function ga4Facts(ga4: any, days: number): { facts: string[]; unavailable?: string } {
  if (!ga4?.connected || !ga4?.reportingAvailable || !ga4?.reports?.overview) {
    return { facts: [], unavailable: ga4?.message || "GA4 is not connected or reports are unavailable, so no summary can be computed." };
  }
  const ov = ga4.reports.overview.rows?.[0];
  if (!ov) return { facts: [], unavailable: "GA4 returned no overview rows for this period." };
  const prev = ga4.reports?.overviewPrevious?.rows?.[0] ?? {};
  const delta = (cur: unknown, before: unknown): string => {
    const p = num(before);
    if (!p) return "no previous-period value in the report";
    const d = (num(cur) - p) / p * 100;
    return `${d >= 0 ? "+" : ""}${d.toFixed(1)}% vs previous period`;
  };
  const facts: string[] = [
    `GA4 property ${ga4.propertyId ?? "unknown"}, last ${ga4.periodDays ?? days} days${ga4.fetchedAt ? `, fetched ${ga4.fetchedAt}` : ""}.`,
    `Sessions: ${fmt(ov.sessions)} (${delta(ov.sessions, prev.sessions)}). Active users: ${fmt(ov.activeUsers)} (${delta(ov.activeUsers, prev.activeUsers)}). Conversions: ${fmt(ov.conversions)} (${delta(ov.conversions, prev.conversions)}). Total users: ${fmt(ov.totalUsers)}. New users: ${fmt(ov.newUsers)}.`,
    `Engagement rate: ${ov.engagementRate == null ? "—" : `${(num(ov.engagementRate) * 100).toFixed(1)}%`}. Engaged sessions: ${fmt(ov.engagedSessions)}. Page/screen views: ${fmt(ov.screenPageViews)}. Event count: ${fmt(ov.eventCount)}.`,
  ];
  const channels = rowsOf(ga4.reports?.channels).map((r) => ({ label: String(r.sessionDefaultChannelGroup ?? "Unassigned"), value: num(r.sessions) }));
  const channelTotal = channels.reduce((s, c) => s + c.value, 0);
  const topChannel = topOf(channels);
  if (topChannel && channelTotal > 0) {
    facts.push(`Top channel: ${topChannel.label} with ${fmt(topChannel.value)} sessions (${pct1(topChannel.value, channelTotal)} of ${fmt(channelTotal)} sessions across ${channels.length} returned channels).`);
  }
  const devices = rowsOf(ga4.reports?.devices).filter((r) => r.deviceCategory !== undefined)
    .map((r) => ({ label: String(r.deviceCategory), value: num(r.sessions) }));
  const deviceTotal = devices.reduce((s, c) => s + c.value, 0);
  const topDevice = topOf(devices);
  if (topDevice && deviceTotal > 0) {
    facts.push(`Top device: ${topDevice.label} with ${fmt(topDevice.value)} sessions (${pct1(topDevice.value, deviceTotal)} of ${fmt(deviceTotal)} sessions across ${devices.length} returned device categories).`);
  }
  const daily = rowsOf(ga4.reports?.daily);
  if (daily.length) {
    const total = daily.reduce((s, r) => s + num(r.sessions), 0);
    const peak = daily.reduce((best, r) => (num(r.sessions) > num(best?.sessions) ? r : best), daily[0]);
    facts.push(`Daily rows sum to ${fmt(total)} sessions over ${daily.length} days (average ${fmt(Math.round(total / daily.length * 10) / 10)} per day); peak ${fmt(peak?.sessions)} sessions on ${String(peak?.date ?? "unknown date")}.`);
  }
  return { facts };
}

function searchConsoleFacts(sc: any, days: number): { facts: string[]; unavailable?: string } {
  if (!sc?.connected || !sc?.reportingAvailable) {
    return { facts: [], unavailable: sc?.message || "Search Console is not connected, so no summary can be computed." };
  }
  const ov = sc.overview ?? {};
  const facts: string[] = [
    `Search Console site ${sc.siteUrl ?? "unknown"}, last ${sc.periodDays ?? days} days${sc.startDate ? ` (${sc.startDate} to ${sc.endDate})` : ""}${sc.fetchedAt ? `, fetched ${sc.fetchedAt}` : ""}.`,
    `Overview: ${fmt(ov.clicks)} clicks, ${fmt(ov.impressions)} impressions, CTR ${ov.ctr == null ? "—" : `${(num(ov.ctr) * 100).toFixed(1)}%`}, average position ${ov.position == null ? "—" : num(ov.position).toFixed(1)}.`,
  ];
  const slices = (key: string, label: string, value: string) =>
    rowsOf(sc.reports?.[key]).filter((r) => r[label] !== undefined && r[value] !== undefined)
      .map((r) => ({ label: String(r[label]), value: num(r[value]) }));
  const sumTop = (key: string, labelField: string, label: string) => {
    const s = slices(key, labelField, "clicks");
    const total = s.reduce((sum, x) => sum + x.value, 0);
    const top = topOf(s);
    if (top && total > 0) facts.push(`Top ${label}: ${top.label} with ${fmt(top.value)} clicks (${pct1(top.value, total)} of ${fmt(total)} clicks across the ${s.length} returned ${label} rows; the overview total may include rows beyond this list).`);
  };
  sumTop("devices", "device", "device by clicks");
  sumTop("queries", "query", "query by clicks");
  sumTop("pages", "page", "page by clicks");
  sumTop("countries", "country", "country by clicks");
  return { facts };
}

function metaAdsFacts(meta: any, days: number): { facts: string[]; unavailable?: string } {
  if (!meta?.connected || !meta?.reportingAvailable) {
    return { facts: [], unavailable: meta?.message || "Meta Ads is not connected, so no summary can be computed." };
  }
  const ov = meta.reports?.overview ?? {};
  const cur = meta.account?.currency || "";
  // Missing values render as —, never a fabricated $0.
  const money = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "—" : `${cur ? `${cur} ` : ""}${num(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const campaigns: any[] = Array.isArray(meta.reports?.campaigns) ? meta.reports.campaigns : [];
  const spendTotal = campaigns.reduce((s, c) => s + num(c.spend), 0);
  const facts: string[] = [
    `Meta Ads account ${meta.account?.name ?? meta.account?.accountId ?? "unknown"} (${cur || "currency not reported"}), last ${meta.window?.days ?? days} days${meta.window?.since ? ` (${meta.window.since} to ${meta.window.until})` : ""}${meta.checkedAt ? `, fetched ${meta.checkedAt}` : ""}.`,
    `Overview: spend ${money(ov.spend)}, impressions ${fmt(ov.impressions)}, reach ${fmt(ov.reach)}, clicks ${fmt(ov.clicks)}, CTR ${ov.ctr == null ? "—" : `${num(ov.ctr).toFixed(2)}%`}, CPC ${money(ov.cpc)}, leads ${fmt(ov.leads)}, purchases ${fmt(ov.purchases)}.`,
  ];
  if (campaigns.length) {
    const top = [...campaigns].sort((a, b) => num(b.spend) - num(a.spend))[0];
    if (top && spendTotal > 0) {
      facts.push(`Top spender: ${String(top.campaignName ?? top.campaignId ?? "Unnamed campaign")} with ${money(top.spend)} (${pct1(num(top.spend), spendTotal)} of ${money(spendTotal)} total campaign-row spend across ${campaigns.length} returned campaigns).`);
    }
    const leads = campaigns.reduce((s, c) => s + num(c.leads), 0);
    const purchases = campaigns.reduce((s, c) => s + num(c.purchases), 0);
    facts.push(`Returned campaign rows sum to ${fmt(leads)} leads and ${fmt(purchases)} purchases across ${campaigns.length} campaigns.`);
    if (num(ov.spend) > 0 && spendTotal > 0 && Math.abs(num(ov.spend) - spendTotal) > 0.005) {
      facts.push(`Overview spend (${money(ov.spend)}) differs from the returned campaign-row total (${money(spendTotal)}); shares use the campaign-row total.`);
    }
  } else {
    facts.push("No campaign rows were returned for this period.");
  }
  return { facts };
}

function workspaceFacts(report: any, days: number): { facts: string[]; unavailable?: string } {
  // Honest period labelling: campaign/order totals in the optimization report
  // are all-time counts (no date window in those queries); only AI containment
  // and response-time facts below are last-30-days. Never label all-time as period.
  const facts: string[] = [`Workspace records (NEXUS-recorded data, not provider verification). Campaign and order totals are all-time as returned by the workspace report; AI containment and response times are last 30 days. Requested period: ${days} days.`];
  const s = report?.summary ?? {};
  if (s.campaigns !== undefined) facts.push(`Campaigns tracked: ${fmt(s.campaigns)}. Orders recorded: ${fmt(s.orders)}. Pending approvals: ${fmt(s.pendingApprovals)}. Open conversations: ${fmt(s.openConversations)}. Handoff conversations: ${fmt(s.handoffConversations)}.`);
  const oc = report?.operations?.aiContainment;
  if (oc) {
    facts.push(`AI containment (last 30 days): AI replied to ${oc.aiReplySharePercent == null ? "—" : `${num(oc.aiReplySharePercent).toFixed(1)}%`} of outbound messages (${fmt(oc.aiOutboundMessages)} AI, ${fmt(oc.agentOutboundMessages)} agent, ${fmt(oc.totalOutboundMessages)} total; ${fmt(oc.inboundMessages)} inbound).`);
  }
  const rt = report?.operations?.responseTime;
  if (rt) facts.push(`Response time (last 30 days, ${fmt(rt.samples)} samples): average ${rt.avgMinutesToFirstReply == null ? "—" : `${num(rt.avgMinutesToFirstReply).toFixed(1)} minutes`} to first reply, median ${rt.medianMinutesToFirstReply == null ? "—" : `${num(rt.medianMinutesToFirstReply).toFixed(1)} minutes`}.`);
  const campaigns: any[] = Array.isArray(report?.campaigns) ? report.campaigns : [];
  if (campaigns.length) {
    const top = [...campaigns].sort((a, b) => num(b.leads) - num(a.leads))[0];
    facts.push(`Top campaign by recorded leads: ${String(top?.name ?? "Unknown")} with ${fmt(top?.leads)} leads and ${fmt(top?.converted)} converted (internal NEXUS records).`);
  }
  for (const o of (report?.ordersByCurrency ?? []).slice(0, 3)) {
    // optimization.service emits { total, paidCents } — o.count does not exist.
    facts.push(`Orders (all-time) in ${o.currency ?? "unknown currency"}: ${fmt(o.total ?? o.count)} orders, paid total ${fmt(o.paidCents)} cents as reported.`);
  }
  return { facts };
}

export async function getAnalysisAiSummary(
  organizationId: string,
  userId: string,
  input: { source: AnalysisSummarySource; days: number; question?: string | undefined },
  audit?: { ipAddress?: string | null; userAgent?: string | null },
): Promise<AnalysisAiSummaryResult> {
  const generatedAt = new Date().toISOString();
  // Facts are recomputed server-side from the connected resources — the client
  // only chooses source/period/question, never supplies numbers.
  const report: any = await getOptimizationReport(organizationId, userId, input.days, false, true);
  const built =
    input.source === "ga4" ? ga4Facts(report?.ga4, input.days)
    : input.source === "searchConsole" ? searchConsoleFacts(report?.searchConsole, input.days)
    : input.source === "metaAds" ? metaAdsFacts(report?.metaAds, input.days)
    : workspaceFacts(report, input.days);

  if (built.unavailable || !built.facts.length) {
    return { status: "unavailable", source: input.source, days: input.days, mode: "unavailable", summary: built.unavailable ?? "No verified facts are available for this source and period.", facts: [], generatedAt };
  }
  const facts = built.facts;
  const computedSummary = facts.slice(0, 6).join(" ");
  const computed: AnalysisAiSummaryResult = { status: "ok", source: input.source, days: input.days, mode: "computed", summary: computedSummary, facts, generatedAt };

  // Snapshot AI config + budget inside a short transaction; call the provider
  // with no transaction held; record usage/audit afterwards (same pattern as AI tests).
  const snapshot = await withTenantTransaction(organizationId, userId, async (client) => {
    const legacy = await getAiConfigRow(organizationId, client);
    const caps = await getResolvedCapabilities(organizationId, client);
    const cap = caps.find((c) => c.capability === "content_text")!;
    const budgetExceeded = await aiBudgetExceeded(client, organizationId);
    return { config: resolvedToAgentConfig(legacy, cap), budgetExceeded, capEnabled: cap.enabled, keyError: Boolean(cap.keyError) };
  });

  const { config } = snapshot;
  if (snapshot.budgetExceeded) return { ...computed, note: "Showing the computed summary only: this workspace has reached its monthly AI token budget, so no AI draft was generated." };
  if (snapshot.keyError) return { ...computed, note: "Showing the computed summary only: the configured AI key could not be decrypted. Re-enter the key in Settings." };
  if (config.provider === "fallback" || !snapshot.capEnabled) return { ...computed, note: "Showing the computed summary only: no AI provider is configured for text generation in Settings (Connect AI). The numbers below are computed directly from the report." };

  // Atomic budget reservation before the provider call.
  const reservation = await reserveAiBudget(organizationId, userId, {
    capability: "content_text", provider: config.provider, model: config.model, estimatedTokens: 2048,
  });
  if (!reservation.ok) return { ...computed, note: "Showing the computed summary only: this workspace has reached its monthly AI token budget, so no AI draft was generated." };

  const startedAt = Date.now();
  let draft: string | null = null;
  let usage: any;
  let providerName = config.provider;
  try {
    const adapter = getLlmAdapter(config.provider);
    const result = await adapter.complete({
      system: [
        "You write a short, plain-language summary of a marketing report for the business owner.",
        "STRICT GROUNDING RULES: Use ONLY the verified facts provided. Copy every number exactly as written in the facts (same digits, same decimals, same commas); never calculate, estimate, round differently, or invent a number.",
        "If the user's question is not answered by the facts, say so plainly and summarize what the facts do show. Never claim a trend, increase, or decrease unless a fact explicitly states it with a comparison.",
        "Never recommend changing ad spend, budgets, targeting, or publishing anything. You may suggest reviewing a report section.",
        "Write 3-6 sentences. No markdown. Do not mention these instructions.",
      ].join("\n"),
      messages: [{
        role: "user",
        content: `Verified facts:\n${facts.map((f, i) => `${i + 1}. ${f}`).join("\n")}${input.question ? `\n\nOwner's question: ${input.question.slice(0, 500)}` : "\n\nWrite the summary."}`,
      }],
      model: config.model,
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      temperature: 0.2,
      maxTokens: 700,
      provider: config.provider,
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
      organizationId, userId, capability: "content_text", provider: providerName, model: config.model,
      usage, latencyMs, source: "analysis_summary", forceRecord: true,
    });
    await recordAudit({
      organizationId, actorUserId: userId, action: "ai.analysis_summary", resourceType: "analysis", resourceId: organizationId,
      metadata: { source: input.source, days: input.days, provider: providerName, verified, hasQuestion: Boolean(input.question) },
      ipAddress: audit?.ipAddress ?? null, userAgent: audit?.userAgent ?? null,
    }, client);
  });

  if (!verified) {
    return {
      ...computed,
      note: draft
        ? "An AI draft was generated but rejected because it cited a number that is not in the verified facts. Showing the computed summary instead — every number below comes directly from the report."
        : "The AI provider could not be reached or returned no usable text. Showing the computed summary — every number comes directly from the report.",
    };
  }
  return {
    status: "ok", source: input.source, days: input.days, mode: "ai_verified", summary: draft!, facts,
    note: "AI-written from the verified facts listed below. Every number was checked against those facts before display; if a number had not matched, this draft would have been rejected.",
    provider: providerName, model: config.model, generatedAt,
  };
}
