"use client";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, formatDate, formatMoney } from "@/lib/api";
import { formatAnalyticsDimension, formatAnalyticsMetric } from "@/lib/analytics-format";
import { Alert, LoadingState, PageHeader } from "@/components/ui";
import { DataStateBadge, MetricProvenance, type DataState } from "@/components/ui/data-state";

type Tone = "slate" | "teal" | "emerald" | "amber" | "rose";

interface EventBreakdownEntry {
  count?: number;
  valueCents?: number;
}

interface CampaignRow {
  id: string;
  name: string;
  status: string;
  leads?: number;
  converted?: number;
  conversionRate?: number;
  spendCents?: number;
  revenueCents?: number;
  roi?: number | null;
  eventBreakdown?: Record<string, EventBreakdownEntry>;
}

interface Recommendation {
  type?: string;
  priority?: string;
  entityId?: string;
  message?: string;
  why?: string;
  suggestedActions?: string[];
}

interface OptimizationReport {
  campaigns?: CampaignRow[];
  operations?: {
    aiContainment?: {
      aiReplySharePercent?: number | null;
      aiOutboundMessages?: number;
      agentOutboundMessages?: number;
      totalOutboundMessages?: number;
      inboundMessages?: number;
      conversationsWithAiActivity?: number;
      conversationsInHandoffOrPaused?: number;
    };
    responseTime?: {
      avgMinutesToFirstReply?: number | null;
      medianMinutesToFirstReply?: number | null;
      samples?: number;
    };
  };
  ordersByCurrency?: Array<{ currency?: string; total?: number | string; paidCents?: number }>;
  recommendations?: Recommendation[];
  notes?: string[];
  summary?: { handoffConversations?: number; openConversations?: number; orders?: number; campaigns?: number; pendingApprovals?: number };
  ga4?: Ga4Data;
  searchConsole?: SearchConsoleData;
}

interface CampaignOverview {
  summary?: {
    active?: number;
    leads?: number;
    conversions?: number;
    averageConversionRate?: number;
  };
}

interface AdPlan {
  id: string;
  name: string;
  provider: string;
  objective?: string;
  dailyBudgetCents?: number | null;
  lifetimeBudgetCents?: number | null;
  creatives?: unknown[];
  metadata?: { campaignId?: string };
  externalCampaignId?: string;
  status: string;
}

interface AdConnector {
  provider: string;
  name: string;
  status?: string;
  liveSync?: boolean;
}

interface AdIntegrations {
  connectors?: AdConnector[];
}

interface Order {
  id: string;
  status?: string;
  totalCents?: number;
  currency?: string;
  externalId?: string;
  createdAt?: string;
}

interface OrdersResponse {
  orders?: Order[];
  total?: number;
}

interface Conversation {
  status?: string;
}

interface ConversationsResponse {
  conversations?: Conversation[];
  total?: number;
}

interface AttentionItem {
  id: string;
  title?: string;
  reason?: string;
  suggestedAction?: string;
  priority?: string;
  assignedUserName?: string;
  sla?: { state?: string; ageMinutes?: number | null };
}

interface AttentionData {
  items?: AttentionItem[];
  summary?: { total?: number; high?: number; medium?: number };
}

interface Ga4Header {
  name: string;
}

interface Ga4Row {
  [key: string]: unknown;
}

interface Ga4Report {
  dimensionHeaders?: Ga4Header[];
  metricHeaders?: Ga4Header[];
  rows?: Ga4Row[];
  rowCount?: number;
  note?: string;
}

interface Ga4AvailableItem {
  apiName: string;
  uiName?: string;
  category?: string;
  type?: string;
  description?: string;
}

interface Ga4Data {
  connected?: boolean;
  reportingAvailable?: boolean;
  message?: string;
  errors?: string[];
  reports?: Record<string, Ga4Report | undefined> & {
    overview?: Ga4Report;
    overviewPrevious?: Ga4Report;
    googleTrafficSummary?: Ga4Report;
  };
  propertyId?: string;
  measurementId?: string;
  periodDays?: number;
  detailLevel?: "summary" | "full";
  fetchedAt?: string;
  cached?: boolean;
  latestReportedDate?: string;
  note?: string;
  available?: {
    metricCount?: number;
    dimensionCount?: number;
    metrics?: Ga4AvailableItem[];
    dimensions?: Ga4AvailableItem[];
  };
}

interface SearchConsoleData {
  connected?: boolean;
  reportingAvailable?: boolean;
  message?: string;
  errors?: string[];
  overview?: { clicks?: number; impressions?: number; ctr?: number; position?: number };
  reports?: Record<string, { rows?: Array<Record<string, unknown>> } | undefined>;
  siteUrl?: string;
  periodDays?: number;
  startDate?: string;
  endDate?: string;
  fetchedAt?: string;
  cached?: boolean;
  notes?: string[];
}

interface MetaAdsCampaign {
  campaignId?: string;
  campaignName?: string;
  spend?: number;
  impressions?: number;
  clicks?: number;
  ctr?: number;
  cpc?: number;
  leads?: number;
  purchases?: number;
}

interface MetaAdsData {
  connected?: boolean;
  reportingAvailable?: boolean;
  message?: string;
  warnings?: string[];
  account?: { name?: string; accountId?: string; currency?: string };
  reports?: { overview?: Record<string, number | undefined>; campaigns?: MetaAdsCampaign[] };
  window?: { days?: number; since?: string; until?: string };
  checkedAt?: string;
}

function Card({ title, value, hint, tone = "slate" }: { title: string; value: React.ReactNode; hint?: string; tone?: Tone }) {
  const tones: Record<Tone, string> = { slate: "bg-white", teal: "bg-emerald-50 border-emerald-100", emerald: "bg-emerald-50 border-emerald-100", amber: "bg-amber-50 border-amber-100", rose: "bg-rose-50 border-rose-100" };
  return (
    <div className={`card p-4 ${tones[tone] || tones.slate}`}>
      <div className="text-sm text-slate-600">{title}</div>
      <div className="text-2xl font-semibold mt-1 text-slate-900">{value}</div>
      {hint && <div className="text-xs text-slate-500 mt-1">{hint}</div>}
    </div>
  );
}

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function getErrorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return "Failed to load analysis";
}

function toFiniteNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") { const n = Number(v); return Number.isFinite(n) ? n : null; }
  return null;
}
function countOrDash(v: unknown): string {
  const n = toFiniteNumber(v);
  return n == null ? "—" : String(n);
}
function centsUnknownCurrency(v: unknown): string {
  const n = toFiniteNumber(v);
  return n == null ? "—" : `${n.toLocaleString()}¢`;
}
function moneyKnownCurrency(cents: unknown, currency?: string | null): string {
  const n = toFiniteNumber(cents);
  if (n == null) return "—";
  const cur = typeof currency === "string" ? currency.trim().toUpperCase() : "";
  if (!cur || cur === "UNKNOWN") return `${n.toLocaleString()}¢`;
  try { return formatMoney(n, cur); } catch { return `${n.toLocaleString()}¢`; }
}

