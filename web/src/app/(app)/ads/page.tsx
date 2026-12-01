"use client";
import { useEffect, useState } from "react";
import { api, formatMoney } from "@/lib/api";
import { Alert, EmptyState, LoadingState } from "@/components/ui";
import Image from "next/image";
import Link from 'next/link';

type Creative = { assetId?: string; type?: string; url?: string; name?: string; source?: string; headline?: string; primaryText?: string };
type AdAccount = { id: string; provider?: string; name?: string; externalId?: string; external_id?: string; currency?: string; status?: string };
type AssetItem = { id: string; kind?: string; url?: string; name?: string; mimeType?: string; source?: string };
type CampaignItem = { id: string; name?: string; status?: string };
type Connector = { provider: string; name: string; status?: string; liveSync?: boolean; requirements?: string[]; configurationUrl?: string };
type AdIntegrations = { connectors?: Connector[]; notes?: string[] };
type AdPlan = { id: string; name?: string; provider?: string; objective?: string; dailyBudgetCents?: number; status?: string; creatives?: Creative[]; metadata?: { campaignId?: string; externalAdId?: string }; externalCampaignId?: string; externalAdId?: string; externalAdSetId?: string };
type DrilldownEvent = { id?: string; eventType?: string; externalId?: string; occurredAt?: string; count?: number; valueCents?: number };
type DrilldownLead = { status?: string; count?: number };
type PlanInsights = {
  linkedCampaign?: { name?: string; status?: string } | null;
  externalIds?: { externalCampaignId?: string; externalAdId?: string; externalAdSetId?: string };
  conversionDrilldown?: { eventBreakdown?: DrilldownEvent[]; leadsByStatus?: DrilldownLead[]; recentEvents?: DrilldownEvent[] };
  recommendations?: string[];
};

function getErrorMessage(e: unknown, fallback: string) {
  if (e && typeof e === "object") {
    const err = e as { message?: string; data?: { error?: string } };
    return err.data?.error || err.message || fallback;
  }
  return fallback;
}

