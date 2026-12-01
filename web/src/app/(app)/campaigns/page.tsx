"use client";
import { useCallback, useEffect, useState } from "react";
import { api, formatMoney } from "@/lib/api";
import { Alert, EmptyState, LoadingState } from "@/components/ui";

type Campaign = { id: string; name?: string; status?: string; goal?: string | null; budgetCents?: number | null };
type CampaignPerformance = { id?: string; budgetCents?: number | null; roi?: { spendCents?: number; revenueCents?: number }; leads?: { total?: number }; totals?: { conversions?: number } };
type CampaignsOverview = { summary?: unknown; ranking?: CampaignPerformance[]; [k: string]: unknown };
type CampaignsResponse = { campaigns?: Campaign[] };
type OverviewResponse = { overview?: CampaignsOverview; [k: string]: unknown };
type WaAccount = { id: string; displayPhone?: string | null; phoneNumberId?: string | null; status?: string | null };
type WaAccountsResponse = { accounts?: WaAccount[] };
type BroadcastPreview = { recipientCount?: number; skippedCount?: number; template?: { name?: string; languageCode?: string }; notes?: string[] };
type BroadcastResponse = { preview?: BroadcastPreview; result?: { preview?: BroadcastPreview; queued?: number }; executed?: boolean; approval?: { id?: string } };