export default function AnalysisPage() {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<OptimizationReport | null>(null);
  const [overview, setOverview] = useState<CampaignOverview | null>(null);
  const [adPlans, setAdPlans] = useState<AdPlan[]>([]);
  const [adIntegrations, setAdIntegrations] = useState<AdIntegrations | null>(null);
  const [orders, setOrders] = useState<OrdersResponse>({ orders: [] });
  const [conversations, setConversations] = useState<ConversationsResponse>({ conversations: [] });
  const [attention, setAttention] = useState<AttentionData | null>(null);
  const [metaAds, setMetaAds] = useState<MetaAdsData | null>(null);
  const [ga4Data, setGa4Data] = useState<Ga4Data | null>(null);
  const [searchData, setSearchData] = useState<SearchConsoleData | null>(null);
  const [providerErrors, setProviderErrors] = useState<{ga4?: string; search?: string; meta?: string}>({});
  const [providerRevision, setProviderRevision] = useState(0);
  const [fullGa4Days, setFullGa4Days] = useState<number | null>(null);
  const [ga4DetailLoading, setGa4DetailLoading] = useState(false);
  const loadController = useRef<AbortController | null>(null);
  const [expandedCampaign, setExpandedCampaign] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState({ report: false, overview: false, plans: false, integrations: false, orders: false, conversations: false, attention: false });

  const load = useCallback(async (d: number, refresh = false) => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true); setErr(null);
    setLoaded({ report: false, overview: false, plans: false, integrations: false, orders: false, conversations: false, attention: false });
    setReport(null); setOverview(null); setAdPlans([]); setOrders({orders:[]}); setConversations({conversations:[]}); setAttention(null);
    try {
      const opts = {signal:controller.signal};
      const [r, o, p, i, ord, conv, att] = await Promise.allSettled([
        api<{ report?: OptimizationReport } | OptimizationReport>(`/optimization/report?days=${d}&refresh=${refresh}&external=false`,opts),
        api<{ overview?: CampaignOverview } | CampaignOverview>(`/campaigns/overview?days=${d}`,opts),
        api<{ plans?: AdPlan[] }>("/ads/plans",opts),
        api<AdIntegrations>("/ads/integrations",opts),
        api<OrdersResponse>("/orders?limit=50",opts),
        api<ConversationsResponse>("/conversations?limit=50",opts),
        api<{ attention?: AttentionData } | AttentionData>("/operations/attention?limit=30",opts),
      ]);
      if(controller.signal.aborted) return;
      if (r.status === "fulfilled") { const v = r.value; setReport(("report" in (v as object) ? (v as { report?: OptimizationReport }).report : v) as OptimizationReport | null); }
      if (o.status === "fulfilled") { const v = o.value; setOverview(("overview" in (v as object) ? (v as { overview?: CampaignOverview }).overview : v) as CampaignOverview | null); }
      if (p.status === "fulfilled") setAdPlans((p.value as { plans?: AdPlan[] })?.plans || []);
      if (i.status === "fulfilled") setAdIntegrations(i.value);
      if (ord.status === "fulfilled") setOrders(ord.value);
      if (conv.status === "fulfilled") setConversations(conv.value);
      if (att.status === "fulfilled") { const v = att.value; setAttention(("attention" in (v as object) ? (v as { attention?: AttentionData }).attention : v) as AttentionData | null); }
      setLoaded({ report: r.status === "fulfilled", overview: o.status === "fulfilled", plans: p.status === "fulfilled", integrations: i.status === "fulfilled", orders: ord.status === "fulfilled", conversations: conv.status === "fulfilled", attention: att.status === "fulfilled" });
      const failed = [r, o, p, i, ord, conv, att].filter((x) => x.status === "rejected").length;
      if (failed) setErr(`Some data sources could not load (${failed}). Showing available data.`);
    } catch (e: unknown) {
      setErr(getErrorMessage(e));
    } finally {
      if(!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(days); return () => loadController.current?.abort(); }, [days, load]);
  useEffect(() => {
    const controller = new AbortController();
    const full = fullGa4Days === days;
    if (!full) setGa4Data(null);
    setGa4DetailLoading(full); setSearchData(null); setMetaAds(null); setProviderErrors({});
    const opts={signal:controller.signal};
    void api<{ga4:Ga4Data}>(`/analytics/ga4?days=${days}&refresh=${providerRevision > 0}&detail=${full ? "full" : "summary"}`,opts)
      .then(v=>{if(!controller.signal.aborted)setGa4Data(v.ga4);})
      .catch(e=>{if(!controller.signal.aborted)setProviderErrors(old=>({...old,ga4:getErrorMessage(e)}));})
      .finally(()=>{if(!controller.signal.aborted)setGa4DetailLoading(false);});
    void api<{searchConsole:SearchConsoleData}>(`/analytics/search-console?days=${days}`,opts)
      .then(v=>{if(!controller.signal.aborted)setSearchData(v.searchConsole);})
      .catch(e=>{if(!controller.signal.aborted)setProviderErrors(old=>({...old,search:getErrorMessage(e)}));});
    void api<{metaAds:MetaAdsData}>(`/ads/meta/report?days=${days}`,opts)
      .then(v=>{if(!controller.signal.aborted)setMetaAds(v.metaAds);})
      .catch(e=>{if(!controller.signal.aborted)setProviderErrors(old=>({...old,meta:getErrorMessage(e)}));});
    return ()=>controller.abort();
  },[days,providerRevision,fullGa4Days]);

  const campaigns = report?.campaigns || [];
  const ops = report?.operations || {};
  const ai = ops.aiContainment || {};
  const rt = ops.responseTime || {};
  const ordersByCurrency = report?.ordersByCurrency || [];

  const totalLeads = campaigns.reduce((n, c) => n + Number(c.leads || 0), 0);
  const totalConverted = campaigns.reduce((n, c) => n + Number(c.converted || 0), 0);
  const totalSpend = campaigns.reduce((n, c) => n + Number(c.spendCents || 0), 0);
  const totalRevenue = campaigns.reduce((n, c) => n + Number(c.revenueCents || 0), 0);
  const convRate = totalLeads > 0 ? Math.round((totalConverted / totalLeads) * 1000) / 10 : 0;
  const roi = totalSpend > 0 ? Math.round(((totalRevenue - totalSpend) / totalSpend) * 1000) / 10 : null;

  const paidOrders = useMemo(
    () => (orders.orders || []).filter((o) => ["paid", "fulfilled", "completed"].includes(o.status || "")),
    [orders.orders],
  );
  const paidRevenueCents = paidOrders.reduce((n, o) => n + Number(o.totalCents || 0), 0);
  const paidByCurrency = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of paidOrders) {
      const cur = typeof o.currency === "string" && o.currency.trim() ? o.currency.trim().toUpperCase() : "unknown";
      map.set(cur, (map.get(cur) || 0) + Number(o.totalCents || 0));
    }
    return Array.from(map.entries()).map(([currency, cents]) => ({ currency, cents }));
  }, [paidOrders]);
  const openConvs = (conversations.conversations || []).filter((c) => ["open", "pending", "handoff"].includes(c.status || "")).length;
  const attentionItems = attention?.items || [];
  const hasReport = !loading && loaded.report && report != null;
  const hasOrders = !loading && loaded.orders;
  const hasConversations = !loading && loaded.conversations;
  const hasAttention = !loading && loaded.attention;
  const hasOverview = !loading && loaded.overview && overview != null;
  const unavailableHint = loading ? "Loading…" : "Unavailable — source failed to load";
  const ordersTotalKnown = toFiniteNumber(orders.total);
  const conversationsTotalKnown = toFiniteNumber(conversations.total);
  const reportOpenConversations = hasReport ? toFiniteNumber(report?.summary?.openConversations) : null;
  const attentionTotal = hasAttention ? toFiniteNumber(attention?.summary?.total) : null;
  const attentionHigh = hasAttention ? toFiniteNumber(attention?.summary?.high) : null;
  const attentionMedium = hasAttention ? toFiniteNumber(attention?.summary?.medium) : null;

  const exportCsv = () => {
    const lines: string[] = [];
    lines.push(["campaign", "status", "leads", "converted", "conversionRate", "spendCents", "revenueCents", "roiPercent", "eventBreakdown"].join(","));
    for (const c of campaigns) {
      const cr = c.conversionRate ?? (Number(c.leads) > 0 ? Math.round((Number(c.converted) / Number(c.leads)) * 1000) / 10 : 0);
      const ev = c.eventBreakdown ? Object.entries(c.eventBreakdown).map(([k, v]) => `${k}:${v?.count ?? ""}`).join(" | ") : "";
      lines.push([csvEscape(c.name), csvEscape(c.status), csvEscape(c.leads), csvEscape(c.converted), csvEscape(cr), csvEscape(c.spendCents), csvEscape(c.revenueCents), csvEscape(c.roi ?? ""), csvEscape(ev)].join(","));
    }
    lines.push("");
    lines.push([csvEscape("note"), csvEscape("Campaign totals are sampled over up to 50 campaigns from the optimization report; paid order revenue is summed over paid orders in the loaded orders sample (limit 50); attributed campaign cents have no specified currency")].join(","));
    lines.push(["metric", "value"].join(","));
    const metrics: Array<[string, unknown]> = [["totalLeads", totalLeads], ["totalConverted", totalConverted], ["conversionRatePercent", convRate], ["attributedRevenueCents", totalRevenue], ["attributedSpendCents", totalSpend], ["roiPercent", roi ?? ""], ["ordersPaidRevenueCents", paidRevenueCents], ["aiReplySharePercent", ai.aiReplySharePercent ?? ""], ["avgMinutesToFirstReply", rt.avgMinutesToFirstReply ?? ""], ["medianMinutesToFirstReply", rt.medianMinutesToFirstReply ?? ""]];
    metrics.forEach(([k, v]) => lines.push([csvEscape(k), csvEscape(v)].join(",")));
    lines.push("");
    lines.push(["ordersByCurrency", "total", "paidCents"].join(","));
    for (const r of ordersByCurrency) lines.push([csvEscape(r.currency), csvEscape(r.total), csvEscape(r.paidCents)].join(","));
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = `nexus-analysis-${days}d.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const breakdownText = (ev?: Record<string, EventBreakdownEntry>) => {
    if (!ev) return "No tracked events";
    const parts = Object.entries(ev).map(([k, v]) => `${k}: ${countOrDash(v?.count)}`);
    return parts.length ? parts.join(" • ") : "No tracked events";
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analysis & conversions"
        description="Workspace performance, customer response, conversions, and connected analytics. Provider data appears only when reporting access is working."
        actions={
          <div className="flex flex-wrap gap-2 items-center">
            <label className="text-sm text-slate-600" htmlFor="analysis-days">Period:</label>
             <select id="analysis-days" className="input py-1.5 text-sm w-28" value={days} onChange={(e) => {
               setReport(null); setOverview(null); setGa4Data(null); setSearchData(null); setMetaAds(null);
               setDays(Number(e.target.value));
             }}>
              <option value={1}>Today</option>
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days</option>
            </select>
             <button className="btn-secondary" disabled={loading} onClick={() => {void load(days, true);setProviderRevision(v=>v+1);}}>Refresh</button>
            <button className="btn-secondary" onClick={exportCsv} disabled={loading}>Export CSV</button>
            <Link href="/ads" className="btn-secondary">Ads</Link>
            <Link href="/ads/configuration" className="btn-secondary">Connect analytics &amp; ads</Link>
            <Link href="/campaigns" className="btn-secondary">Campaigns</Link>
          </div>
        }
      />
      {err ? <Alert variant="warning" dismissible onDismiss={() => setErr(null)} title="Some analysis data may be incomplete">{err}</Alert> : null}
      {loading ? <div className="card"><LoadingState label="Loading analysis..." /></div> : null}

      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card title="Leads (sampled campaigns)" value={hasReport ? totalLeads : "—"} hint={hasReport ? `${totalConverted} converted in sampled campaigns (up to 50)` : unavailableHint} tone="teal" />
        <Card title="Conversion rate (sampled)" value={hasReport && totalLeads > 0 ? `${convRate}%` : "—"} hint={hasReport ? (totalLeads > 0 ? "Leads to converted in sampled campaigns" : "No lead data in sampled campaigns yet") : unavailableHint} tone="emerald" />
        <Card title="Attributed revenue (sampled, currency n/a)" value={hasReport ? centsUnknownCurrency(totalRevenue) : "—"} hint={hasReport ? `Spend ${centsUnknownCurrency(totalSpend)} • ROI ${roi == null ? "—" : `${roi}%`} (event values, currency not specified)` : unavailableHint} tone="emerald" />
        <Card title="Paid orders revenue (sampled orders)" value={!hasOrders ? "—" : paidByCurrency.length === 0 ? "—" : paidByCurrency.length === 1 ? moneyKnownCurrency(paidRevenueCents, paidByCurrency[0]?.currency) : `${paidByCurrency.length} currencies`} hint={hasOrders ? `${ordersTotalKnown != null ? `${ordersTotalKnown} orders total (API total)` : `${(orders.orders || []).length} loaded orders (sampled)`}; revenue summed over ${paidOrders.length} paid in loaded sample` : unavailableHint} tone="slate" />
      </div>

      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card title="Open conversations" value={reportOpenConversations != null ? reportOpenConversations : hasConversations ? openConvs : "—"} hint={reportOpenConversations != null ? `${conversationsTotalKnown != null ? `${conversationsTotalKnown} total conversations (API total)` : "Total from optimization report"}` : hasConversations ? `${openConvs} open in sampled ${(conversations.conversations || []).length} conversations${conversationsTotalKnown != null ? ` of ${conversationsTotalKnown} total` : ""}` : unavailableHint} />
        <Card title="Needs attention" value={attentionTotal != null ? attentionTotal : hasReport ? countOrDash(report?.summary?.handoffConversations) : "—"} hint={hasAttention ? `${countOrDash(attentionHigh)} high • ${countOrDash(attentionMedium)} medium` : hasReport ? "Handoff count from optimization report" : unavailableHint} tone={(attentionHigh ?? 0) > 0 ? "amber" : "slate"} />
        <Card title="AI reply share (30d)" value={hasReport ? (ai.aiReplySharePercent == null ? "—" : `${ai.aiReplySharePercent}%`) : "—"} hint={hasReport ? `${countOrDash(ai.aiOutboundMessages)} AI / ${countOrDash(ai.totalOutboundMessages)} outbound msgs` : unavailableHint} tone="teal" />
        <Card title="Avg first response" value={hasReport ? (rt.avgMinutesToFirstReply == null ? "—" : `${rt.avgMinutesToFirstReply} min`) : "—"} hint={hasReport ? `Median ${rt.medianMinutesToFirstReply == null ? "—" : `${rt.medianMinutesToFirstReply} min`} • ${countOrDash(rt.samples)} samples` : unavailableHint} tone={rt.avgMinutesToFirstReply != null && rt.avgMinutesToFirstReply > 60 ? "amber" : "slate"} />
      </div>

      <section className="card p-5">
        <h2 className="font-semibold mb-3">Conversion funnel (tracked in NEXUS)</h2>
        <p className="text-sm text-slate-500 mb-4">A simplified view of how conversations and campaigns move toward outcomes (based on captured data). Connect ad platform APIs for live click/impression/platform-conversion sync.</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Conversations</div><div className="text-xl font-semibold">{hasConversations ? (conversationsTotalKnown != null ? conversationsTotalKnown : (conversations.conversations || []).length) : "—"}</div><div className="text-xs text-slate-500 mt-1">{hasConversations ? `${openConvs} open/pending/handoff in sampled ${(conversations.conversations || []).length}` : unavailableHint}</div></div>
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Leads (campaigns, sampled)</div><div className="text-xl font-semibold">{hasReport ? totalLeads : "—"}</div><div className="text-xs text-slate-500 mt-1">{hasReport ? "Tracked leads in sampled campaigns (up to 50)" : unavailableHint}</div></div>
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Converted leads (sampled)</div><div className="text-xl font-semibold">{hasReport ? totalConverted : "—"}</div><div className="text-xs text-slate-500 mt-1">{hasReport ? (totalLeads > 0 ? `${convRate}% conversion rate (sampled)` : "—") : unavailableHint}</div></div>
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Orders</div><div className="text-xl font-semibold">{hasOrders ? (ordersTotalKnown != null ? ordersTotalKnown : (orders.orders || []).length) : "—"}</div><div className="text-xs text-slate-500 mt-1">{hasOrders ? (ordersTotalKnown != null ? "API total; revenue below is sampled" : "Loaded sample only") : unavailableHint}</div></div>
          <div className="rounded-xl border p-4 bg-emerald-50 border-emerald-100"><div className="text-xs text-slate-600">Attributed / paid revenue</div><div className="text-xl font-semibold">{hasOrders && paidByCurrency.length === 1 ? moneyKnownCurrency(paidRevenueCents, paidByCurrency[0]?.currency) : hasReport ? centsUnknownCurrency(totalRevenue) : "—"}</div><div className="text-xs text-slate-500 mt-1">Attributed {hasReport ? `${centsUnknownCurrency(totalRevenue)} (currency n/a, sampled)` : "—"} • Paid sampled {hasOrders ? moneyKnownCurrency(paidRevenueCents, paidByCurrency.length === 1 ? paidByCurrency[0]?.currency : null) : "—"}</div></div>
        </div>
      </section>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Campaign performance &amp; conversion drilldown</h2><span className="text-xs text-slate-500">Click a row for event breakdown</span></div>
          <div className="overflow-auto">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Campaign</th><th>Status</th><th>Leads</th><th>Conv</th><th>Conv %</th><th>Spend (¢, currency n/a)</th><th>Revenue (¢, currency n/a)</th><th>ROI</th></tr></thead><tbody>
              {campaigns.map((c) => (
                <Fragment key={c.id}>
                  <tr className="border-t hover:bg-slate-50 cursor-pointer" onClick={() => setExpandedCampaign(expandedCampaign === c.id ? null : c.id)}>
                    <td className="p-2 font-medium"><span className="mr-1 text-slate-400">{expandedCampaign === c.id ? "▾" : "▸"}</span>{c.name}</td>
                    <td><span className="badge bg-slate-100 text-slate-700">{c.status || "—"}</span></td><td>{countOrDash(c.leads)}</td><td>{countOrDash(c.converted)}</td><td>{c.conversionRate != null ? `${c.conversionRate}%` : Number(c.leads) > 0 ? `${Math.round((Number(c.converted) / Number(c.leads)) * 1000) / 10}%` : "—"}</td><td>{centsUnknownCurrency(c.spendCents)}</td><td>{centsUnknownCurrency(c.revenueCents)}</td><td>{c.roi == null ? "—" : `${c.roi}%`}</td>
                  </tr>
                  {expandedCampaign === c.id && (
                    <tr className="bg-slate-50/70"><td colSpan={8} className="p-3 text-xs text-slate-700">
                      <div className="font-medium mb-1">Conversion &amp; tracking event drilldown</div>
                      <div className="mb-1">{breakdownText(c.eventBreakdown)}</div>
                      {c.eventBreakdown && Object.keys(c.eventBreakdown).length > 0 && (
                        <div className="flex flex-wrap gap-2 mt-2">{Object.entries(c.eventBreakdown).map(([k, v]) => <span key={k} className="badge bg-white border border-slate-200 text-slate-700">{k}: {countOrDash(v?.count)}{v?.valueCents ? ` (${centsUnknownCurrency(v.valueCents)}, currency n/a)` : ""}</span>)}</div>
                      )}
                      <div className="mt-2 text-slate-500">Linked/ad platform click/impression/conversion sync from Meta/Google requires provider API setup. Tracked events shown are those ingested in NEXUS.</div>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {campaigns.length === 0 && <tr><td colSpan={8} className="p-4 text-slate-500">{loading ? "Loading campaign data…" : hasReport ? "No campaign data in the sampled campaigns yet. Create campaigns, track events/leads, and record conversions/orders to see performance here." : "Campaign data unavailable — the optimization report failed to load."}</td></tr>}
            </tbody></table>
          </div>
          <p className="text-xs text-slate-500 mt-2">Showing sampled campaigns (up to 50 from the optimization report); spends/revenue are event cents with no specified currency.</p>
          {hasOverview && overview?.summary && <div className="mt-1 text-xs text-slate-500">Campaign overview ({days}d, up to 200 campaigns): active {countOrDash(overview.summary.active)}, leads {countOrDash(overview.summary.leads)}, conversions {countOrDash(overview.summary.conversions)}, avg conv {overview.summary.averageConversionRate == null ? "—" : `${overview.summary.averageConversionRate}%`}.</div>}
        </section>

        <section className="card p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">SLA, AI containment &amp; attention</h2><Link href="/inbox" className="text-sm text-emerald-700 hover:underline">Open inbox</Link></div>
          <div className="grid sm:grid-cols-2 gap-3 mb-4">
            <div className="border rounded-xl p-3"><div className="text-xs text-slate-500">AI containment (30d)</div><div className="text-lg font-semibold">{hasReport ? (ai.aiReplySharePercent == null ? "—" : `${ai.aiReplySharePercent}%`) : "—"}</div><div className="text-xs text-slate-500 mt-1">{hasReport ? `AI outbound ${countOrDash(ai.aiOutboundMessages)} • Agent ${countOrDash(ai.agentOutboundMessages)} • Inbound ${countOrDash(ai.inboundMessages)}` : unavailableHint}</div><div className="text-xs text-slate-500">Conversations with AI activity: {hasReport ? countOrDash(ai.conversationsWithAiActivity) : "—"} • In handoff/paused: {hasReport ? countOrDash(ai.conversationsInHandoffOrPaused) : "—"}</div></div>
            <div className="border rounded-xl p-3"><div className="text-xs text-slate-500">Response time (30d, indicative)</div><div className="text-lg font-semibold">{hasReport ? (rt.avgMinutesToFirstReply == null ? "—" : `${rt.avgMinutesToFirstReply} min avg`) : "—"}</div><div className="text-xs text-slate-500 mt-1">{hasReport ? `Median ${rt.medianMinutesToFirstReply == null ? "—" : `${rt.medianMinutesToFirstReply} min`} • Samples ${countOrDash(rt.samples)}` : unavailableHint}</div><div className="text-xs text-slate-500">Approx. first outbound reply within 24h of inbound (tracked messages).</div></div>
          </div>
          <div className="text-sm font-medium mb-2">Attention queue (top items)</div>
          <div className="space-y-2 max-h-72 overflow-auto pr-1">
            {attentionItems.slice(0, 8).map((it) => (
              <div key={it.id} className={`border rounded-lg p-2 text-sm ${it.priority === "high" ? "bg-rose-50/50 border-rose-100" : it.priority === "medium" ? "bg-amber-50/40 border-amber-100" : "bg-white"}`}>
                <div className="flex items-center justify-between gap-2"><span className="font-medium">{it.title}</span><span className={`badge ${it.priority === "high" ? "bg-rose-100 text-rose-700" : it.priority === "medium" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{it.priority}</span></div>
                <div className="text-xs text-slate-600 mt-1">{it.reason}</div>
                <div className="text-xs text-slate-500 mt-1">{it.suggestedAction}{it.sla?.state ? ` • SLA: ${it.sla.state}${it.sla.ageMinutes != null ? ` (${it.sla.ageMinutes}m)` : ""}` : ""}{it.assignedUserName ? ` • ${it.assignedUserName}` : ""}</div>
              </div>
            ))}
            {attentionItems.length === 0 && <div className="text-sm text-slate-500">{loading ? "Loading attention items…" : hasAttention ? "No attention items right now. Handoffs, overdue replies, hot leads, and stale conversations will appear here." : "Attention queue unavailable — that source failed to load."}</div>}
          </div>
        </section>
      </div>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Ad conversions &amp; delivery status</h2><Link href="/ads" className="text-sm text-emerald-700 hover:underline">Manage ads</Link></div>
          <p className="text-sm text-slate-500 mb-3">Ad plans and creatives prepared in NEXUS. Link plans to internal campaigns (metadata) for conversion drilldowns from tracked data. Live delivery, spend, impressions, clicks, and platform-side conversion sync from Meta/Google require provider API &amp; OAuth setup.</p>
          <div className="space-y-2">
            {adPlans.slice(0, 8).map((p) => (
              <div key={p.id} className="border rounded-xl p-3 flex items-center justify-between gap-3">
                <div><div className="font-medium text-sm">{p.name}</div><div className="text-xs text-slate-500">{p.provider} • {p.objective || "objective n/a"} • daily {p.dailyBudgetCents ?? "-"}c • {(Array.isArray(p.creatives) ? p.creatives.length : 0)} creative(s){p.metadata?.campaignId ? " • linked campaign" : ""}{p.externalCampaignId ? ` • ext ${p.externalCampaignId}` : ""}</div></div>
                <span className={`badge ${p.status === "active" ? "bg-emerald-100 text-emerald-700" : p.status === "pending_approval" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{p.status}</span>
              </div>
            ))}
            {adPlans.length === 0 && <div className="text-sm text-slate-500">{loading ? "Loading ad plans…" : loaded.plans ? "No ad plans yet. Create plans in Ads and reuse your own creatives; launch/manage actions are approval-gated." : "Ad plans unavailable — that source failed to load."}</div>}
          </div>
          {adIntegrations?.connectors && (
            <div className="mt-4 grid sm:grid-cols-3 gap-2">
              {adIntegrations.connectors.map((c) => (
                <div key={c.provider} className="border rounded-lg p-2 text-xs"><div className="font-medium">{c.name}</div><div className="text-slate-500">{c.status === "account_linked" ? "Account linked" : "Not connected"} • {c.liveSync ? "Live sync on" : "Live sync needs config"}</div></div>
              ))}
            </div>
          )}
        </section>

        <section className="card p-5">
          <h2 className="font-semibold mb-3">Orders by currency (multi-market)</h2>
          <p className="text-sm text-slate-500 mb-3">International view: revenue is grouped by order currency. Attributed campaign event values are stored as cents; align currency context per market/account when comparing across regions. Rows from the optimization report are full currency groupings; if those are unavailable the fallback below is summed over the loaded orders sample.</p>
          <div className="overflow-auto mb-4">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Currency</th><th>Orders</th><th>Paid revenue</th></tr></thead><tbody>
              {(hasReport && ordersByCurrency.length ? ordersByCurrency : hasOrders ? paidByCurrency.map((p) => ({ currency: p.currency, total: "—" as string | number, paidCents: p.cents })) : []).map((r, i) => (
                <tr key={`${r.currency || "n/a"}-${i}`} className="border-t"><td className="p-2 font-medium">{r.currency || "n/a"}</td><td>{typeof r.total === "number" ? r.total : r.total}</td><td>{moneyKnownCurrency(r.paidCents, r.currency)}</td></tr>
              ))}
              {ordersByCurrency.length === 0 && paidByCurrency.length === 0 && <tr><td colSpan={3} className="p-4 text-slate-500">{loading ? "Loading order currency data…" : hasReport || hasOrders ? "No order currency data yet." : "Order currency data unavailable — the relevant sources failed to load."}</td></tr>}
            </tbody></table>
          </div>
          <div className="flex items-center justify-between mb-2"><h3 className="font-medium">Recent orders</h3><Link href="/orders" className="text-sm text-emerald-700 hover:underline">View orders</Link></div>
          <div className="overflow-auto max-h-56">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Order</th><th>Status</th><th>Total</th><th>Created</th></tr></thead><tbody>
              {hasOrders && (orders.orders || []).slice(0, 8).map((o) => (
                <tr key={o.id} className="border-t"><td className="p-2 font-medium">{String(o.id).slice(0, 8)}{o.externalId ? ` • ${o.externalId}` : ""}</td><td><span className="badge bg-slate-100 text-slate-700">{o.status || "—"}</span></td><td>{moneyKnownCurrency(o.totalCents, o.currency)}</td><td>{formatDate(o.createdAt)}</td></tr>
              ))}
              {(orders.orders || []).length === 0 && <tr><td colSpan={4} className="p-4 text-slate-500">{loading ? "Loading orders…" : hasOrders ? "No orders in the loaded sample. Orders linked to conversations/campaigns help close the loop from ads to revenue." : "Orders unavailable — that source failed to load."}</td></tr>}
            </tbody></table>
          </div>
        </section>
      </div>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <h2 className="font-semibold mb-3">Recommendations &amp; insights</h2>
          <div className="space-y-3">
            {(report?.recommendations || []).slice(0, 10).map((rec, i) => (
              <div key={i} className="rounded-xl border p-3 bg-white">
                <div className="flex items-center justify-between gap-2"><div className="text-xs uppercase tracking-wide text-slate-500">{rec.type || "—"} • {rec.priority || "—"}</div>{rec.entityId && <span className="text-[11px] text-slate-400">campaign {String(rec.entityId).slice(0, 8)}</span>}</div>
                <div className="text-sm mt-1 font-medium">{rec.message || "—"}</div>
                {rec.why && <div className="text-xs text-slate-600 mt-1"><b>Why:</b> {rec.why}</div>}
                {Array.isArray(rec.suggestedActions) && rec.suggestedActions.length > 0 && <div className="text-xs text-slate-600 mt-1"><b>Suggested actions:</b> {rec.suggestedActions.join(" • ")}</div>}
              </div>
            ))}
            {(!report?.recommendations || report.recommendations.length === 0) && <div className="text-sm text-slate-500">{loading ? "Loading recommendations…" : hasReport ? "No recommendations yet. As leads, conversations, conversions, orders, and spend data flow in, NEXUS will surface actionable insights." : "Recommendations unavailable — the optimization report failed to load."}</div>}
          </div>
          {Array.isArray(report?.notes) && <ul className="mt-3 text-xs text-slate-500 list-disc pl-5 space-y-1">{report.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        </section>

        <section className="card p-5">
          <h2 className="font-semibold mb-3">Ad plans detail</h2>
          <p className="text-sm text-slate-500 mb-3">Plans can be linked to internal campaigns via metadata for conversion drilldowns (insights endpoint). External IDs help reconcile with provider campaigns when live sync is configured.</p>
          <div className="space-y-2 max-h-[420px] overflow-auto pr-1">
            {adPlans.map((p) => (
              <div key={p.id} className="border rounded-xl p-3">
                <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm">{p.name}</div><span className={`badge ${p.status === "active" ? "bg-emerald-100 text-emerald-700" : p.status === "pending_approval" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{p.status}</span></div>
                <div className="text-xs text-slate-500 mt-1">{p.provider} • {p.objective || "objective n/a"} • daily {p.dailyBudgetCents ?? "-"}c • lifetime {p.lifetimeBudgetCents ?? "-"}c</div>
                <div className="text-xs text-slate-500 mt-1">Creatives: {(Array.isArray(p.creatives) ? p.creatives.length : 0)} • Linked campaign: {p.metadata?.campaignId ? String(p.metadata.campaignId).slice(0, 8) : "none"} • External campaign: {p.externalCampaignId || "none"}</div>
              </div>
            ))}
            {adPlans.length === 0 && <div className="text-sm text-slate-500">{loading ? "Loading ad plans…" : loaded.plans ? "No ad plans yet." : "Ad plans unavailable — that source failed to load."}</div>}
          </div>
        </section>
      </div>

       {providerErrors.ga4 && <Alert variant="warning" title="GA4 temporarily unavailable">{providerErrors.ga4} <button type="button" className="underline" onClick={()=>setProviderRevision(v=>v+1)}>Retry GA4</button></Alert>}
       {ga4Data ? <Ga4Section ga4={ga4Data} days={days} loadingDetails={ga4DetailLoading} onDetails={()=>setFullGa4Days(days)} /> : !providerErrors.ga4 && <div className="card p-5"><LoadingState label="Loading Google Analytics separately…" /></div>}
       {providerErrors.search ? <Alert variant="warning" title="Search Console unavailable">{providerErrors.search} <button type="button" className="underline" onClick={()=>setProviderRevision(v=>v+1)}>Retry</button></Alert> : searchData ? <SearchConsoleSection sc={searchData} days={days} /> : <div className="card p-5"><LoadingState label="Loading Search Console separately…" /></div>}
       {providerErrors.meta && <Alert variant="warning">Meta Ads read report is temporarily unavailable: {providerErrors.meta}</Alert>}
       <MetaAdsSection meta={metaAds} days={days} />

      <AiSummaryPanel source="workspace" days={days} sourceLabel="Workspace records" shareTitle={`NEXUS workspace summary — last ${days} days, NEXUS-recorded data (not provider verification)`} shareLines={hasReport ? [
         `Campaigns tracked: ${campaigns.length}; recorded leads ${totalLeads}, converted ${totalConverted} (${convRate}% conversion across returned campaigns). Tracked spend ${totalSpend}¢ vs attributed revenue ${totalRevenue}¢ in event cents${roi != null ? ` (ROI ${roi}%)` : " (ROI not computable: no tracked spend)"}.`,
         `Pending approvals: ${report?.summary?.pendingApprovals ?? "—"}. Open conversations: ${report?.summary?.openConversations ?? "—"}. Handoff conversations: ${report?.summary?.handoffConversations ?? "—"}.`,
         ai.totalOutboundMessages != null ? `AI containment (last 30 days): ${ai.aiReplySharePercent ?? "—"}% AI share (${ai.aiOutboundMessages ?? 0} AI / ${ai.agentOutboundMessages ?? 0} agent / ${ai.totalOutboundMessages} total outbound).` : "",
         rt.samples ? `Response time (last 30 days, ${rt.samples} samples): average ${rt.avgMinutesToFirstReply ?? "—"} min, median ${rt.medianMinutesToFirstReply ?? "—"} min to first reply.` : "",
       ].filter(Boolean) : []} />

       <section className="card p-4 text-sm text-slate-600 bg-slate-50/60">
        <b>About this analysis (international):</b> Metrics shown are based on data captured in your NEXUS workspace (campaigns/leads/conversions, tracked events, conversations, and orders) and, when connected with read access, Google Analytics (GA4) report metrics for the connected property. AI containment and response times are indicative metrics derived from tracked messages (last 30 days). Attributed campaign values are event-based cents; order revenue is shown by order currency for multi-market clarity. Live Meta/Google Ads spend, clicks/impressions, and platform-side conversion sync require separate provider integrations. Actions affecting spend or publishing remain approval-gated by policy.
      </section>
    </div>
  );
}