export default function AdsPage() {
  const [plans, setPlans] = useState<AdPlan[]>([]);
  const [accounts, setAccounts] = useState<AdAccount[]>([]);
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [integrations, setIntegrations] = useState<AdIntegrations | null>(null);
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("OUTCOME_LEADS");
  const [budget, setBudget] = useState("2000");
  const [accountId, setAccountId] = useState("");
  const [linkCampaignId, setLinkCampaignId] = useState("");
  const [externalAdId, setExternalAdId] = useState("");
  const [creatives, setCreatives] = useState<Creative[]>([]);
  const [linkUrl, setLinkUrl] = useState("");
  const [headline, setHeadline] = useState("");
  const [primaryText, setPrimaryText] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [accMsg, setAccMsg] = useState<string | null>(null);
  const [accErr, setAccErr] = useState<string | null>(null);
  const [newAcc, setNewAcc] = useState({ provider: "meta", externalId: "", name: "", currency: "USD" });
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [insightsByPlan, setInsightsByPlan] = useState<Record<string, PlanInsights>>({});
  const [insightsLoading, setInsightsLoading] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    const failures: string[] = [];
    try { const r = await api<{ plans?: AdPlan[] }>("/ads/plans"); setPlans(r.plans ?? []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load ad plans")); }
    try { const r = await api<{ accounts?: AdAccount[] }>("/ads/accounts"); setAccounts(r.accounts ?? []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load ad accounts")); }
    try { const r = await api<{ items?: AssetItem[] }>("/assets?limit=60"); setAssets(r.items ?? []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load assets")); }
    try { const r = await api<{ campaigns?: CampaignItem[]; items?: CampaignItem[] }>("/campaigns?limit=100"); setCampaigns(r.campaigns ?? r.items ?? []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load campaigns")); }
    try { const r = await api<AdIntegrations>("/ads/integrations"); setIntegrations(r); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load ad integrations")); }
    if (failures.length) setErr(failures.join(" "));
    setLoading(false);
  };
  useEffect(() => { load(); }, []);

  const addAssetCreative = (a: AssetItem) => {
    if (creatives.some(c => c.assetId === a.id)) return;
    setCreatives(cs => [...cs, { assetId: a.id, type: a.kind || "file", url: a.url, name: a.name, source: "library", headline: headline || undefined, primaryText: primaryText || undefined }]);
  };
  const addLinkCreative = () => {
    const u = linkUrl.trim();
    if (!u) return;
    if (!/^https?:\/\//i.test(u)) { setErr("Creative link must start with http(s)://"); return; }
    const type = /\.(mp4|webm|mov)(\?|$)/i.test(u) ? "video" : /\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(u) ? "image" : "file";
    setCreatives(cs => [...cs, { type, url: u, source: "url", headline: headline || undefined, primaryText: primaryText || undefined }]);
    setLinkUrl("");
  };
  const removeCreative = (i: number) => setCreatives(cs => cs.filter((_, idx) => idx !== i));

  const createAccount = async () => {
    setAccErr(null); setAccMsg(null);
    if (!newAcc.externalId.trim()) { setAccErr("External ad account ID is required."); return; }
    try {
      await api("/ads/accounts", { method: "POST", body: JSON.stringify({ provider: newAcc.provider, externalId: newAcc.externalId.trim(), name: newAcc.name || undefined, currency: newAcc.currency || undefined }) });
      setAccMsg("Ad account linked/saved. Live delivery, spend sync, and management require provider API access and OAuth configured on the server (see connectors below).");
      setNewAcc({ provider: "meta", externalId: "", name: "", currency: "USD" });
      await load();
    } catch (e: unknown) { setAccErr(getErrorMessage(e, "Failed to save ad account")); }
  };

  const create = async () => {
    if (!name.trim()) { setErr("Plan name is required."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const provider = (accounts.find(a => a.id === accountId)?.provider) || "meta";
      const metadata: { campaignId?: string; externalAdId?: string } = {};
      if (linkCampaignId) metadata.campaignId = linkCampaignId;
      if (externalAdId.trim()) metadata.externalAdId = externalAdId.trim();
      await api("/ads/plans", { method: "POST", body: JSON.stringify({ name: name.trim(), provider, objective, dailyBudgetCents: Number(budget) || 0, adAccountId: accountId || null, creatives, metadata }) });
      setMsg("Ad plan draft created" + (creatives.length ? ` with ${creatives.length} creative(s).` : ".") + (linkCampaignId ? " Linked to internal campaign for conversion drilldown." : "") + " Actions remain approval-gated; live delivery depends on connected provider APIs.");
      setName(""); setCreatives([]); setHeadline(""); setPrimaryText(""); setLinkCampaignId(""); setExternalAdId("");
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to create ad plan")); }
    finally { setBusy(false); }
  };

  const loadInsights = async (planId: string) => {
    setInsightsLoading(planId);
    try {
      const r = await api<PlanInsights>(`/ads/plans/${planId}/insights`);
      setInsightsByPlan(prev => ({ ...prev, [planId]: r }));
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to load insights")); }
    finally { setInsightsLoading(null); }
  };

  const act = async (id: string, action: string) => {
    setErr(null); setMsg(null);
    try {
      const r = await api<{ executed?: boolean }>(`/ads/plans/${id}/actions`, { method: "POST", body: JSON.stringify({ action }) });
      setMsg(r.executed ? `Action ${action} executed (scaffold/log)` : "Approval requested for ad action (review in Approvals)");
      void load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Ad action failed")); }
  };

  const sync = async (provider?: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api<{ message?: string }>("/ads/sync", { method: "POST", body: JSON.stringify(provider ? { provider } : {}) });
      setMsg(r.message || "Sync requested.");
    } catch (e: unknown) { setErr(getErrorMessage(e, "Sync failed")); }
    finally { setBusy(false); }
  };

  const thumb = (c: Creative, i: number) => (
    <div key={i} className="relative w-16 h-16 rounded-lg border bg-slate-100 overflow-hidden flex items-center justify-center" title={c?.name || c?.headline || c?.type || "creative"}>
      {c?.type === "image" || (typeof c?.url === "string" && /^data:image/.test(c.url)) ? <Image src={c.url || ""} alt={c.name || "creative"} fill unoptimized className="object-cover" /> :
       c?.type === "video" ? <video src={c.url} className="w-full h-full object-cover" /> :
       <span className="text-[10px] text-slate-500 px-1 text-center break-all">{c?.type || "file"}</span>}
    </div>
  );

  return (
    <div className="space-y-6">
      <Link href="/ads/configuration" className="btn-secondary inline-flex">Connect analytics & ad accounts</Link>
      <div><h1 className="text-2xl font-semibold">Ads (Meta & Google, governed)</h1><p className="text-sm text-slate-500 mt-1">Create and manage ad plans with your own creatives (BYO from Content) or AI-generated assets. Connect Meta Ads Manager / Google Ads accounts, prepare campaigns, and control spend with approvals. Live API sync/delivery requires provider OAuth/credentials configured on the server.</p></div>
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert variant="error" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
      {loading && <LoadingState label="Loading ads..." />}

      {integrations?.connectors && (
        <section className="card p-5">
          <div className="flex items-center justify-between gap-3 mb-3"><h2 className="font-semibold">Ad platform connectors</h2><button className="btn-secondary text-xs" onClick={() => sync()} disabled={busy}>Sync all (scaffold)</button></div>
          <p className="text-sm text-slate-500 mb-4">Priority integrations: <b>Meta Ads Manager</b> and <b>Google Ads</b>. Link accounts now and prepare plans/creatives; enable live sync and delivery by configuring provider APIs and OAuth in your environment.</p>
          <div className="grid md:grid-cols-3 gap-3">
            {(integrations.connectors ?? []).map((c) => (
              <div key={c.provider} className="border rounded-xl p-4 space-y-2">
                <div className="flex items-center justify-between gap-2"><div className="font-medium">{c.name}</div><span className={`badge ${c.status === 'read_access_verified' ? 'bg-emerald-100 text-emerald-700' : c.status === 'saved_unverified' ? 'bg-amber-100 text-amber-700' : c.status === 'check_failed' ? 'bg-rose-100 text-rose-700' : 'bg-slate-100 text-slate-700'}`}>{c.status === 'read_access_verified' ? 'connected & checked' : c.status === 'saved_unverified' ? 'saved' : c.status === 'check_failed' ? 'needs attention' : c.status === 'account_linked' ? 'account ID saved' : 'not connected'}</span></div>
                <div className="text-xs text-slate-600"><span className="font-medium">Automatic sync:</span> {c.liveSync ? 'on' : 'not set up yet'}</div>
                <div className="text-xs text-slate-600"><span className="font-medium">Requirements:</span>
                  <ul className="list-disc pl-4 mt-1 space-y-0.5">{(c.requirements ?? []).map((r, i) => <li key={i}>{r}</li>)}</ul>
                </div>
                <button className="btn-secondary text-xs w-full" onClick={() => sync(c.provider)} disabled={busy}>Sync {c.provider} (scaffold)</button>
                {c.configurationUrl && <Link className="block text-xs text-teal-700 underline" href={c.configurationUrl}>Open connection setup</Link>}
              </div>
            ))}
          </div>
          {Array.isArray(integrations.notes) && <ul className="mt-3 text-xs text-slate-500 list-disc pl-5 space-y-1">{integrations.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
        </section>
      )}

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="card p-5 space-y-3">
          <h2 className="font-semibold">Connect ad account</h2>
          <p className="text-sm text-slate-500">Register/link your ad account ID. Live sync/spend requires provider API access and OAuth configured on the backend.</p>
          {accMsg && <Alert variant="success" dismissible onDismiss={() => setAccMsg(null)}>{accMsg}</Alert>}
          {accErr && <Alert variant="error" dismissible onDismiss={() => setAccErr(null)}>{accErr}</Alert>}
          <div className="grid sm:grid-cols-2 gap-3">
            <div><label className="label">Provider</label><select className="input" value={newAcc.provider} onChange={e => setNewAcc({ ...newAcc, provider: e.target.value })}><option value="meta">Meta (Facebook/Instagram)</option><option value="google">Google Ads</option><option value="tiktok">TikTok</option><option value="other">Other</option></select></div>
            <div><label className="label">External ad account ID</label><input className="input" value={newAcc.externalId} onChange={e => setNewAcc({ ...newAcc, externalId: e.target.value })} placeholder="e.g. act_123 / 123-456-7890" /></div>
            <div><label className="label">Name (optional)</label><input className="input" value={newAcc.name} onChange={e => setNewAcc({ ...newAcc, name: e.target.value })} /></div>
            <div><label className="label">Currency</label><input className="input" value={newAcc.currency} onChange={e => setNewAcc({ ...newAcc, currency: e.target.value })} /></div>
          </div>
          <button className="btn-secondary" onClick={createAccount}>Save ad account</button>
          <div className="overflow-auto border rounded-xl">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Provider</th><th>Name</th><th>External ID</th><th>Status</th></tr></thead><tbody>
              {accounts.map((a) => (<tr key={a.id} className="border-t"><td className="p-3 font-medium">{a.provider}</td><td>{a.name || "-"}</td><td className="font-mono text-xs">{a.externalId || a.external_id}</td><td><span className="badge bg-slate-100 text-slate-700">{a.status || "active"}</span></td></tr>))}
              {accounts.length === 0 && <tr><td colSpan={4} className="p-2"><EmptyState title="No ad accounts connected" description="Save an ad account above to start planning." className="py-6" /></td></tr>}
            </tbody></table>
          </div>
        </section>

        <section className="card p-5 space-y-4">
          <h2 className="font-semibold">New ad plan</h2>
          <div><label className="label">Ad account (optional)</label><select className="input" value={accountId} onChange={e => setAccountId(e.target.value)}><option value="">None / draft</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name || a.externalId || a.external_id} ({a.provider})</option>)}</select></div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div><label className="label">Name</label><input className={`input ${err && !name.trim() ? "border-red-500 bg-red-50" : ""}`} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. London leads - plumbing" /></div>
            <div><label className="label">Objective</label><select className="input" value={objective} onChange={e => setObjective(e.target.value)}><option value="OUTCOME_LEADS">Leads</option><option value="OUTCOME_SALES">Sales</option><option value="OUTCOME_TRAFFIC">Traffic</option><option value="OUTCOME_ENGAGEMENT">Engagement</option><option value="OUTCOME_AWARENESS">Awareness</option></select></div>
          </div>
          <div><label className="label">Daily budget (cents)</label><input className="input" type="number" min="0" value={budget} onChange={e => setBudget(e.target.value)} /></div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div><label className="label">Link internal campaign (optional)</label><select className="input" value={linkCampaignId} onChange={e => setLinkCampaignId(e.target.value)}><option value="">None</option>{campaigns.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.status})</option>)}</select><div className="text-xs text-slate-500 mt-1">Links tracked conversions/leads to this ad plan for in-platform drilldown.</div></div>
            <div><label className="label">External ad/ad set ID (optional)</label><input className="input" value={externalAdId} onChange={e => setExternalAdId(e.target.value)} placeholder="Provider ad/ad set ID for reconciliation" /></div>
          </div>

          <div className="border rounded-xl p-3 bg-slate-50/60 space-y-3">
            <div className="flex items-center justify-between"><div className="font-medium text-sm">Creatives (use your own content)</div><span className="text-xs text-slate-500">{creatives.length} selected</span></div>
            <p className="text-xs text-slate-500">Pick from your library (uploaded/linked in Content) or add a link. Optional headline/text can be attached to new creatives you add below.</p>
            {creatives.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {creatives.map((c, i) => (
                  <div key={i} className="relative">
                    {thumb(c, i)}
                    <button type="button" className="absolute -top-1 -right-1 bg-white border rounded-full w-5 h-5 text-xs leading-none flex items-center justify-center" onClick={() => removeCreative(i)} title="Remove">x</button>
                  </div>
                ))}
              </div>
            )}
            <div className="grid sm:grid-cols-2 gap-2">
              <input className="input" value={headline} onChange={e => setHeadline(e.target.value)} placeholder="Headline (optional, for new adds)" />
              <input className="input" value={primaryText} onChange={e => setPrimaryText(e.target.value)} placeholder="Primary text (optional, for new adds)" />
            </div>
            <div className="flex flex-wrap gap-2">
              <input className="input flex-1" value={linkUrl} onChange={e => setLinkUrl(e.target.value)} placeholder="Add creative by link (https://...)" />
              <button type="button" className="btn-secondary" onClick={addLinkCreative}>Add link</button>
            </div>
            {assets.length > 0 ? (
              <div>
                <div className="text-xs font-medium text-slate-600 mb-2">Pick from your library</div>
                <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 max-h-40 overflow-auto pr-1">
                  {assets.map((a) => (
                    <button key={a.id} type="button" onClick={() => addAssetCreative(a)} className={`relative rounded-lg border overflow-hidden aspect-square bg-white hover:ring-2 hover:ring-blue-400 ${creatives.some(c => c.assetId === a.id) ? "ring-2 ring-blue-500" : ""}`} title={a.name || a.kind}>
                      {a.kind === 'image' ? <Image src={a.url || ""} alt={a.name || "asset"} fill unoptimized className="object-cover" /> : a.kind === 'video' ? <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-600 bg-slate-100">video</div> : <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-600 bg-slate-100">{a.kind || "file"}</div>}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-500">No library assets yet. Upload or link your content in <a href="/content" className="text-blue-600 underline">Content</a>, then reuse it here (no AI required).</div>
            )}
          </div>

          <button className="btn-primary w-full" onClick={create} disabled={busy}>{busy ? "Creating..." : "Create draft plan"}</button>
          <div className="text-xs text-slate-500">Drafting is allowed. Launch, pause, and budget changes are approval-gated by policy and spend thresholds.</div>
        </section>
      </div>

      <section className="card p-5">
        <h2 className="font-semibold mb-4">Ad plans</h2>
        <div className="space-y-3">
          {plans.map((p) => {
            const pcs: Creative[] = Array.isArray(p.creatives) ? p.creatives : [];
            const ins = insightsByPlan[p.id];
            const drill = ins?.conversionDrilldown;
            return (<div key={p.id} className="border rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div><div className="font-medium">{p.name}</div><div className="text-xs text-slate-500">{p.provider} • {p.objective || "objective n/a"} • daily {p.dailyBudgetCents ?? "-"}c{pcs.length ? ` • ${pcs.length} creative(s)` : ""}{p.metadata?.campaignId ? " • linked campaign" : ""}{p.externalCampaignId || p.metadata?.externalAdId ? ` • ext ${p.externalCampaignId || p.metadata?.externalAdId}` : ""}</div></div>
                <span className={`badge ${p.status === "active" ? "bg-emerald-100 text-emerald-700" : p.status === "pending_approval" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{p.status}</span>
              </div>
              {pcs.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2 items-center">{pcs.slice(0, 6).map((c, i) => thumb(c, i))}{pcs.length > 6 && <span className="text-xs text-slate-500">+{pcs.length - 6} more</span>}</div>
                  {(pcs[0]?.headline || pcs[0]?.primaryText) && <div className="text-xs text-slate-600"><span className="font-medium">Sample copy:</span> {pcs[0].headline ? <span>{pcs[0].headline}</span> : null}{pcs[0].headline && pcs[0].primaryText ? " - " : ""}{pcs[0].primaryText ? <span>{pcs[0].primaryText}</span> : null}</div>}
                </div>
              )}
              <div className="flex flex-wrap gap-2"><button className="btn-primary text-xs" onClick={() => act(p.id, "launch")}>Launch</button><button className="btn-secondary text-xs" onClick={() => act(p.id, "pause")}>Pause</button><button className="btn-secondary text-xs" onClick={() => act(p.id, "update_budget")}>Request budget change</button><button className="btn-secondary text-xs" onClick={() => loadInsights(p.id)} disabled={insightsLoading === p.id}>{insightsLoading === p.id ? "Loading..." : "View insights & conversions"}</button></div>
              {ins && (
                <div className="rounded-lg border bg-slate-50 p-3 text-sm space-y-2">
                  <div className="font-medium">Insights (in-platform tracked data)</div>
                  {ins.linkedCampaign ? <div className="text-xs text-slate-600">Linked campaign: <b>{ins.linkedCampaign.name}</b> ({ins.linkedCampaign.status})</div> : <div className="text-xs text-slate-600">No linked internal campaign. Set metadata.campaignId when creating/linking a plan to enable conversion drilldown.</div>}
                  {(ins.externalIds?.externalCampaignId || ins.externalIds?.externalAdId || ins.externalIds?.externalAdSetId) && <div className="text-xs text-slate-600">External IDs: campaign {ins.externalIds.externalCampaignId || "-"} • ad {ins.externalIds.externalAdId || "-"} • ad set {ins.externalIds.externalAdSetId || "-"}</div>}
                  {drill && (
                    <div className="space-y-2">
                      <div className="text-xs"><b>Event breakdown:</b> {(drill.eventBreakdown || []).length ? (drill.eventBreakdown || []).map((e) => `${e.eventType}: ${e.count}${e.valueCents ? ` (${formatMoney(Number(e.valueCents), "USD")})` : ""}`).join(" • ") : "No tracked events yet"}</div>
                      <div className="text-xs"><b>Leads by status:</b> {(drill.leadsByStatus || []).length ? (drill.leadsByStatus || []).map((l) => `${l.status}: ${l.count}`).join(" • ") : "No leads yet"}</div>
                      {(drill.recentEvents || []).length > 0 && (
                        <div className="overflow-auto border rounded bg-white"><table className="w-full text-xs"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Event</th><th>External ID</th><th>When</th></tr></thead><tbody>{(drill.recentEvents ?? []).slice(0,8).map((e, i) => <tr key={e.id || i} className="border-t"><td className="p-2">{e.eventType}</td><td className="font-mono">{e.externalId || "-"}</td><td>{e.occurredAt ? new Date(e.occurredAt).toLocaleString() : "-"}</td></tr>)}</tbody></table></div>
                      )}
                    </div>
                  )}
                  {Array.isArray(ins.recommendations) && <ul className="text-xs text-slate-500 list-disc pl-4 space-y-0.5">{ins.recommendations.map((r, i) => <li key={i}>{r}</li>)}</ul>}
                </div>
              )}
            </div>);
          })}
          {plans.length === 0 && !loading && <EmptyState title="No ad plans yet" description="Create a draft and attach your own creatives from the library." className="py-8" />}
        </div>
      </section>
    </div>
  );
}