function getErrorMessage(e: unknown, fallback = "Request failed") {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message?: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return fallback;
}

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [overview, setOverview] = useState<CampaignsOverview | null>(null);
  const [waAccounts, setWaAccounts] = useState<WaAccount[]>([]);
  const [form, setForm] = useState({ name: "", goal: "", budget: "" });
  const [bc, setBc] = useState({ campaignId: "", whatsappAccountId: "", templateName: "hello_world", languageCode: "en_US" });
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<BroadcastPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [c, o] = await Promise.all([api<CampaignsResponse>("/campaigns?limit=50"), api<OverviewResponse>("/campaigns/overview?days=30")]);
      const list = c.campaigns || [];
      setCampaigns(list);
      setOverview((o.overview || o) as CampaignsOverview);
      if (list[0]) setBc(b => b.campaignId ? b : { ...b, campaignId: list[0].id });
    } catch (e: unknown) { setErr(getErrorMessage(e)); }
    try {
      const w = await api<WaAccountsResponse>("/whatsapp/accounts");
      setWaAccounts(w.accounts || []);
    } catch (e: unknown) {
      setWaAccounts([]);
      setErr(prev => prev ?? getErrorMessage(e, "Could not load WhatsApp accounts. Broadcast setup may be incomplete."));
    }
    setLoading(false);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const create = async () => {
    if (!form.name.trim()) { setErr("Campaign name is required."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const body: { name: string; status: string; goal?: string; budgetCents?: number } = { name: form.name.trim(), status: "active" };
      if (form.goal.trim()) body.goal = form.goal.trim();
      if (form.budget.trim()) {
        const n = Number(form.budget);
        if (!Number.isFinite(n) || n < 0) { setErr("Budget must be a valid non-negative number."); setBusy(false); return; }
        body.budgetCents = Math.round(n * 100);
      }
      await api("/campaigns", { method: "POST", body: JSON.stringify(body) });
      setForm({ name: "", goal: "", budget: "" }); setMsg("Campaign created. AI and ad actions can be planned and tracked against this budget.");
      await load();
    }
    catch (e: unknown) { setErr(getErrorMessage(e)); }
    finally { setBusy(false); }
  };

  const broadcast = async (dryRun: boolean) => {
    if (!bc.campaignId) { setErr("Select a campaign."); return; }
    if (!bc.templateName.trim()) { setErr("Template name is required."); return; }
    if (waAccounts.length === 0) { setErr("No WhatsApp account connected. Connect an active WhatsApp account first (Settings/WhatsApp setup) before running a broadcast."); return; }
    setBusy(true); setErr(null); setMsg(null); setPreview(null);
    try {
      const body: { template: { name: string; languageCode: string }; dryRun: boolean; whatsappAccountId?: string } = { template: { name: bc.templateName.trim(), languageCode: bc.languageCode.trim() || "en_US" }, dryRun };
      if (bc.whatsappAccountId) body.whatsappAccountId = bc.whatsappAccountId;
      const res = await api<BroadcastResponse>(`/campaigns/${bc.campaignId}/broadcast`, { method: "POST", body: JSON.stringify(body) });
      const p = res.preview || res.result?.preview;
      if (p) setPreview(p);
      if (dryRun) setMsg(`Dry run complete: ${p?.recipientCount ?? 0} eligible recipient(s), ${p?.skippedCount ?? 0} skipped.`);
      else setMsg(res.executed ? `Broadcast queued (${res.result?.queued ?? 0} message(s)).` : `Approval requested (${res.approval?.id?.slice(0, 8) || "pending"}). Review it in Approvals.`);
    } catch (e: unknown) { setErr(getErrorMessage(e, "Broadcast request failed.")); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Campaigns, budgets & broadcasts</h1><p className="text-sm text-slate-500 mt-1">Set a campaign goal and budget, let AI plan and generate creatives/ads within it, and track spend, ROI, and outcomes — with approval gates for important actions.</p></div>
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert variant="error" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
      {loading && <LoadingState label="Loading campaigns..." />}
      <div className="grid lg:grid-cols-3 gap-6">
        <section className="card p-5 lg:col-span-2 space-y-4">
          <div className="rounded-xl border bg-blue-50/60 border-blue-200 p-3 text-sm text-slate-700">
            <span className="font-medium text-slate-900">Bring your own content:</span> Upload or link images/videos in <a href="/content" className="text-blue-700 underline">Content</a> and reuse them as ad creatives in <a href="/ads" className="text-blue-700 underline">Ads</a>. AI generation is optional.
          </div>
          <div>
            <h2 className="font-semibold mb-3">Create campaign (with budget)</h2>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2 items-end">
              <div className="lg:col-span-1"><label className="label">Name</label><input className={`input ${err === "Campaign name is required." && !form.name.trim() ? "border-red-500 bg-red-50" : ""}`} placeholder="Campaign name" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
              <div className="lg:col-span-1"><label className="label">Goal</label><input className="input" placeholder="e.g. 30 bookings, launch promo" value={form.goal} onChange={e => setForm({ ...form, goal: e.target.value })} /></div>
              <div><label className="label">Budget (USD)</label><input className="input" type="number" min="0" step="0.01" placeholder="e.g. 100.00" value={form.budget} onChange={e => setForm({ ...form, budget: e.target.value })} /></div>
              <button className="btn-primary" onClick={create} disabled={busy}>Create campaign</button>
            </div>
            <p className="text-xs text-slate-500 mt-2">AI content/media generation can be charged to a campaign (by passing campaign & estimated cost) and will be blocked if it would exceed the remaining budget. Ad spend and conversions are tracked against the campaign.</p>
          </div>
          <div>
            <h2 className="font-semibold mb-3">Campaigns</h2>
            <div className="overflow-auto">
              <table className="w-full text-sm"><thead className="text-left text-slate-500"><tr><th className="py-2">Name</th><th>Status</th><th>Budget</th><th>Spent</th><th>Remaining</th><th>Leads</th><th>Conv.</th><th>Revenue</th></tr></thead><tbody>
                {campaigns.map((c) => {
                  const perf = (overview?.ranking || []).find((r) => r.id === c.id);
                  const budget = c.budgetCents ?? perf?.budgetCents ?? null;
                  const spent = perf?.roi?.spendCents ?? 0;
                  const remaining = budget == null ? null : Math.max(0, budget - spent);
                  return (<tr key={c.id} className="border-t align-top"><td className="py-3 font-medium"><div>{c.name}</div>{c.goal && <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">Goal: {c.goal}</div>}</td><td><span className="badge bg-slate-100 text-slate-700">{c.status}</span></td><td>{budget == null ? "—" : formatMoney(budget)}</td><td>{formatMoney(spent)}</td><td className={remaining != null && budget != null && budget > 0 && remaining === 0 ? "text-amber-700 font-medium" : ""}>{remaining == null ? "—" : formatMoney(remaining)}</td><td>{perf?.leads?.total ?? "—"}</td><td>{perf?.totals?.conversions ?? "—"}</td><td>{formatMoney(perf?.roi?.revenueCents)}</td></tr>);
                })}
                {campaigns.length === 0 && !loading && <tr><td colSpan={8} className="py-2"><EmptyState title="No campaigns yet" description="Create one with a goal and budget to guide AI work." className="py-6" /></td></tr>}
              </tbody></table>
            </div>
          </div>
        </section>
        <section className="card p-5 space-y-4">
          <h2 className="font-semibold">WhatsApp broadcast</h2>
          <p className="text-sm text-slate-500">Sends approved templates to opted-in contacts (policy & approval gated).</p>
          {waAccounts.length === 0 && !loading && <Alert variant="warning">No active WhatsApp account found. Connect an account before running a broadcast.</Alert>}
          <div><label className="label">Campaign</label><select className="input" value={bc.campaignId} onChange={e => setBc({ ...bc, campaignId: e.target.value })}><option value="">Select campaign</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
          <div><label className="label">WhatsApp account</label><select className="input" value={bc.whatsappAccountId} onChange={e => setBc({ ...bc, whatsappAccountId: e.target.value })}><option value="">Auto (first active)</option>{waAccounts.map((a) => <option key={a.id} value={a.id}>{a.displayPhone || a.phoneNumberId || a.id} {a.status ? `(${a.status})` : ""}</option>)}</select></div>
          <div><label className="label">Template name</label><input className="input" value={bc.templateName} onChange={e => setBc({ ...bc, templateName: e.target.value })} /></div>
          <div><label className="label">Language</label><input className="input" value={bc.languageCode} onChange={e => setBc({ ...bc, languageCode: e.target.value })} /></div>
          <div className="flex gap-2"><button className="btn-secondary flex-1" onClick={() => broadcast(true)} disabled={busy}>{busy ? "Working…" : "Dry run"}</button><button className="btn-primary flex-1" onClick={() => broadcast(false)} disabled={busy}>{busy ? "Working…" : "Request/Send"}</button></div>
          {preview && (
            <div className="rounded-xl border bg-slate-50 p-3 text-sm space-y-1">
              <div className="font-medium text-slate-800">Preview</div>
              <div className="text-slate-600">Recipients: <b>{preview.recipientCount ?? 0}</b> · Skipped: <b>{preview.skippedCount ?? 0}</b></div>
              {preview.template && <div className="text-slate-600">Template: {preview.template.name} ({preview.template.languageCode})</div>}
              {Array.isArray(preview.notes) && <ul className="mt-1 list-disc pl-5 text-xs text-slate-500 space-y-1">{preview.notes.map((n: string, i: number) => <li key={i}>{n}</li>)}</ul>}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