/**
 * Freshness-aware data state for provider sections. Never returns "verified"
 * for missing data or a report with errors; old syncs are "stale".
 */
function freshState(fetchedAt: string | null | undefined, hasErrors = false, staleAfterMs = 30 * 60_000): DataState {
  if (!fetchedAt) return "unavailable";
  if (hasErrors) return "partial";
  const age = Date.now() - Date.parse(fetchedAt);
  return Number.isFinite(age) && age > staleAfterMs ? "stale" : "verified";
}
function ga4Num(v: unknown) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function ga4Fmt(v: unknown, type?: string) {
  return formatAnalyticsMetric(v, type === "percent");
}
function Ga4Table({ report, max = 20 }: { report?: Ga4Report; max?: number }) {
  const [shown, setShown] = useState(max);
  if (!report) return <div className="text-sm text-amber-900">This report could not be loaded. Other reports may still be available.</div>;
  const dims = (report.dimensionHeaders || []).map((h) => h.name);
  const mets = (report.metricHeaders || []).map((h) => h.name);
  const rows = (report.rows || []).slice(0, shown);
  if (rows.length === 0) return <div className="text-sm text-slate-500">No rows for this period.</div>;
  const columns = [...dims, ...mets];
  return (
    <div className="overflow-auto">
      <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-600 text-left"><tr>{columns.map((h) => <th key={h} className="p-2 whitespace-nowrap">{h.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, char => char.toUpperCase())}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t">{columns.map((h) => <td key={h} className="p-2 align-top break-all max-w-[260px]">{dims.includes(h) ? formatAnalyticsDimension(h, r[h]) : ga4Fmt(r[h], h === "engagementRate" ? "percent" : undefined)}</td>)}</tr>)}</tbody></table>
      {(report.rows || []).length > rows.length && <button type="button" className="btn-secondary text-xs mt-2" onClick={() => setShown((n) => n + max)}>Show more rows</button>}
      {(report.rowCount ?? 0) > rows.length && <div className="text-xs text-slate-500 mt-1">Showing {rows.length} of {report.rowCount} rows.</div>}
    </div>
  );
}
const DONUT_PALETTE = ["#059669", "#0d9488", "#7c3aed", "#d97706", "#e11d48", "#0891b2", "#65a30d", "#9333ea", "#64748b"];

