"use client";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, formatDate, formatMoney } from "@/lib/api";
import { formatAnalyticsDimension, formatAnalyticsMetric } from "@/lib/analytics-format";
import { Alert, LoadingState, PageHeader } from "@/components/ui";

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
  summary?: { handoffConversations?: number };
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
  const tones: Record<Tone, string> = { slate: "bg-white", teal: "bg-teal-50 border-teal-100", emerald: "bg-emerald-50 border-emerald-100", amber: "bg-amber-50 border-amber-100", rose: "bg-rose-50 border-rose-100" };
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

export default function AnalysisPage() {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<OptimizationReport | null>(null);
  const [overview, setOverview] = useState<CampaignOverview | null>(null);
  const [adPlans, setAdPlans] = useState<AdPlan[]>([]);
  const [adIntegrations, setAdIntegrations] = useState<AdIntegrations | null>(null);
  const [orders, setOrders] = useState<OrdersResponse>({ orders: [], total: 0 });
  const [conversations, setConversations] = useState<ConversationsResponse>({ conversations: [], total: 0 });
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

  const load = useCallback(async (d: number, refresh = false) => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true); setErr(null);
    setReport(null); setOverview(null); setAdPlans([]); setOrders({orders:[],total:0}); setConversations({conversations:[],total:0}); setAttention(null);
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
      const cur = (o.currency || "USD").toUpperCase();
      map.set(cur, (map.get(cur) || 0) + Number(o.totalCents || 0));
    }
    return Array.from(map.entries()).map(([currency, cents]) => ({ currency, cents }));
  }, [paidOrders]);
  const openConvs = (conversations.conversations || []).filter((c) => ["open", "pending", "handoff"].includes(c.status || "")).length;
  const attentionItems = attention?.items || [];

  const exportCsv = () => {
    const lines: string[] = [];
    lines.push(["campaign", "status", "leads", "converted", "conversionRate", "spendCents", "revenueCents", "roiPercent", "eventBreakdown"].join(","));
    for (const c of campaigns) {
      const cr = c.conversionRate ?? (Number(c.leads) > 0 ? Math.round((Number(c.converted) / Number(c.leads)) * 1000) / 10 : 0);
      const ev = c.eventBreakdown ? Object.entries(c.eventBreakdown).map(([k, v]) => `${k}:${v?.count ?? 0}`).join(" | ") : "";
      lines.push([csvEscape(c.name), csvEscape(c.status), csvEscape(c.leads), csvEscape(c.converted), csvEscape(cr), csvEscape(c.spendCents), csvEscape(c.revenueCents), csvEscape(c.roi ?? ""), csvEscape(ev)].join(","));
    }
    lines.push("");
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
    const parts = Object.entries(ev).map(([k, v]) => `${k}: ${v?.count ?? 0}`);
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
        <Card title="Leads (tracked)" value={totalLeads} hint={`${totalConverted} converted`} tone="teal" />
        <Card title="Conversion rate" value={`${convRate}%`} hint={totalLeads > 0 ? "Leads to converted" : "No lead data yet"} tone="emerald" />
        <Card title="Attributed revenue" value={formatMoney(totalRevenue, "USD")} hint={`Spend ${formatMoney(totalSpend, "USD")} • ROI ${roi == null ? "n/a" : `${roi}%`} (event values)`} tone="emerald" />
        <Card title="Paid orders (by order currency)" value={paidByCurrency.length <= 1 ? formatMoney(paidRevenueCents, paidByCurrency[0]?.currency || "USD") : `${paidByCurrency.length} currencies`} hint={`${orders.total ?? (orders.orders || []).length} orders total`} tone="slate" />
      </div>

      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Card title="Open conversations" value={openConvs} hint={`${conversations.total ?? 0} total conversations`} />
        <Card title="Needs attention" value={attention?.summary?.total ?? report?.summary?.handoffConversations ?? 0} hint={attention?.summary ? `${attention.summary.high} high • ${attention.summary.medium} medium` : "Handoffs/SLA signals"} tone={Number(attention?.summary?.high ?? 0) > 0 ? "amber" : "slate"} />
        <Card title="AI reply share (30d)" value={ai.aiReplySharePercent == null ? "n/a" : `${ai.aiReplySharePercent}%`} hint={`${ai.aiOutboundMessages ?? 0} AI / ${ai.totalOutboundMessages ?? 0} outbound msgs`} tone="teal" />
        <Card title="Avg first response" value={rt.avgMinutesToFirstReply == null ? "n/a" : `${rt.avgMinutesToFirstReply} min`} hint={`Median ${rt.medianMinutesToFirstReply == null ? "n/a" : `${rt.medianMinutesToFirstReply} min`} • ${rt.samples ?? 0} samples`} tone={rt.avgMinutesToFirstReply != null && rt.avgMinutesToFirstReply > 60 ? "amber" : "slate"} />
      </div>

      <section className="card p-5">
        <h2 className="font-semibold mb-3">Conversion funnel (tracked in NEXUS)</h2>
        <p className="text-sm text-slate-500 mb-4">A simplified view of how conversations and campaigns move toward outcomes (based on captured data). Connect ad platform APIs for live click/impression/platform-conversion sync.</p>
        <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Conversations</div><div className="text-xl font-semibold">{conversations.total ?? 0}</div><div className="text-xs text-slate-500 mt-1">{openConvs} open/pending/handoff</div></div>
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Leads (campaigns)</div><div className="text-xl font-semibold">{totalLeads}</div><div className="text-xs text-slate-500 mt-1">Tracked campaign leads</div></div>
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Converted leads</div><div className="text-xl font-semibold">{totalConverted}</div><div className="text-xs text-slate-500 mt-1">{convRate}% conversion rate</div></div>
          <div className="rounded-xl border p-4 bg-slate-50"><div className="text-xs text-slate-500">Orders</div><div className="text-xl font-semibold">{orders.total ?? (orders.orders || []).length}</div><div className="text-xs text-slate-500 mt-1">Recorded in platform</div></div>
          <div className="rounded-xl border p-4 bg-emerald-50 border-emerald-100"><div className="text-xs text-slate-600">Attributed / paid revenue</div><div className="text-xl font-semibold">{formatMoney(totalRevenue || paidRevenueCents, "USD")}</div><div className="text-xs text-slate-500 mt-1">Attributed {formatMoney(totalRevenue, "USD")} • Paid (primary) {formatMoney(paidRevenueCents, paidByCurrency[0]?.currency || "USD")}</div></div>
        </div>
      </section>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Campaign performance &amp; conversion drilldown</h2><span className="text-xs text-slate-500">Click a row for event breakdown</span></div>
          <div className="overflow-auto">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Campaign</th><th>Status</th><th>Leads</th><th>Conv</th><th>Conv %</th><th>Spend</th><th>Revenue</th><th>ROI</th></tr></thead><tbody>
              {campaigns.map((c) => (
                <Fragment key={c.id}>
                  <tr className="border-t hover:bg-slate-50 cursor-pointer" onClick={() => setExpandedCampaign(expandedCampaign === c.id ? null : c.id)}>
                    <td className="p-2 font-medium"><span className="mr-1 text-slate-400">{expandedCampaign === c.id ? "▾" : "▸"}</span>{c.name}</td>
                    <td><span className="badge bg-slate-100 text-slate-700">{c.status}</span></td><td>{c.leads}</td><td>{c.converted}</td><td>{c.conversionRate ?? (Number(c.leads) > 0 ? Math.round((Number(c.converted) / Number(c.leads)) * 1000) / 10 : 0)}%</td><td>{formatMoney(Number(c.spendCents || 0), "USD")}</td><td>{formatMoney(Number(c.revenueCents || 0), "USD")}</td><td>{c.roi == null ? "-" : `${c.roi}%`}</td>
                  </tr>
                  {expandedCampaign === c.id && (
                    <tr className="bg-slate-50/70"><td colSpan={8} className="p-3 text-xs text-slate-700">
                      <div className="font-medium mb-1">Conversion &amp; tracking event drilldown</div>
                      <div className="mb-1">{breakdownText(c.eventBreakdown)}</div>
                      {c.eventBreakdown && Object.keys(c.eventBreakdown).length > 0 && (
                        <div className="flex flex-wrap gap-2 mt-2">{Object.entries(c.eventBreakdown).map(([k, v]) => <span key={k} className="badge bg-white border border-slate-200 text-slate-700">{k}: {v.count}{v.valueCents ? ` (${formatMoney(Number(v.valueCents), "USD")})` : ""}</span>)}</div>
                      )}
                      <div className="mt-2 text-slate-500">Linked/ad platform click/impression/conversion sync from Meta/Google requires provider API setup. Tracked events shown are those ingested in NEXUS.</div>
                    </td></tr>
                  )}
                </Fragment>
              ))}
              {campaigns.length === 0 && <tr><td colSpan={8} className="p-4 text-slate-500">No campaign data yet. Create campaigns, track events/leads, and record conversions/orders to see performance here.</td></tr>}
            </tbody></table>
          </div>
          {overview?.summary && <div className="mt-3 text-xs text-slate-500">Campaign overview ({days}d): active {overview.summary.active ?? 0}, leads {overview.summary.leads ?? 0}, conversions {overview.summary.conversions ?? 0}, avg conv {overview.summary.averageConversionRate ?? 0}%.</div>}
        </section>

        <section className="card p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">SLA, AI containment &amp; attention</h2><Link href="/inbox" className="text-sm text-teal-700 hover:underline">Open inbox</Link></div>
          <div className="grid sm:grid-cols-2 gap-3 mb-4">
            <div className="border rounded-xl p-3"><div className="text-xs text-slate-500">AI containment (30d)</div><div className="text-lg font-semibold">{ai.aiReplySharePercent == null ? "n/a" : `${ai.aiReplySharePercent}%`}</div><div className="text-xs text-slate-500 mt-1">AI outbound {ai.aiOutboundMessages ?? 0} • Agent {ai.agentOutboundMessages ?? 0} • Inbound {ai.inboundMessages ?? 0}</div><div className="text-xs text-slate-500">Conversations with AI activity: {ai.conversationsWithAiActivity ?? 0} • In handoff/paused: {ai.conversationsInHandoffOrPaused ?? 0}</div></div>
            <div className="border rounded-xl p-3"><div className="text-xs text-slate-500">Response time (30d, indicative)</div><div className="text-lg font-semibold">{rt.avgMinutesToFirstReply == null ? "n/a" : `${rt.avgMinutesToFirstReply} min avg`}</div><div className="text-xs text-slate-500 mt-1">Median {rt.medianMinutesToFirstReply == null ? "n/a" : `${rt.medianMinutesToFirstReply} min`} • Samples {rt.samples ?? 0}</div><div className="text-xs text-slate-500">Approx. first outbound reply within 24h of inbound (tracked messages).</div></div>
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
            {attentionItems.length === 0 && <div className="text-sm text-slate-500">No attention items right now. Handoffs, overdue replies, hot leads, and stale conversations will appear here.</div>}
          </div>
        </section>
      </div>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Ad conversions &amp; delivery status</h2><Link href="/ads" className="text-sm text-teal-700 hover:underline">Manage ads</Link></div>
          <p className="text-sm text-slate-500 mb-3">Ad plans and creatives prepared in NEXUS. Link plans to internal campaigns (metadata) for conversion drilldowns from tracked data. Live delivery, spend, impressions, clicks, and platform-side conversion sync from Meta/Google require provider API &amp; OAuth setup.</p>
          <div className="space-y-2">
            {adPlans.slice(0, 8).map((p) => (
              <div key={p.id} className="border rounded-xl p-3 flex items-center justify-between gap-3">
                <div><div className="font-medium text-sm">{p.name}</div><div className="text-xs text-slate-500">{p.provider} • {p.objective || "objective n/a"} • daily {p.dailyBudgetCents ?? "-"}c • {(Array.isArray(p.creatives) ? p.creatives.length : 0)} creative(s){p.metadata?.campaignId ? " • linked campaign" : ""}{p.externalCampaignId ? ` • ext ${p.externalCampaignId}` : ""}</div></div>
                <span className={`badge ${p.status === "active" ? "bg-emerald-100 text-emerald-700" : p.status === "pending_approval" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{p.status}</span>
              </div>
            ))}
            {adPlans.length === 0 && <div className="text-sm text-slate-500">No ad plans yet. Create plans in Ads and reuse your own creatives; launch/manage actions are approval-gated.</div>}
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
          <p className="text-sm text-slate-500 mb-3">International view: revenue is grouped by order currency. Attributed campaign event values are stored as cents; align currency context per market/account when comparing across regions.</p>
          <div className="overflow-auto mb-4">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Currency</th><th>Orders</th><th>Paid revenue</th></tr></thead><tbody>
              {(ordersByCurrency.length ? ordersByCurrency : paidByCurrency.map((p) => ({ currency: p.currency, total: "-" as string | number, paidCents: p.cents }))).map((r, i) => (
                <tr key={`${r.currency || "USD"}-${i}`} className="border-t"><td className="p-2 font-medium">{r.currency || "USD"}</td><td>{r.total}</td><td>{formatMoney(Number(r.paidCents || 0), r.currency || "USD")}</td></tr>
              ))}
              {ordersByCurrency.length === 0 && paidByCurrency.length === 0 && <tr><td colSpan={3} className="p-4 text-slate-500">No order currency data yet.</td></tr>}
            </tbody></table>
          </div>
          <div className="flex items-center justify-between mb-2"><h3 className="font-medium">Recent orders</h3><Link href="/orders" className="text-sm text-teal-700 hover:underline">View orders</Link></div>
          <div className="overflow-auto max-h-56">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Order</th><th>Status</th><th>Total</th><th>Created</th></tr></thead><tbody>
              {(orders.orders || []).slice(0, 8).map((o) => (
                <tr key={o.id} className="border-t"><td className="p-2 font-medium">{String(o.id).slice(0, 8)}{o.externalId ? ` • ${o.externalId}` : ""}</td><td><span className="badge bg-slate-100 text-slate-700">{o.status}</span></td><td>{formatMoney(o.totalCents, o.currency || "USD")}</td><td>{formatDate(o.createdAt)}</td></tr>
              ))}
              {(orders.orders || []).length === 0 && <tr><td colSpan={4} className="p-4 text-slate-500">No orders yet. Orders linked to conversations/campaigns help close the loop from ads to revenue.</td></tr>}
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
                <div className="flex items-center justify-between gap-2"><div className="text-xs uppercase tracking-wide text-slate-500">{rec.type} • {rec.priority}</div>{rec.entityId && <span className="text-[11px] text-slate-400">campaign {String(rec.entityId).slice(0, 8)}</span>}</div>
                <div className="text-sm mt-1 font-medium">{rec.message}</div>
                {rec.why && <div className="text-xs text-slate-600 mt-1"><b>Why:</b> {rec.why}</div>}
                {Array.isArray(rec.suggestedActions) && rec.suggestedActions.length > 0 && <div className="text-xs text-slate-600 mt-1"><b>Suggested actions:</b> {rec.suggestedActions.join(" • ")}</div>}
              </div>
            ))}
            {(!report?.recommendations || report.recommendations.length === 0) && <div className="text-sm text-slate-500">No recommendations yet. As leads, conversations, conversions, orders, and spend data flow in, NEXUS will surface actionable insights.</div>}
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
            {adPlans.length === 0 && <div className="text-sm text-slate-500">No ad plans yet.</div>}
          </div>
        </section>
      </div>

       {providerErrors.ga4 && <Alert variant="warning" title="GA4 temporarily unavailable">{providerErrors.ga4} <button type="button" className="underline" onClick={()=>setProviderRevision(v=>v+1)}>Retry GA4</button></Alert>}
       {ga4Data ? <Ga4Section ga4={ga4Data} days={days} loadingDetails={ga4DetailLoading} onDetails={()=>setFullGa4Days(days)} /> : !providerErrors.ga4 && <div className="card p-5"><LoadingState label="Loading Google Analytics separately…" /></div>}
       {providerErrors.search ? <Alert variant="warning" title="Search Console unavailable">{providerErrors.search} <button type="button" className="underline" onClick={()=>setProviderRevision(v=>v+1)}>Retry</button></Alert> : searchData ? <SearchConsoleSection sc={searchData} days={days} /> : <div className="card p-5"><LoadingState label="Loading Search Console separately…" /></div>}
       {providerErrors.meta && <Alert variant="warning">Meta Ads read report is temporarily unavailable: {providerErrors.meta}</Alert>}
       <MetaAdsSection meta={metaAds} days={days} />

      <section className="card p-4 text-sm text-slate-600 bg-slate-50/60">
        <b>About this analysis (international):</b> Metrics shown are based on data captured in your NEXUS workspace (campaigns/leads/conversions, tracked events, conversations, and orders) and, when connected with read access, Google Analytics (GA4) report metrics for the connected property. AI containment and response times are indicative metrics derived from tracked messages (last 30 days). Attributed campaign values are event-based cents; order revenue is shown by order currency for multi-market clarity. Live Meta/Google Ads spend, clicks/impressions, and platform-side conversion sync require separate provider integrations. Actions affecting spend or publishing remain approval-gated by policy.
      </section>
    </div>
  );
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
function Ga4Section({ ga4, days, loadingDetails, onDetails }: { ga4?: Ga4Data; days: number; loadingDetails: boolean; onDetails: () => void }) {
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
  const channels = (ga4.reports?.channels?.rows ?? []).slice(0, 6);
  const peak = Math.max(1, ...daily.map(row => ga4Num(row.sessions)));
  const maxChannel = Math.max(1, ...channels.map(row => ga4Num(row.sessions)));
  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Google Analytics (GA4) metrics</h2>
          <p className="text-sm text-slate-500 mt-1">Processed GA4 reports (read-only). Property {ga4.propertyId} • {ga4.measurementId} • {ga4.periodDays === 1 ? "Today" : `last ${ga4.periodDays || days} days, including today`}{ga4.fetchedAt ? ` • fetched ${new Date(ga4.fetchedAt).toLocaleString()}` : ""}{ga4.cached ? " • cached up to 5 minutes" : ""}</p>
          <p className="text-xs text-slate-500 mt-2">Refresh fetches the latest reports available from Google, not unprocessed visits. GA4 standard reports can take 24–48 hours to settle. Dates use the GA4 property’s timezone. NEXUS reads your tracking data; it does not install or repair your website tag.</p>
          {ga4.latestReportedDate && <p className="text-xs text-slate-500 mt-1">Newest day returned by Google: {formatAnalyticsDimension("date", ga4.latestReportedDate)}. Breakdown tables show top rows, not a complete raw-event export.</p>}
        </div>
        <Link href="/ads/configuration" className="btn-secondary text-sm">Manage GA4 connection</Link>
      </div>
      {Array.isArray(ga4.errors) && ga4.errors.length > 0 && <Alert variant="warning">Some GA4 reports could not load: {ga4.errors.join(" | ")}</Alert>}
      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {cards.slice(0, 4).map(([label, val, prevVal, type]) => {
           const cur = ga4Num(val), p = ga4Num(prevVal);
           const delta = p ? Math.round(((cur - p) / p) * 1000) / 10 : null;
           return <div key={label} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="text-xs font-semibold uppercase tracking-wide text-slate-600">{label}</div><div className="mt-3 text-3xl font-semibold tracking-tight text-slate-950">{ga4Fmt(val, type)}</div>{delta != null && <div className="mt-2 text-xs text-slate-600">{delta >= 0 ? "+" : ""}{delta}% vs previous period</div>}</div>;
         })}
      </div>
      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Daily sessions"><h3 className="font-semibold">Sessions over time</h3><p className="mt-1 text-xs text-slate-600">Daily processed GA4 sessions · property time zone</p>
          {ga4.reports?.daily ? daily.length ? <div className="mt-5 flex h-36 items-end gap-1 border-b border-slate-200" role="img" aria-label={`${daily.length} days of GA4 sessions; details available in the daily report below`}>{daily.map((row,i)=><div key={String(row.date ?? i)} className="min-w-0 flex-1 rounded-t bg-teal-600" title={`${formatAnalyticsDimension("date",row.date)}: ${ga4Fmt(row.sessions)} sessions`} style={{height:`${Math.max(3,ga4Num(row.sessions)/peak*100)}%`}}/>)}</div> : <p className="mt-6 text-sm text-slate-600">No daily rows in this period.</p> : <p className="mt-6 text-sm text-amber-900">Daily report unavailable; totals above may still be valid.</p>}
        </section>
        <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-label="Top traffic channels"><h3 className="font-semibold">Traffic channels</h3><p className="mt-1 text-xs text-slate-600">Sessions by channel · top six</p>
          {ga4.reports?.channels ? channels.length ? <ol className="mt-5 space-y-3">{channels.map((row,i)=><li key={`${row.sessionDefaultChannelGroup}-${i}`}><div className="flex justify-between gap-2 text-sm"><span className="truncate">{String(row.sessionDefaultChannelGroup ?? "Unassigned")}</span><strong>{ga4Fmt(row.sessions)}</strong></div><div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-teal-600" style={{width:`${Math.max(2,ga4Num(row.sessions)/maxChannel*100)}%`}}/></div></li>)}</ol> : <p className="mt-6 text-sm text-slate-600">No channel rows in this period.</p> : <p className="mt-6 text-sm text-amber-900">Channel report unavailable.</p>}
        </section>
      </div>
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
  const fmtNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n).toLocaleString() : "0"; };
  const fmtPct = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? `${Math.round(n * 1000) / 10}%` : "0%"; };
  const fmtPos = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? (Math.round(n * 10) / 10).toLocaleString() : "0"; };
  const cards: Array<[string, string]> = [["Clicks", fmtNum(ov.clicks)], ["Impressions", fmtNum(ov.impressions)], ["CTR", fmtPct(ov.ctr)], ["Avg position", fmtPos(ov.position)]];
  const tables: Array<[string, string]> = [["Top queries", "queries"], ["Top pages", "pages"], ["Countries", "countries"], ["Devices", "devices"], ["Daily", "daily"]];
  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Google Search Console (optional)</h2>
          <p className="text-sm text-slate-500 mt-1">Read-only Google Search performance for {sc.siteUrl}. Last {sc.periodDays || days} days{sc.startDate ? ` (${sc.startDate} to ${sc.endDate})` : ""}{sc.fetchedAt ? ` • fetched ${new Date(sc.fetchedAt).toLocaleString()}` : ""}{sc.cached ? " • cached" : ""}</p>
        </div>
        <Link href="/ads/configuration" className="btn-secondary text-sm">Manage connection</Link>
      </div>
      {Array.isArray(sc.errors) && sc.errors.length > 0 && <Alert variant="warning">Some Search Console reports could not load: {sc.errors.join(" | ")}</Alert>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">{cards.map(([label, val]) => <div key={label} className="card p-4"><div className="text-sm text-slate-600">{label}</div><div className="text-xl font-semibold mt-1">{val}</div></div>)}</div>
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
  if (!meta) return null;
  if (!meta.connected || !meta.reportingAvailable) {
    return (
      <section className="card p-5 space-y-3 border-blue-100 bg-blue-50/40">
        <div className="flex items-center justify-between gap-3 flex-wrap"><h2 className="text-lg font-semibold">Meta Ads (read-only)</h2><Link href="/ads/configuration" className="btn-secondary text-sm">Connect Meta Ads</Link></div>
        <p className="text-sm text-slate-700">{meta.message || "Meta Ads is not connected."}</p>
        <p className="text-xs text-slate-500">Read-only performance reporting. NEXUS does not publish ads, change budgets, or upload conversions.</p>
        {Array.isArray(meta.warnings) && meta.warnings.length > 0 && <ul className="text-xs text-rose-700 list-disc pl-5 space-y-1">{meta.warnings.map((e, i) => <li key={i}>{e}</li>)}</ul>}
      </section>
    );
  }
  const ov = meta.reports?.overview || {};
  const fmtNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.round(n).toLocaleString() : "0"; };
  const fmtMoney = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00"; };
  const cur = meta.account?.currency || "";
  const money = (v: unknown) => cur ? `${cur} ${fmtMoney(v)}` : fmtMoney(v);
  const cards: Array<[string, string]> = [["Spend", money(ov.spend)], ["Impressions", fmtNum(ov.impressions)], ["Reach", fmtNum(ov.reach)], ["Clicks", fmtNum(ov.clicks)], ["CTR", `${fmtMoney(ov.ctr)}%`], ["CPC", money(ov.cpc)], ["Leads", fmtNum(ov.leads)], ["Purchases", fmtNum(ov.purchases)]];
  const campaigns = Array.isArray(meta.reports?.campaigns) ? meta.reports.campaigns : [];
  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Meta Ads (read-only)</h2>
          <p className="text-sm text-slate-500 mt-1">Read-only ad performance for {meta.account?.name || meta.account?.accountId || "your ad account"}. Last {meta.window?.days || days} days{meta.window?.since ? ` (${meta.window.since} to ${meta.window.until})` : ""}{meta.checkedAt ? ` • fetched ${new Date(meta.checkedAt).toLocaleString()}` : ""}</p>
        </div>
        <Link href="/ads/configuration" className="btn-secondary text-sm">Manage connection</Link>
      </div>
      {Array.isArray(meta.warnings) && meta.warnings.length > 0 && <Alert variant="warning">Some Meta Ads reports could not load: {meta.warnings.join(" | ")}</Alert>}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">{cards.map(([label, val]) => <div key={label} className="card p-4"><div className="text-sm text-slate-600">{label}</div><div className="text-xl font-semibold mt-1">{val}</div></div>)}</div>
      <section className="card p-5 space-y-3">
        <h3 className="font-semibold">Campaign performance</h3>
        <div className="overflow-auto">
          {campaigns.length ? (
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Campaign</th><th>Spend</th><th>Impr.</th><th>Clicks</th><th>CTR</th><th>CPC</th><th>Leads</th><th>Purchases</th></tr></thead>
              <tbody>{campaigns.slice(0, 25).map((c, i) => <tr key={c.campaignId || i} className="border-t"><td className="p-2">{c.campaignName || c.campaignId}</td><td>{fmtMoney(c.spend)}</td><td>{fmtNum(c.impressions)}</td><td>{fmtNum(c.clicks)}</td><td>{fmtMoney(c.ctr)}%</td><td>{fmtMoney(c.cpc)}</td><td>{fmtNum(c.leads)}</td><td>{fmtNum(c.purchases)}</td></tr>)}</tbody></table>
          ) : <div className="text-sm text-slate-500">No campaign data available for this period.</div>}
        </div>
        <p className="text-xs text-slate-500">Read-only data from Meta Marketing API. NEXUS does not change ads, budgets, or targeting.</p>
      </section>
    </section>
  );
}
