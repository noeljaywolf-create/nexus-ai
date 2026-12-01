"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { api, formatMoney } from "@/lib/api";
import { Alert, LoadingState } from "@/components/ui";
import type { ExceptionQueue } from "../../../../../src/modules/operations/exceptions.model";

type StatTone = "slate" | "teal" | "amber" | "rose" | "emerald";
function Stat({ label, value, hint, tone = "slate" }: { label: string; value: string | number; hint?: string; tone?: StatTone }) {
  const tones: Record<StatTone, string> = { slate: "bg-slate-50 text-slate-900", teal: "bg-teal-50 text-teal-900", amber: "bg-amber-50 text-amber-900", rose: "bg-rose-50 text-rose-900", emerald: "bg-emerald-50 text-emerald-900" };
  return <div className={`card p-4 ${tones[tone] || tones.slate}`}><div className="text-sm text-slate-600">{label}</div><div className="text-2xl font-semibold mt-1">{value}</div>{hint && <div className="text-xs text-slate-500 mt-1">{hint}</div>}</div>;
}

type ApprovalItem = { id: string; title?: string; status?: string; actionType?: string; riskLevel?: string; risk_level?: string; reason?: string; requestedBySource?: string; payload?: { preview?: { recipientCount?: number | null } } };
type ApprovalsResponse = { requests?: ApprovalItem[]; items?: ApprovalItem[] };
type OverviewResponse = { overview?: { summary?: { active?: number; leads?: number; conversions?: number } }; summary?: { active?: number; leads?: number; conversions?: number } };
type OptReport = {
  summary?: { pendingApprovals?: number; paidRevenueCents?: number; openConversations?: number };
  recommendations?: Array<{ type?: string; priority?: string; message?: string }>;
  ga4?: {
    connected?: boolean; message?: string;
    reports?: { overview?: { rows?: Array<Record<string, unknown>> } };
    available?: { metricCount?: number; dimensionCount?: number };
  };
  searchConsole?: {
    connected?: boolean; reportingAvailable?: boolean; message?: string;
    overview?: { clicks?: number; impressions?: number; ctr?: number; position?: number };
  };
};
type Policy = { autoPublishContent?: boolean; autoSendBroadcasts?: boolean; autoManageAds?: boolean; approvalSpendThresholdCents?: number };
type AiConfig = { knowledge?: string | null; systemPrompt?: string | null };
type ChannelAccount = { id?: string };
type WaAccount = { id?: string };