/** Interactive donut for configured-resource reports. Shares are computed from the rows passed in; the centre readout and legend stay in sync on hover/focus. */
function DonutChart({ title, subtitle, slices, centerLabel, formatValue }: { title: string; subtitle: string; slices: Array<{ label: string; value: number }>; centerLabel: string; formatValue: (v: number) => string }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const clean = slices.filter((s) => Number.isFinite(s.value) && s.value > 0);
  const total = clean.reduce((sum, s) => sum + s.value, 0);
  if (!clean.length || total <= 0) {
    return <div><h3 className="font-semibold">{title}</h3><p className="mt-1 text-xs text-slate-600">{subtitle}</p><p className="mt-6 text-sm text-slate-600">No data in this report.</p></div>;
  }
  const sorted = [...clean].sort((a, b) => b.value - a.value);
  const shown = sorted.slice(0, 6).map((s, i) => ({ ...s, color: DONUT_PALETTE[i % DONUT_PALETTE.length]! }));
  if (sorted.length > 6) {
    shown.push({ label: `Other (${sorted.length - 6} more)`, value: sorted.slice(6).reduce((sum, s) => sum + s.value, 0), color: DONUT_PALETTE[6]! });
  }
  let cum = 0;
  const active = hoverIdx !== null ? shown[hoverIdx] : undefined;
  return (
    <div onMouseLeave={() => setHoverIdx(null)}>
      <h3 className="font-semibold">{title}</h3><p className="mt-1 text-xs text-slate-600">{subtitle}</p>
      <div className="mt-4 flex flex-col items-center gap-5 sm:flex-row">
        <div className="relative h-44 w-44 shrink-0">
          <svg viewBox="0 0 42 42" className="h-full w-full -rotate-90" role="img" aria-label={`${title}: ${shown.map((s) => `${s.label} ${formatValue(s.value)} (${(s.value / total * 100).toFixed(1)}%)`).join(", ")}`}>
            <circle cx="21" cy="21" r="15.9155" fill="none" stroke="#f1f5f9" strokeWidth="6" />
            {shown.map((s, i) => {
              const pct = s.value / total * 100;
              const dash = Math.max(0.4, pct - (shown.length > 1 ? 0.6 : 0));
              const offset = 25 - cum;
              cum += pct;
              return <circle key={`${s.label}-${i}`} cx="21" cy="21" r="15.9155" fill="none" stroke={s.color} strokeWidth={hoverIdx === i ? 8.5 : 6} strokeDasharray={`${dash} ${100 - dash}`} strokeDashoffset={offset} opacity={hoverIdx === null || hoverIdx === i ? 1 : 0.35} className="transition-all duration-200" onMouseEnter={() => setHoverIdx(i)} />;
            })}
          </svg>
          <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
            <div>
              <div className="max-w-[110px] truncate text-[11px] font-semibold uppercase tracking-wide text-slate-500">{active ? active.label : centerLabel}</div>
              <div className="text-lg font-bold tabular-nums text-slate-900">{formatValue(active ? active.value : total)}</div>
              {active && <div className="text-xs text-slate-500">{(active.value / total * 100).toFixed(1)}% of total</div>}
            </div>
          </div>
        </div>
        <ul className="w-full min-w-0 space-y-1">
          {shown.map((s, i) => (
            <li key={`${s.label}-${i}`}>
              <button type="button" className={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm transition ${hoverIdx === i ? "bg-slate-100" : "hover:bg-slate-50"}`} onMouseEnter={() => setHoverIdx(i)} onFocus={() => setHoverIdx(i)} onBlur={() => setHoverIdx(null)} aria-label={`${s.label}: ${formatValue(s.value)}, ${(s.value / total * 100).toFixed(1)} percent`}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                <strong className="tabular-nums">{formatValue(s.value)}</strong>
                <span className="w-14 text-right text-xs tabular-nums text-slate-500">{(s.value / total * 100).toFixed(1)}%</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Deterministic summary: every point is computed by the caller from returned report rows, with its denominator stated. No estimated or invented metrics. */
function SummaryStrip({ title, points }: { title: string; points: string[] }) {
  const clean = points.filter(Boolean);
  if (!clean.length) return null;
  return (
    <section className="rounded-2xl border border-emerald-200 bg-emerald-50/60 p-5" aria-label={title}>
      <h3 className="font-semibold text-emerald-950">{title}</h3>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-emerald-950/80">
        {clean.map((p, i) => <li key={i}>{p}</li>)}
      </ul>
    </section>
  );
}

interface AiSummaryResult {
  status: "ok" | "unavailable";
  mode: "ai_verified" | "computed" | "unavailable";
  summary: string;
  facts: string[];
  note?: string;
  provider?: string;
  model?: string | null;
  generatedAt: string;
}

function downloadTextFile(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Contextual AI summary + share panel. The server recomputes verified facts
 * from the connected resource; an AI draft is only shown when every number
 * in it matches those facts (otherwise the computed summary is shown and
 * labelled as such). Share copies exactly the computed summary text.
 */
function AiSummaryPanel({ source, days, sourceLabel, shareTitle, shareLines }: { source: "ga4" | "searchConsole" | "metaAds" | "workspace"; days: number; sourceLabel: string; shareTitle: string; shareLines: string[] }) {
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AiSummaryResult | null>(null);
  const [shareState, setShareState] = useState<"idle" | "copied" | "downloaded">("idle");

  const shareText = () => {
    const lines = [shareTitle, ...shareLines].filter(Boolean);
    return lines.length > 1 ? lines.join("\n") : `${shareTitle}\nNo computed summary points were available for this period.`;
  };
  const onShare = async () => {
    const text = shareText();
    try {
      await navigator.clipboard.writeText(text);
      setShareState("copied");
    } catch {
      downloadTextFile(`nexus-${source}-summary.txt`, text);
      setShareState("downloaded");
    }
    setTimeout(() => setShareState("idle"), 4000);
  };
  const onGenerate = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<AiSummaryResult>("/analytics/ai-summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source, days, question: question.trim() || undefined }),
      });
      setResult(res);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The summary request failed. The computed summary above is still accurate.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm" aria-label={`${sourceLabel} AI summary`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="font-semibold">{sourceLabel} summary</h3>
          <p className="mt-1 max-w-xl text-xs text-slate-600">Optionally ask a question about this report. The answer is written only from verified facts computed server‑side from {sourceLabel}; any number not in those facts causes the AI draft to be rejected and the computed summary shown instead.</p>
        </div>
        <button type="button" className="btn-secondary text-sm" onClick={onShare} aria-live="polite">
          {shareState === "copied" ? "Copied exact text ✓" : shareState === "downloaded" ? "Downloaded .txt ✓" : "Share computed summary"}
        </button>
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input className="input flex-1" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500} placeholder={`Ask about ${sourceLabel}… (optional)`} aria-label={`Optional question about ${sourceLabel}`} onKeyDown={(e) => { if (e.key === "Enter" && !loading) void onGenerate(); }} />
        <button type="button" className="btn-primary" disabled={loading} onClick={() => void onGenerate()}>{loading ? "Generating…" : "Generate summary"}</button>
      </div>
      {shareState !== "idle" && <p className="mt-2 text-xs text-emerald-700" role="status">{shareState === "copied" ? "Copied exactly as computed above — numbers and denominators included, nothing added." : "Clipboard was unavailable, so the exact computed text was downloaded as a .txt file instead."}</p>}
      {error && <Alert variant="warning">Summary request failed: {error}</Alert>}
      {result && (
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${result.mode === "ai_verified" ? "bg-emerald-100 text-emerald-800" : result.mode === "computed" ? "bg-slate-200 text-slate-700" : "bg-amber-100 text-amber-800"}`}>
              {result.mode === "ai_verified" ? `AI summary · numbers verified${result.provider ? ` · ${result.provider}${result.model ? ` / ${result.model}` : ""}` : ""}` : result.mode === "computed" ? "Computed summary (no AI text shown)" : "Unavailable"}
            </span>
            <span className="text-xs text-slate-500">Generated {new Date(result.generatedAt).toLocaleString()} · last {days} days</span>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-slate-800">{result.summary}</p>
          {result.note && <p className="mt-2 text-xs text-slate-600">{result.note}</p>}
          {result.facts.length > 0 && <details className="mt-3">
            <summary className="cursor-pointer text-xs font-semibold text-slate-700">Verified facts used ({result.facts.length})</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-slate-600">{result.facts.map((f, i) => <li key={i}>{f}</li>)}</ul>
          </details>}
        </div>
      )}
    </section>
  );
}

function Ga4Section({ ga4, days, loadingDetails, onDetails }: { ga4?: Ga4Data; days: number; loadingDetails: boolean; onDetails: () => void }) {
  const [metric, setMetric] = useState("sessions");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  if (!ga4) return null;
  if (!ga4.connected || !ga4.reportingAvailable || !ga4.reports?.overview) {
    return (
      <section className="card p-5 space-y-3 border-amber-200 bg-amber-50/40">
        <div className="flex items-center justify-between gap-3 flex-wrap"><h2 className="text-lg font-semibold">Google Analytics (GA4)</h2><Link href="/ads/configuration" className="btn-secondary text-sm">{ga4.connected ? "Manage GA4 connection" : "Connect GA4"}</Link></div>
        <p className="text-sm text-slate-700">{ga4.message || "Google Analytics data is not available."}</p>
        <p className="text-sm font-medium text-amber-900">{ga4.connected
           ? "GA4 is configured, but reports could not be retrieved. Retry first; reconnect only if Google confirms access has expired. No metrics are shown as live data."
          : "Connect GA4 with read access to display real reports. No GA4 metrics are shown as live data."}</p>
        {Array.isArray(ga4.errors) && ga4.errors.length > 0 && <details className="rounded-lg border border-rose-200 bg-white p-3 text-sm text-rose-800">
          <summary className="cursor-pointer font-medium">View {ga4.errors.length} report {ga4.errors.length === 1 ? "error" : "errors"}</summary>
          <ul className="mt-2 max-h-44 list-disc space-y-1 overflow-y-auto pl-5 text-xs">{ga4.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>
        </details>}
      </section>
    );
  }
  if (!ga4.reports.overview.rows?.length) return <section className="card p-5"><h2 className="text-lg font-semibold">Google Analytics (GA4)</h2><p className="mt-2 text-sm text-slate-600">Google returned no overview rows for this period. No totals are available to display.</p></section>;
  const ov = ga4.reports?.overview?.rows?.[0] || {};
  const prev = ga4.reports?.overviewPrevious?.rows?.[0] || {};
  const cards: Array<[string, unknown, unknown, string?]> = [
    ["Sessions", ov.sessions, prev.sessions], ["Active users", ov.activeUsers, prev.activeUsers], ["Engagement rate", ov.engagementRate, prev.engagementRate, "percent"], ["Conversions (GA4 events)", ov.conversions, prev.conversions],
    ["Total users", ov.totalUsers, prev.totalUsers], ["New users", ov.newUsers, prev.newUsers], ["Engaged sessions", ov.engagedSessions, prev.engagedSessions], ["Avg session duration (s)", ov.averageSessionDuration, prev.averageSessionDuration],
    ["Page/screen views", ov.screenPageViews, prev.screenPageViews], ["Views per session", ov.screenPageViewsPerSession, prev.screenPageViewsPerSession], ["Event count", ov.eventCount, prev.eventCount],
    ["Total revenue", ov.totalRevenue, prev.totalRevenue],
  ];
  const tables: Array<[string, string]> = [
    ["Daily trend", "daily"], ["Traffic channels", "channels"], ["Traffic sources / medium", "sources"],
    ["Google traffic summary (from GA4 sources)", "googleTrafficSummaryReport"],
    ["First-user acquisition", "firstUserAcquisition"], ["Campaigns", "campaigns"], ["Google Ads campaigns (linked GA4)", "googleAdsCampaigns"],
    ["Landing pages", "landingPages"], ["Landing page + source/medium", "landingPageSourceMedium"],
    ["Events", "events"], ["Pages", "pages"], ["Countries", "countries"], ["Devices", "devices"],
  ];
  const googleTrafficRows = Array.isArray(ga4.reports?.googleTrafficSummary?.rows) ? ga4.reports.googleTrafficSummary.rows : [];
  const googleTrafficReport: Ga4Report | undefined = googleTrafficRows.length ? { dimensionHeaders: [{ name: "sessionSource" }, { name: "sessionMedium" }], metricHeaders: [{ name: "totalUsers" }, { name: "sessions" }, { name: "conversions" }, { name: "totalRevenue" }], rows: googleTrafficRows, rowCount: googleTrafficRows.length } : undefined;
  const reportsForRender: Record<string, Ga4Report | undefined> = { ...(ga4.reports || {}), googleTrafficSummaryReport: googleTrafficReport };
  const daily = ga4.reports?.daily?.rows ?? [];
  const channelRows = ga4.reports?.channels?.rows ?? [];
  const channelSlices = channelRows.map((row) => ({ label: String(row.sessionDefaultChannelGroup ?? "Unassigned"), value: ga4Num(row.sessions) }));
  const channelTotal = channelSlices.reduce((sum, s) => sum + s.value, 0);
  const topChannel = [...channelSlices].sort((a, b) => b.value - a.value)[0];
  const deviceRows = ga4.reports?.devices?.rows ?? [];
  const deviceHasField = deviceRows.some((row) => row.deviceCategory !== undefined);
  const deviceSlices = deviceRows.map((row) => ({ label: String(row.deviceCategory ?? "Unassigned"), value: ga4Num(row.sessions) }));
  const deviceTotal = deviceSlices.reduce((sum, s) => sum + s.value, 0);
  const topDevice = [...deviceSlices].sort((a, b) => b.value - a.value)[0];
  const dailySessions = daily.map((row) => ga4Num(row.sessions));
  const dailyTotal = dailySessions.reduce((sum, n) => sum + n, 0);
  const dailyPeakIdx = dailySessions.length ? dailySessions.indexOf(Math.max(...dailySessions)) : -1;
  const ga4Summary: string[] = [
    channelTotal > 0 && topChannel ? `Top channel: ${topChannel.label} — ${ga4Fmt(topChannel.value)} sessions (${(topChannel.value / channelTotal * 100).toFixed(1)}% of ${ga4Fmt(channelTotal)} sessions across ${channelSlices.length} channel${channelSlices.length === 1 ? "" : "s"} in the channels report).` : "",
    deviceTotal > 0 && topDevice ? `Top device: ${topDevice.label} — ${ga4Fmt(topDevice.value)} sessions (${(topDevice.value / deviceTotal * 100).toFixed(1)}% of ${ga4Fmt(deviceTotal)} sessions across ${deviceSlices.length} device categor${deviceSlices.length === 1 ? "y" : "ies"} in the devices report).` : "",
    daily.length && dailyPeakIdx >= 0 ? `Daily rows sum to ${ga4Fmt(dailyTotal)} sessions over ${daily.length} day${daily.length === 1 ? "" : "s"} (avg ${ga4Fmt(Math.round(dailyTotal / daily.length * 10) / 10)}/day); peak ${ga4Fmt(dailySessions[dailyPeakIdx])} sessions on ${formatAnalyticsDimension("date", daily[dailyPeakIdx]?.date)}.` : "",
    channelRows.some((row) => row.conversions !== undefined) && channelTotal > 0 ? `Channel conversions in report: ${ga4Fmt(channelRows.reduce((sum, row) => sum + ga4Num(row.conversions), 0))} across the ${channelSlices.length} returned channel row${channelSlices.length === 1 ? "" : "s"}.` : "",
  ].filter((s): s is string => Boolean(s));
  const dailyMetrics = [
    { key: "sessions", label: "Sessions" },
    { key: "activeUsers", label: "Active users" },
    { key: "conversions", label: "Conversions" },
  ].filter((m) => daily.some((row) => (row as Record<string, unknown>)[m.key] !== undefined));
  const activeMetric = dailyMetrics.some((m) => m.key === metric) ? metric : (dailyMetrics[0]?.key ?? "sessions");
  const activeMetricLabel = dailyMetrics.find((m) => m.key === activeMetric)?.label ?? "Sessions";
  const metricPeak = Math.max(1, ...daily.map((row) => ga4Num((row as Record<string, unknown>)[activeMetric])));
  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Google Analytics (GA4) metrics</h2>
          <p className="text-sm text-slate-500 mt-1">Processed GA4 reports (read-only). Property {ga4.propertyId} • {ga4.measurementId} • {ga4.periodDays === 1 ? "Today" : `last ${ga4.periodDays || days} days, including today`}{ga4.fetchedAt ? ` • fetched ${new Date(ga4.fetchedAt).toLocaleString()}` : ""}{ga4.cached ? " • cached up to 5 minutes" : ""}</p>
          <p className="text-xs text-slate-500 mt-2">Refresh fetches the latest reports available from Google, not unprocessed visits. GA4 standard reports can take 24–48 hours to settle. Dates use the GA4 property’s timezone. NEXUS reads your tracking data; it does not install or repair your website tag.</p>
          {ga4.latestReportedDate && <p className="text-xs text-slate-500 mt-1">Newest day returned by Google: {formatAnalyticsDimension("date", ga4.latestReportedDate)}. Breakdown tables show top rows, not a complete raw-event export.</p>}
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <DataStateBadge state={freshState(ga4.fetchedAt, Boolean(ga4.errors?.length))} detail={ga4.fetchedAt ? `fetched ${new Date(ga4.fetchedAt).toLocaleTimeString()}` : "not fetched"} />
          <Link href="/ads/configuration" className="btn-secondary text-sm">Manage GA4 connection</Link>
        </div>
      </div>
      <MetricProvenance provenance={{
        metric: "GA4 sessions, users, conversions, engagement",
        definition: "Sessions = visits as counted by GA4; active users = distinct users with activity; conversions = GA4 conversion events (not NEXUS orders).",
        source: `Google Analytics 4 Data API · property ${ga4.propertyId ?? "unknown"}`,
        period: ga4.periodDays === 1 ? "Today (property time zone)" : `Last ${ga4.periodDays || days} days including today (property time zone)`,
        method: "Direct report rows from Google (no estimation by NEXUS); deltas compare the previous equal period.",
        lastSync: ga4.fetchedAt ?? null,
        completeness: "Top-N report rows as returned by the API; GA4 may sample or threshold data.",
      }} />
      {Array.isArray(ga4.errors) && ga4.errors.length > 0 && <Alert variant="warning">Some GA4 reports could not load: {ga4.errors.join(" | ")}</Alert>}
      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {cards.slice(0, 4).map(([label, val, prevVal, type]) => {
           const cur = ga4Num(val), p = ga4Num(prevVal);
           const delta = p ? Math.round(((cur - p) / p) * 1000) / 10 : null;
           return <div key={label} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="text-xs font-semibold uppercase tracking-wide text-slate-600">{label}</div><div className="mt-3 text-3xl font-semibold tracking-tight text-slate-950">{ga4Fmt(val, type)}</div>{delta != null && <div className={`mt-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${delta > 0 ? "bg-emerald-50 text-emerald-700" : delta < 0 ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"}`}>{delta > 0 ? "▲" : delta < 0 ? "▼" : "•"} {delta > 0 ? "+" : ""}{delta}% <span className="font-normal text-slate-500">vs previous period</span></div>}</div>;
         })}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Daily trend"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-semibold">{activeMetricLabel} over time</h3><p className="mt-1 text-xs text-slate-600">Daily processed GA4 {activeMetricLabel.toLowerCase()} · property time zone · hover a bar for its value</p></div>
          <div className="flex rounded-full bg-slate-100 p-1" role="tablist" aria-label="Daily metric">{dailyMetrics.map((m) => <button key={m.key} type="button" role="tab" aria-selected={activeMetric === m.key} onClick={() => { setMetric(m.key); setHoverIdx(null); }} className={`rounded-full px-3 py-1 text-xs font-semibold transition ${activeMetric === m.key ? "bg-emerald-600 text-white shadow" : "text-slate-600 hover:text-slate-900"}`}>{m.label}</button>)}</div></div>
          {ga4.reports?.daily ? daily.length ? <div className="mt-5" onMouseLeave={() => setHoverIdx(null)}>
            <div className="flex h-36 items-end gap-1 border-b border-slate-200 [background:repeating-linear-gradient(to_top,transparent_0,transparent_35px,#e2e8f0_36px,transparent_37px)]">
              {daily.map((row, i) => { const v = ga4Num((row as Record<string, unknown>)[activeMetric]); const isPeak = v === metricPeak && v > 0; const isHover = hoverIdx === i; return (
                <div key={String(row.date ?? i)} tabIndex={0} role="img" aria-label={`${formatAnalyticsDimension("date", row.date)}: ${ga4Fmt(v)} ${activeMetricLabel.toLowerCase()}`} className="group relative flex h-full min-w-0 flex-1 items-end justify-center outline-none" onMouseEnter={() => setHoverIdx(i)} onFocus={() => setHoverIdx(i)} onBlur={() => setHoverIdx(null)}>
                  <span className={`pointer-events-none absolute -top-9 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white shadow-lg transition-opacity duration-150 ${isHover ? "opacity-100" : "opacity-0"}`}>{formatAnalyticsDimension("date", row.date)} · {ga4Fmt(v)}</span>
                  <div className={`ga4-bar w-full max-w-[22px] rounded-t-md transition duration-200 ${isHover ? "brightness-110" : hoverIdx !== null && hoverIdx !== i ? "opacity-35" : ""} ${isPeak && hoverIdx === null ? "ring-1 ring-emerald-700/50" : ""}`} style={{ height: `${Math.max(3, v / metricPeak * 100)}%`, animationDelay: `${i * 24}ms`, background: isPeak ? "linear-gradient(180deg,#047857,#065f46)" : "linear-gradient(180deg,#10b981,#047857)" }} />
                </div>); })}
            </div>
            <div className="mt-2 flex justify-between text-[11px] text-slate-500"><span>{formatAnalyticsDimension("date", daily[0]?.date)}</span><span>{formatAnalyticsDimension("date", daily[daily.length - 1]?.date)}</span></div>
          </div> : <p className="mt-6 text-sm text-slate-600">No daily rows in this period.</p> : <p className="mt-6 text-sm text-amber-900">Daily report unavailable; totals above may still be valid.</p>}
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Traffic channels donut">
          {ga4.reports?.channels ? channelRows.length ? <DonutChart title="Traffic channels" subtitle={`Sessions by channel · ${channelSlices.length} channels returned · hover a slice or legend row`} slices={channelSlices} centerLabel="Total sessions" formatValue={(v) => ga4Fmt(v)} /> : <DonutChart title="Traffic channels" subtitle="Sessions by channel" slices={[]} centerLabel="Total sessions" formatValue={(v) => ga4Fmt(v)} /> : <><h3 className="font-semibold">Traffic channels</h3><p className="mt-6 text-sm text-amber-900">Channel report unavailable.</p></>}
        </section>
      </div>
      <SummaryStrip title="GA4 summary (computed from the reports above)" points={ga4Summary} />
      <AiSummaryPanel source="ga4" days={days} sourceLabel="GA4" shareTitle={`NEXUS GA4 summary — property ${ga4.propertyId ?? "unknown"}, last ${ga4.periodDays || days} days${ga4.fetchedAt ? `, fetched ${ga4.fetchedAt}` : ""} (computed from GA4 reports; denominators as stated)`} shareLines={ga4Summary} />
      {deviceHasField && deviceRows.length ? (
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Sessions by device donut">
          <DonutChart title="Sessions by device" subtitle={`Sessions by deviceCategory · ${deviceSlices.length} categor${deviceSlices.length === 1 ? "y" : "ies"} returned · hover a slice or legend row`} slices={deviceSlices} centerLabel="Total sessions" formatValue={(v) => ga4Fmt(v)} />
        </section>
      ) : null}
      <details className="rounded-2xl border border-slate-200 bg-white p-5"><summary className="cursor-pointer font-semibold">More GA4 metrics</summary><div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{cards.slice(4).map(([label,val])=><div key={label} className="rounded-xl bg-slate-50 p-3"><div className="text-xs text-slate-600">{label}</div><strong className="mt-1 block text-xl">{ga4Fmt(val,label === "Engagement rate" ? "percent" : undefined)}</strong></div>)}</div></details>
      {ga4.reports?.googleTrafficSummary?.note && <div className="text-xs text-slate-500">{ga4.reports.googleTrafficSummary.note}</div>}
      <div className="flex flex-wrap items-center justify-between gap-3"><h3 className="text-lg font-semibold">Explore report details</h3>{ga4.detailLevel !== "full" && <button type="button" className="btn-secondary" disabled={loadingDetails} onClick={onDetails}>{loadingDetails ? "Loading detailed reports…" : "Load detailed reports"}</button>}</div>
      {(ga4.detailLevel === "full" ? tables : tables.filter(([,key])=>key === "daily" || key === "channels")).map(([title, key]) => (
        <details key={key} className="rounded-2xl border border-slate-200 bg-white p-5">
          <summary className="cursor-pointer font-semibold">{title}{!reportsForRender?.[key] ? " · unavailable" : ""}</summary><div className="mt-4">
          <Ga4Table report={reportsForRender?.[key]} max={key === "daily" ? 31 : 25} />
          </div></details>
      ))}
      {ga4.available && (
        <section className="card p-5 space-y-3">
          <h3 className="font-semibold">Available GA4 metrics &amp; dimensions (property catalog)</h3>
          <p className="text-sm text-slate-600">{ga4.available.metricCount} metrics and {ga4.available.dimensionCount} dimensions are available for this property via the GA4 API. Standard report views are shown above. {ga4.note || ""}</p>
          <details className="rounded-xl border bg-slate-50 p-3">
            <summary className="cursor-pointer font-medium text-sm">Metrics ({ga4.available.metricCount})</summary>
            <div className="overflow-auto mt-2 max-h-80"><table className="w-full text-xs"><thead className="text-left text-slate-500"><tr><th className="p-2">API name</th><th>UI name</th><th>Category</th><th>Type</th><th>Description</th></tr></thead><tbody>{(ga4.available.metrics || []).map((m) => <tr key={m.apiName} className="border-t"><td className="p-2 font-mono">{m.apiName}</td><td>{m.uiName}</td><td>{m.category}</td><td>{m.type}</td><td className="max-w-md">{m.description}</td></tr>)}</tbody></table></div>
          </details>
          <details className="rounded-xl border bg-slate-50 p-3">
            <summary className="cursor-pointer font-medium text-sm">Dimensions ({ga4.available.dimensionCount})</summary>
            <div className="overflow-auto mt-2 max-h-80"><table className="w-full text-xs"><thead className="text-left text-slate-500"><tr><th className="p-2">API name</th><th>UI name</th><th>Category</th><th>Description</th></tr></thead><tbody>{(ga4.available.dimensions || []).map((d) => <tr key={d.apiName} className="border-t"><td className="p-2 font-mono">{d.apiName}</td><td>{d.uiName}</td><td>{d.category}</td><td className="max-w-md">{d.description}</td></tr>)}</tbody></table></div>
          </details>
        </section>
      )}
    </section>
  );
}

function SearchConsoleSection({ sc, days }: { sc?: SearchConsoleData; days: number }) {
  if (!sc) return null;
  if (!sc.connected || !sc.reportingAvailable) {
    return (
      <section className="card p-5 space-y-3 border-slate-200 bg-slate-50/40">
        <div className="flex items-center justify-between gap-3 flex-wrap"><h2 className="text-lg font-semibold">Google Search Console (optional)</h2><Link href="/ads/configuration" className="btn-secondary text-sm">Connect Search Console</Link></div>
        <p className="text-sm text-slate-700">{sc.message || "Search Console is not connected."}</p>
        <p className="text-xs text-slate-500">Read-only. Shows Google Search queries, clicks, impressions, CTR, and position. Data may be delayed and is different from GA4 sessions.</p>
        {Array.isArray(sc.errors) && sc.errors.length > 0 && <ul className="text-xs text-rose-700 list-disc pl-5 space-y-1">{sc.errors.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      </section>
    );
  }
  const ov = sc.overview || {};
  const fmtNum = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? "—" : Math.round(n).toLocaleString(); };
  const fmtPct = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? "—" : `${Math.round(n * 1000) / 10}%`; };
  const fmtPos = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? "—" : (Math.round(n * 10) / 10).toLocaleString(); };
  const cards: Array<[string, string]> = [["Clicks", fmtNum(ov.clicks)], ["Impressions", fmtNum(ov.impressions)], ["CTR", fmtPct(ov.ctr)], ["Avg position", fmtPos(ov.position)]];
  const tables: Array<[string, string]> = [["Top queries", "queries"], ["Top pages", "pages"], ["Countries", "countries"], ["Devices", "devices"], ["Daily", "daily"]];
  const numOf = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const slicesFor = (key: string, labelField: string, valueField: string) =>
    (sc.reports?.[key]?.rows || []).filter((r) => r[labelField] !== undefined && r[valueField] !== undefined).map((r) => ({ label: String(r[labelField]), value: numOf(r[valueField]) }));
  const topOf = (slices: Array<{ label: string; value: number }>) => [...slices].sort((a, b) => b.value - a.value)[0];
  const deviceSlices = slicesFor("devices", "device", "clicks");
  const useImpressions = !deviceSlices.some((s) => s.value > 0) && slicesFor("devices", "device", "impressions").some((s) => s.value > 0);
  const deviceClickSlices = useImpressions ? slicesFor("devices", "device", "impressions") : deviceSlices;
  const deviceMetricLabel = useImpressions ? "impressions" : "clicks";
  const deviceTotal = deviceClickSlices.reduce((sum, s) => sum + s.value, 0);
  const topDevice = topOf(deviceClickSlices);
  const querySlices = slicesFor("queries", "query", "clicks");
  const queryTotal = querySlices.reduce((sum, s) => sum + s.value, 0);
  const topQuery = topOf(querySlices);
  const pageSlices = slicesFor("pages", "page", "clicks");
  const pageTotal = pageSlices.reduce((sum, s) => sum + s.value, 0);
  const topPage = topOf(pageSlices);
  const scSummary: string[] = [
    topDevice && deviceTotal > 0 ? `Top device by ${deviceMetricLabel}: ${topDevice.label} — ${deviceMetricLabel === "clicks" ? fmtNum(topDevice.value) : fmtNum(topDevice.value)} (${(topDevice.value / deviceTotal * 100).toFixed(1)}% of ${fmtNum(deviceTotal)} ${deviceMetricLabel} across ${deviceClickSlices.length} returned device rows).` : "",
    topQuery && queryTotal > 0 ? `Top query by clicks: “${topQuery.label}” — ${fmtNum(topQuery.value)} clicks (${(topQuery.value / queryTotal * 100).toFixed(1)}% of ${fmtNum(queryTotal)} clicks across the ${querySlices.length} returned query rows; overview total may include rows beyond this list).` : "",
    topPage && pageTotal > 0 ? `Top page by clicks: ${topPage.label} — ${fmtNum(topPage.value)} clicks (${(topPage.value / pageTotal * 100).toFixed(1)}% of ${fmtNum(pageTotal)} clicks across the ${pageSlices.length} returned page rows).` : "",
  ].filter((s): s is string => Boolean(s));
  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Google Search Console (optional)</h2>
          <p className="text-sm text-slate-500 mt-1">Read-only Google Search performance for {sc.siteUrl}. Last {sc.periodDays || days} days{sc.startDate ? ` (${sc.startDate} to ${sc.endDate})` : ""}{sc.fetchedAt ? ` • fetched ${new Date(sc.fetchedAt).toLocaleString()}` : ""}{sc.cached ? " • cached" : ""}</p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <DataStateBadge state={freshState(sc.fetchedAt, Boolean(sc.errors?.length))} detail={sc.fetchedAt ? `fetched ${new Date(sc.fetchedAt).toLocaleTimeString()}` : "not fetched"} />
          <Link href="/ads/configuration" className="btn-secondary text-sm">Manage connection</Link>
        </div>
      </div>
      <MetricProvenance provenance={{
        metric: "Search clicks, impressions, CTR, position",
        definition: "Clicks = Google Search result clicks; impressions = times the site appeared in results (NOT GA4 page views); position = average rank.",
        source: `Google Search Console Search Analytics API · ${sc.siteUrl ?? "site"}`,
        period: sc.startDate ? `${sc.startDate} to ${sc.endDate}` : `Last ${sc.periodDays || days} days`,
        method: "Direct rows from Google; top-N tables are bounded lists, overview totals come from a separate sum query.",
        lastSync: sc.fetchedAt ?? null,
        completeness: "Search Console data may be delayed; rows beyond the table limit are not shown.",
      }} />
      {Array.isArray(sc.errors) && sc.errors.length > 0 && <Alert variant="warning">Some Search Console reports could not load: {sc.errors.join(" | ")}</Alert>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">{cards.map(([label, val]) => <div key={label} className="card p-4"><div className="text-sm text-slate-600">{label}</div><div className="text-xl font-semibold mt-1">{val}</div></div>)}</div>
      <SummaryStrip title="Search Console summary (computed from the reports below)" points={scSummary} />
      <AiSummaryPanel source="searchConsole" days={days} sourceLabel="Search Console" shareTitle={`NEXUS Search Console summary — ${sc.siteUrl ?? "site"}, last ${sc.periodDays || days} days${sc.fetchedAt ? `, fetched ${sc.fetchedAt}` : ""} (computed from Search Console reports; denominators as stated)`} shareLines={scSummary} />
      {deviceClickSlices.length ? (
        <section className="card p-5" aria-label="Search clicks by device donut">
          <DonutChart title={`Search ${deviceMetricLabel} by device`} subtitle={`${deviceMetricLabel === "clicks" ? "Clicks" : "Impressions"} by device · ${deviceClickSlices.length} device rows returned · hover a slice or legend row`} slices={deviceClickSlices} centerLabel={`Total ${deviceMetricLabel}`} formatValue={(v) => fmtNum(v)} />
        </section>
      ) : null}
      {tables.map(([title, key]) => {
        const reportRows = sc.reports?.[key]?.rows || [];
        const firstRow = reportRows[0] || {};
        const headers = Object.keys(firstRow);
        return (
          <section key={key} className="card p-5 space-y-3">
            <h3 className="font-semibold">{title}</h3>
            <div className="overflow-auto">
              {reportRows.length ? (
                <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr>{headers.map((h) => <th key={h} className="p-2 whitespace-nowrap">{h}</th>)}</tr></thead>
                  <tbody>{reportRows.slice(0, 25).map((r, i) => <tr key={i} className="border-t">{headers.map((h) => { const value = r[h]; return <td key={h} className="p-2 align-top break-all max-w-[280px]">{h === "ctr" ? fmtPct(value) : h === "position" ? fmtPos(value) : typeof value === "number" ? fmtNum(value) : String(value ?? "")}</td>; })}</tr>)}</tbody></table>
              ) : <div className="text-sm text-slate-500">No data available for this period.</div>}
            </div>
          </section>
        );
      })}
      {Array.isArray(sc.notes) && sc.notes.length > 0 && <div className="text-xs text-slate-500">{sc.notes.join(" ")}</div>}
    </section>
  );
}
function MetaAdsSection({ meta, days }: { meta?: MetaAdsData | null; days: number }) {
  const [compareA, setCompareA] = useState(0);
  const [compareB, setCompareB] = useState(1);
  if (!meta) return null;
  if (!meta.connected || !meta.reportingAvailable) {
    return (
      <section className="card p-5 space-y-3 border-emerald-100 bg-emerald-50/40">
        <div className="flex items-center justify-between gap-3 flex-wrap"><h2 className="text-lg font-semibold">Meta Ads (read-only)</h2><Link href="/ads/configuration" className="btn-secondary text-sm">Connect Meta Ads</Link></div>
        <p className="text-sm text-slate-700">{meta.message || "Meta Ads is not connected."}</p>
        <p className="text-xs text-slate-500">Read-only performance reporting. NEXUS does not publish ads, change budgets, or upload conversions.</p>
        {Array.isArray(meta.warnings) && meta.warnings.length > 0 && <ul className="text-xs text-rose-700 list-disc pl-5 space-y-1">{meta.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      </section>
    );
  }
  const ov = meta.reports?.overview || {};
  const fmtNum = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? "—" : Math.round(n).toLocaleString(); };
  const fmtMoney = (v: unknown) => { const n = Number(v); return v == null || v === "" || !Number.isFinite(n) ? "—" : n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  const cur = meta.account?.currency || "";
  const money = (v: unknown) => { const f = fmtMoney(v); return f !== "—" && cur ? `${cur} ${f}` : f; };
  const cards: Array<[string, string]> = [["Spend", money(ov.spend)], ["Impressions", fmtNum(ov.impressions)], ["Reach", fmtNum(ov.reach)], ["Clicks", fmtNum(ov.clicks)], ["CTR", ov.ctr == null ? "—" : `${fmtMoney(ov.ctr)}%`], ["CPC", money(ov.cpc)], ["Leads", fmtNum(ov.leads)], ["Purchases", fmtNum(ov.purchases)]];
  const campaigns = Array.isArray(meta.reports?.campaigns) ? meta.reports.campaigns : [];
  const spendSlices = campaigns.map((c) => ({ label: String(c.campaignName || c.campaignId || "Unnamed campaign"), value: Number(c.spend) || 0 }));
  const spendTotal = spendSlices.reduce((sum, s) => sum + s.value, 0);
  const topSpend = [...spendSlices].sort((a, b) => b.value - a.value)[0];
  const leadsTotal = campaigns.reduce((sum, c) => sum + (Number(c.leads) || 0), 0);
  const purchasesTotal = campaigns.reduce((sum, c) => sum + (Number(c.purchases) || 0), 0);
  const metaSummary: string[] = [
    topSpend && spendTotal > 0 ? `Top spender: ${topSpend.label} — ${money(topSpend.value)} (${(topSpend.value / spendTotal * 100).toFixed(1)}% of ${money(spendTotal)} total campaign-row spend across ${campaigns.length} campaign${campaigns.length === 1 ? "" : "s"}).` : "",
    campaigns.length ? `Campaign rows sum to ${fmtNum(leadsTotal)} leads and ${fmtNum(purchasesTotal)} purchases (${campaigns.length} campaigns returned; account overview above may differ if Meta paginates).` : "",
    Number(ov.spend) > 0 && spendTotal > 0 && Math.abs(Number(ov.spend) - spendTotal) > 0.005 ? `Note: overview spend (${money(ov.spend)}) differs from the sum of returned campaign rows (${money(spendTotal)}) — donut shares use the campaign-row total as their denominator.` : "",
  ].filter((s): s is string => Boolean(s));
  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Meta Ads (read-only)</h2>
          <p className="text-sm text-slate-500 mt-1">Read-only ad performance for {meta.account?.name || meta.account?.accountId || "your ad account"}. Last {meta.window?.days || days} days{meta.window?.since ? ` (${meta.window.since} to ${meta.window.until})` : ""}{meta.checkedAt ? ` • fetched ${new Date(meta.checkedAt).toLocaleString()}` : ""}</p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <DataStateBadge state={freshState(meta.checkedAt, Boolean(meta.warnings?.length))} detail={meta.checkedAt ? `fetched ${new Date(meta.checkedAt).toLocaleTimeString()}` : "not fetched"} />
          <Link href="/ads/configuration" className="btn-secondary text-sm">Manage connection</Link>
        </div>
      </div>
      <MetricProvenance provenance={{
        metric: "Meta Ads spend, impressions, reach, clicks, CTR, CPC, leads, purchases",
        definition: "Provider-reported ad metrics; leads/purchases count only Meta 'lead'/'purchase' actions (attribution may differ from NEXUS orders).",
        source: `Meta Marketing API · ${meta.account?.name || meta.account?.accountId || "ad account"} (${meta.account?.currency || "currency unknown"})`,
        period: meta.window?.since ? `${meta.window.since} to ${meta.window.until} (${meta.window.days} days, inclusive)` : `Last ${meta.window?.days || days} days`,
        method: "Direct insights rows from Meta; campaign shares use the returned campaign-row total and say so when it differs from the account overview.",
        lastSync: meta.checkedAt ?? null,
        completeness: "Campaign breakdown is limited to the first 25 returned campaigns.",
      }} />
      {Array.isArray(meta.warnings) && meta.warnings.length > 0 && <Alert variant="warning">Some Meta Ads reports could not load: {meta.warnings.join(" | ")}</Alert>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">{cards.map(([label, val]) => <div key={label} className="card p-4"><div className="text-sm text-slate-600">{label}</div><div className="text-xl font-semibold mt-1">{val}</div></div>)}</div>
      <SummaryStrip title="Meta Ads summary (computed from the campaign rows below)" points={metaSummary} />
      <AiSummaryPanel source="metaAds" days={days} sourceLabel="Meta Ads" shareTitle={`NEXUS Meta Ads summary — ${meta.account?.name || meta.account?.accountId || "ad account"}, last ${meta.window?.days || days} days${meta.checkedAt ? `, fetched ${meta.checkedAt}` : ""} (computed from returned campaign rows; denominators as stated)`} shareLines={metaSummary} />
      <div className="grid gap-4 xl:grid-cols-[1fr_1.35fr]">
        <section className="card p-5" aria-label="Spend by campaign donut">
          <DonutChart title="Spend by campaign" subtitle={`Campaign spend · ${campaigns.length} campaigns returned · hover a slice or legend row`} slices={spendSlices} centerLabel="Total spend" formatValue={(v) => money(v)} />
        </section>
        <section className="card p-5 space-y-3">
        <h3 className="font-semibold">Campaign performance</h3>
        <div className="overflow-auto">
          {campaigns.length ? (
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Campaign</th><th>Spend</th><th>Impr.</th><th>Clicks</th><th>CTR</th><th>CPC</th><th>Leads</th><th>Purchases</th></tr></thead>
              <tbody>{campaigns.slice(0, 25).map((c, i) => <tr key={c.campaignId || i} className="border-t"><td className="p-2">{c.campaignName || c.campaignId}</td><td>{fmtMoney(c.spend)}</td><td>{fmtNum(c.impressions)}</td><td>{fmtNum(c.clicks)}</td><td>{c.ctr == null ? "—" : `${fmtMoney(c.ctr)}%`}</td><td>{fmtMoney(c.cpc)}</td><td>{fmtNum(c.leads)}</td><td>{fmtNum(c.purchases)}</td></tr>)}</tbody></table>
          ) : <div className="text-sm text-slate-500">No campaign data available for this period.</div>}
        </div>
        <p className="text-xs text-slate-500">Read-only data from Meta Marketing API. NEXUS does not change ads, budgets, or targeting.</p>
        </section>
      </div>
      {campaigns.length >= 2 && (() => {
        const a = campaigns[Math.min(compareA, campaigns.length - 1)]!;
        const b = campaigns[Math.min(compareB, campaigns.length - 1)]!;
        const same = compareA === compareB;
        const metricRows: Array<[string, unknown, unknown, (v: unknown) => string]> = [
          ["Spend", a.spend, b.spend, (v) => money(v)], ["Impressions", a.impressions, b.impressions, fmtNum],
          ["Clicks", a.clicks, b.clicks, fmtNum], ["CTR", a.ctr, b.ctr, (v) => v == null ? "—" : `${fmtMoney(v)}%`],
          ["CPC", a.cpc, b.cpc, (v) => money(v)], ["Leads", a.leads, b.leads, fmtNum], ["Purchases", a.purchases, b.purchases, fmtNum],
        ];
        const nameOf = (c: MetaAdsCampaign) => String(c.campaignName || c.campaignId || "Unnamed campaign");
        return <section className="card p-5 space-y-3" aria-label="Compare two Meta campaigns">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><h3 className="font-semibold">Compare campaigns</h3><p className="mt-1 text-xs text-slate-600">Difference is A − B; % difference is vs B (shown as — when B is 0, never as infinity). Uses the returned campaign rows for this period only.</p></div>
            <div className="flex flex-wrap gap-2">
              <label className="text-xs font-semibold text-slate-600">Campaign A<select className="input ml-2 w-auto" value={compareA} onChange={(e) => setCompareA(Number(e.target.value))} aria-label="Comparison campaign A">{campaigns.map((c, i) => <option key={c.campaignId || i} value={i}>{nameOf(c)}</option>)}</select></label>
              <label className="text-xs font-semibold text-slate-600">Campaign B<select className="input ml-2 w-auto" value={compareB} onChange={(e) => setCompareB(Number(e.target.value))} aria-label="Comparison campaign B">{campaigns.map((c, i) => <option key={c.campaignId || i} value={i}>{nameOf(c)}</option>)}</select></label>
            </div>
          </div>
          {same ? <p className="text-sm text-amber-900">Choose two different campaigns to compare.</p> : <div className="overflow-auto"><table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Metric</th><th>A · {nameOf(a)}</th><th>B · {nameOf(b)}</th><th>Difference (A − B)</th><th>% vs B</th></tr></thead>
            <tbody>{metricRows.map(([label, va, vb, format]) => { const na = Number(va) || 0, nb = Number(vb) || 0; const diff = na - nb; const pct = nb !== 0 ? ((diff / Math.abs(nb)) * 100).toFixed(1) : null; return <tr key={label} className="border-t"><td className="p-2 font-medium">{label}</td><td>{format(va)}</td><td>{format(vb)}</td><td className={diff > 0 ? "text-emerald-700 font-semibold" : diff < 0 ? "text-rose-700 font-semibold" : ""}>{diff === 0 ? "0" : `${diff > 0 ? "+" : ""}${format(diff)}`}</td><td>{pct == null ? "— (B is 0)" : `${Number(pct) > 0 ? "+" : ""}${pct}%`}</td></tr>; })}</tbody></table></div>}
        </section>;
      })()}
    </section>
  );
}