export default function DashboardPage() {
  const [exceptions, setExceptions] = useState<ExceptionQueue | null>(null);
  const [overview, setOverview] = useState<OverviewResponse["overview"] | null>(null);
  const [approvals, setApprovals] = useState<ApprovalsResponse | null>(null);
  const [recent, setRecent] = useState<ApprovalsResponse | null>(null);
  const [opt, setOpt] = useState<OptReport | null>(null);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [ai, setAi] = useState<AiConfig | null>(null);
  const [channels, setChannels] = useState<ChannelAccount[]>([]);
  const [waAccounts, setWaAccounts] = useState<WaAccount[]>([]);
  const [err, setErr] = useState<string|null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    (async () => {
      setLoading(true);
      try {
        const [a, o, ap, op, pol, rec, aiCfg, ch, wa] = await Promise.allSettled([
          api<{ exceptions: ExceptionQueue }>("/operations/exceptions?limit=10"),
          api<OverviewResponse>("/campaigns/overview?days=30"),
          api<ApprovalsResponse>("/approvals?status=pending&limit=10"),
          api<{ report?: OptReport } & OptReport>("/optimization/report"),
          api<{ policy?: Policy } & Policy>("/automation/policy"),
          api<ApprovalsResponse>("/approvals?limit=8"),
          api<{ config?: AiConfig } & AiConfig>("/ai/config"),
          api<{ accounts?: ChannelAccount[]; items?: ChannelAccount[] } | ChannelAccount[]>("/channels/accounts"),
          api<{ accounts?: WaAccount[]; items?: WaAccount[] } | WaAccount[]>("/whatsapp/accounts"),
        ]);
        const failures: string[] = [];
        if (a.status==="fulfilled") setExceptions(a.value.exceptions); else failures.push("exceptions");
        if (o.status==="fulfilled") setOverview(o.value.overview || o.value); else failures.push("campaign overview");
        if (ap.status==="fulfilled") setApprovals(ap.value); else failures.push("approvals");
        if (op.status==="fulfilled") setOpt(op.value.report || op.value); else failures.push("optimization report");
        if (pol.status==="fulfilled") setPolicy(pol.value.policy || pol.value); else failures.push("automation policy");
        if (rec.status==="fulfilled") setRecent(rec.value); else failures.push("recent approvals");
        if (aiCfg.status==="fulfilled") setAi(aiCfg.value.config || aiCfg.value); else failures.push("AI config");
        if (ch.status==="fulfilled") {
          const v = ch.value;
          setChannels(Array.isArray(v) ? v : (v.accounts || v.items || []));
        } else failures.push("channels");
        if (wa.status==="fulfilled") {
          const v = wa.value;
          setWaAccounts(Array.isArray(v) ? v : (v.accounts || v.items || []));
        } else failures.push("WhatsApp accounts");
        if (failures.length > 0) setErr(`Some data could not load: ${failures.join(", ")}.`);
      } catch(e: unknown){ setErr(e && typeof e === "object" && "message" in e ? String((e as { message?: unknown }).message) : "Failed to load dashboard"); }
      finally { setLoading(false); }
    })();
  }, []);
  const items = exceptions?.items || [];
  const pending = approvals?.requests || approvals?.items || [];
  const trail = recent?.requests || recent?.items || [];
  const governed = policy ? [
    policy.autoPublishContent ? "content: auto" : "content: approval-gated",
    policy.autoSendBroadcasts ? "broadcasts: auto" : "broadcasts: approval-gated",
    policy.autoManageAds ? "ads: auto (within threshold)" : "ads: approval-gated",
  ] : [];
  const hasBusinessInfo = !!((ai?.knowledge && String(ai.knowledge).trim().length >= 20) || (ai?.systemPrompt && String(ai.systemPrompt).trim().length >= 20));
  const hasChannel = (waAccounts?.length || 0) > 0 || (channels?.length || 0) > 0;
  const needsSetup = !hasBusinessInfo || !hasChannel;

  return (
    <div className="space-y-6">
      {needsSetup && (
        <section className="card p-5 border-teal-200 bg-gradient-to-r from-teal-50 to-white">
          <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div>
              <div className="text-xs uppercase tracking-wide text-teal-700 font-medium">Get started</div>
              <h2 className="text-lg font-semibold mt-1">Set up your customer service agent in a few minutes</h2>
              <p className="text-sm text-slate-600 mt-1 max-w-2xl">NEXUS can help reply to customers right away in a <b>safe default mode</b> (no external AI or keys required). Add a few basics about your business and connect a channel so it can greet customers, answer common questions, collect details, and hand off to you when needed.</p>
              <ul className="mt-3 text-sm text-slate-700 space-y-1">
                <li>{hasBusinessInfo ? "✅" : "⬜"} <b>Tell NEXUS about your business</b> (what you do, hours/contact, key policies) — plain language, no technical setup.</li>
                <li>{hasChannel ? "✅" : "⬜"} <b>Connect a channel</b> (e.g. WhatsApp) so customers can reach you.</li>
                <li>✅ <b>Built-in agent is ready</b> by default — external AI (OpenAI, Ollama, etc.) is optional and can be added later.</li>
              </ul>
            </div>
            <div className="flex flex-col sm:flex-row lg:flex-col gap-2 min-w-[220px]">
              <Link href="/settings" className="btn-primary text-center">Simple setup</Link>
              <Link href="/inbox" className="btn-secondary text-center">Open inbox</Link>
            </div>
          </div>
        </section>
      )}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Governed command center</h1>
          <p className="text-slate-500 text-sm mt-1">An autonomous operator within your rules: act where safe, preview & explain impact, and ask approval for important decisions — with a full trust trail.</p>
        </div>
        <div className="flex flex-wrap gap-2"><Link href="/inbox" className="btn-secondary">Open inbox</Link><Link href="/approvals" className="btn-primary">Review approvals</Link></div>
      </div>
      {err && <Alert variant="warning" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
      {loading && <LoadingState label="Loading dashboard..." />}

      <section className="card p-5 bg-gradient-to-r from-slate-950 to-teal-950 text-white border-slate-800">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="text-xs uppercase tracking-wide text-teal-200">Governed autonomy</div>
            <h2 className="text-lg font-semibold mt-1">Accountable AI operator</h2>
            <p className="text-sm text-slate-300 mt-1 max-w-2xl">NEXUS can run conversations, marketing, and ops actions — but important decisions (publishing, broadcasts, ads/spend, high-risk) are previewed, explainable, and approval-gated by your policy. Every decision is auditable.</p>
            <div className="flex flex-wrap gap-2 mt-3">{governed.map((g,i)=><span key={i} className="badge bg-white/10 text-white border border-white/20">{g}</span>)}<span className="badge bg-white/10 text-white border border-white/20">spend threshold: {policy?.approvalSpendThresholdCents ?? 0}c</span></div>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:min-w-[260px]">
            <div className="rounded-xl bg-white/10 p-3"><div className="text-slate-300">Pending mandates</div><div className="text-2xl font-semibold">{pending.length}</div></div>
            <div className="rounded-xl bg-white/10 p-3"><div className="text-slate-300">Trust trail</div><div className="text-2xl font-semibold">{trail.length}</div><div className="text-xs text-slate-400">recent audited actions</div></div>
          </div>
        </div>
      </section>

      <div className="grid sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <Stat label="Exceptions shown" value={exceptions?.summary?.total ?? '—'} hint={`Bounded snapshot · ${exceptions?.summary?.high ?? 0} high priority`} tone="amber" />
        <Stat label="Pending approvals" value={pending.length ?? opt?.summary?.pendingApprovals ?? '—'} hint="Important actions awaiting decision" tone="rose" />
        <Stat label="Active campaigns" value={overview?.summary?.active ?? '—'} hint={`${overview?.summary?.leads ?? 0} leads, ${overview?.summary?.conversions ?? 0} conversions`} tone="teal" />
        <Stat label="Paid revenue (tracked)" value={formatMoney(opt?.summary?.paidRevenueCents)} hint={`${opt?.summary?.openConversations ?? 0} open conversations`} tone="emerald" />
      </div>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <div className="flex items-center justify-between mb-4"><h2 className="font-semibold">Needs attention · snapshot</h2><Link href="/operations" className="text-sm text-teal-700 hover:underline">Explain exceptions</Link></div>
          <div className="space-y-3">
            {items.length===0 && <div className="text-sm text-slate-500">{exceptions ? "No matching exceptions in this snapshot. Review the inbox for other work." : "Exception data is unavailable; this is not an empty queue."}</div>}
            {items.map((it)=> (
              <div key={it.id} className="rounded-xl border p-3 bg-slate-50/50">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium text-sm">{it.title}</div>
                  <span className={`badge ${it.priority==='high'?'bg-rose-100 text-rose-700':it.priority==='medium'?'bg-amber-100 text-amber-700':'bg-slate-100 text-slate-700'}`}>{it.priority}</span>
                </div>
                <div className="text-sm text-slate-600 mt-1">{it.reason}</div>
                 <div className="text-xs text-teal-700 mt-2">Suggested: {it.suggestedAction}</div>
                 {it.href && <Link href={it.href} className="mt-2 inline-block text-sm text-teal-800 underline">Review conversation</Link>}
              </div>
            ))}
          </div>
        </section>

        <section className="card p-5">
          <div className="flex items-center justify-between mb-4"><h2 className="font-semibold">Pending approvals & impact</h2><Link href="/approvals" className="text-sm text-teal-700 hover:underline">Open queue</Link></div>
          <div className="space-y-3">
            {pending.length===0 && <div className="text-sm text-slate-500">No actions waiting for approval. Autonomous actions proceed within policy and are recorded.</div>}
            {pending.map((r)=> (
              <div key={r.id} className="rounded-xl border p-3">
                <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm">{r.title}</div><span className="badge bg-amber-100 text-amber-700">{r.riskLevel || r.risk_level}</span></div>
                <div className="text-sm text-slate-600 mt-1">{r.reason || r.actionType}</div>
                <div className="text-xs text-slate-500 mt-1">{r.actionType} · {r.status}{r.payload?.preview?.recipientCount != null ? ` · est. reach ${r.payload.preview.recipientCount}` : ''}</div>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="font-semibold">Google Analytics (GA4) metrics</h2>
            <p className="text-sm text-slate-500 mt-1">GA4 report data for the connected property. Read access is required to show GA4 metrics in the dashboard.</p>
          </div>
          <div className="flex flex-wrap gap-2"><Link href="/analysis" className="btn-secondary text-sm">Full GA4 report</Link><Link href="/ads/configuration" className="btn-secondary text-sm">GA4 setup</Link></div>
        </div>
        {(() => {
          const ga4 = opt?.ga4;
          if (!ga4 || !ga4.connected || !ga4.reports?.overview) {
            return <Alert variant="warning" title={ga4?.message || "Google Analytics data is not available."} action={<Link href="/ads/configuration" className="inline-block text-teal-800 underline font-medium">Open GA4 connection setup</Link>}>
              Read access to your GA4 reports is required to display Google Analytics metrics in NEXUS.
            </Alert>;
          }
          const ov = ga4.reports.overview.rows?.[0] || {};
          const fmt = (v: unknown)=>{ const n=Number(v); return Number.isFinite(n)? (Number.isInteger(n)? n.toLocaleString() : (Math.round(n*100)/100).toLocaleString()) : '0'; };
          const items: Array<[string, unknown]> = [["Total users", ov.totalUsers],["Sessions", ov.sessions],["Engaged sessions", ov.engagedSessions],["Page/screen views", ov.screenPageViews],["Event count", ov.eventCount],["Conversions", ov.conversions]];
          return <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3">{items.map(([label,val])=><div key={label} className="rounded-xl border p-3 bg-slate-50"><div className="text-xs text-slate-500">{label}</div><div className="text-xl font-semibold mt-1">{fmt(val)}</div></div>)}</div>;
        })()}
        {opt?.ga4?.available && <p className="text-xs text-slate-500">Available in GA4 for this property: {opt.ga4.available.metricCount} metrics, {opt.ga4.available.dimensionCount} dimensions. Open Full GA4 report to view detailed tables and the complete catalog.</p>}
      </section>

      <section className="card p-5 space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <h2 className="font-semibold">Google Search Console (optional)</h2>
            <p className="text-sm text-slate-500 mt-1">Search query performance from Google Search Console. Read-only, optional, and may be delayed; different from GA4 sessions.</p>
          </div>
          <div className="flex flex-wrap gap-2"><Link href="/analysis" className="btn-secondary text-sm">Full report</Link><Link href="/ads/configuration" className="btn-secondary text-sm">Connect</Link></div>
        </div>
        {(() => {
          const sc = opt?.searchConsole;
          if (!sc?.connected || !sc?.reportingAvailable) {
            return <Alert variant="info" title={sc?.message || "Search Console is not connected."}>Optional: connect Search Console to see Google search queries, clicks, impressions, CTR, and position.</Alert>;
          }
          const ov = sc.overview || {};
          const fmtNum = (v: unknown)=>{ const n=Number(v); return Number.isFinite(n)? Math.round(n).toLocaleString() : "0"; };
          const fmtPct = (v: unknown)=>{ const n=Number(v); return Number.isFinite(n)? `${Math.round(n*1000)/10}%` : "0%"; };
          const fmtPos = (v: unknown)=>{ const n=Number(v); return Number.isFinite(n)? (Math.round(n*10)/10).toLocaleString() : "0"; };
          const items: Array<[string, string]> = [["Clicks", fmtNum(ov.clicks)],["Impressions", fmtNum(ov.impressions)],["CTR", fmtPct(ov.ctr)],["Avg position", fmtPos(ov.position)]];
          return <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">{items.map(([label,val])=><div key={label} className="rounded-xl border p-3 bg-slate-50"><div className="text-xs text-slate-500">{label}</div><div className="text-xl font-semibold mt-1">{val}</div></div>)}</div>;
        })()}
      </section>

      <div className="grid xl:grid-cols-2 gap-6">
        <section className="card p-5">
          <div className="flex items-center justify-between mb-4"><h2 className="font-semibold">Optimization & closed-loop insights</h2><span className="text-xs text-slate-500">Learn → recommend → act (governed)</span></div>
          <div className="grid md:grid-cols-2 gap-3">
            {(opt?.recommendations||[]).slice(0,6).map((rec, i)=> (
              <div key={i} className="rounded-xl border p-3 bg-white"><div className="text-xs uppercase tracking-wide text-slate-500">{rec.type} · {rec.priority}</div><div className="text-sm mt-1">{rec.message}</div></div>
            ))}
            {(!opt?.recommendations || opt.recommendations.length===0) && <div className="text-sm text-slate-500">No recommendations yet. As campaigns, conversations, and orders flow in, NEXUS will surface ROI and ops insights to guide governed actions.</div>}
          </div>
        </section>
        <section className="card p-5">
          <div className="flex items-center justify-between mb-4"><h2 className="font-semibold">Recent trust trail</h2><Link href="/approvals" className="text-sm text-teal-700 hover:underline">View all</Link></div>
          <div className="space-y-2">
            {trail.length===0 && <div className="text-sm text-slate-500">No audited actions yet. Important actions and decisions will appear here.</div>}
            {trail.map((r)=> (
              <div key={r.id} className="flex items-center justify-between gap-3 rounded-xl border p-3 text-sm">
                <div className="min-w-0"><div className="font-medium truncate">{r.title}</div><div className="text-xs text-slate-500">{r.actionType} · {r.requestedBySource || '—'}</div></div>
                <span className={`badge ${r.status==='pending'?'bg-amber-100 text-amber-700':r.status==='executed'||r.status==='approved'?'bg-emerald-100 text-emerald-700':r.status==='rejected'?'bg-rose-100 text-rose-700':'bg-slate-100 text-slate-700'}`}>{r.status}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
