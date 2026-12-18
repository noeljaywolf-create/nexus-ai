"use client";
import { useEffect, useState } from "react";
import { api, formatMoney } from "@/lib/api";
import { Alert, EmptyState, LoadingState } from "@/components/ui";
import Image from "next/image";
import Link from 'next/link';

type Creative = { assetId?: string; type?: string; url?: string; name?: string; source?: string; headline?: string; primaryText?: string };
type AdAccount = { id: string; provider?: string; name?: string; externalId?: string; external_id?: string; currency?: string; status?: string; spendCapCents?: number };
type WaAccount = { id: string; displayPhone?: string; display_phone?: string; status?: string; verifiedAt?: string };
type MetaControls = {serverAvailable:boolean; workspaceEnabled:boolean; publishingAuthorized:boolean; selectedAccountId:string|null; activationAvailable:boolean; blockers:string[]};
type Publication = {planId:string; status:string; campaignId:string|null; adSetId:string|null; creativeId:string|null; adId:string|null; inFlightStage:string|null; approvalRequestId:string};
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
  const [waAccounts,setWaAccounts]=useState<WaAccount[]>([]);
  const [metaControls,setMetaControls]=useState<MetaControls|null>(null);
  const [publications,setPublications]=useState<Publication[]>([]);
  const [metaBusy,setMetaBusy]=useState(false);
  const [metaError,setMetaError]=useState<string|null>(null);
  const [metaMessage,setMetaMessage]=useState<string|null>(null);
  const [editingPlan,setEditingPlan]=useState<string|null>(null);
  const [metaPreview,setMetaPreview]=useState<string|null>(null);
  const [spec,setSpec]=useState({destination:'website',pageId:'',imageHash:'',headline:'',primaryText:'',countries:'',lifetimeBudgetCents:'',startAt:'',endAt:'',landingUrl:'',whatsappAccountId:''});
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
  const [newAcc, setNewAcc] = useState({ provider: "meta", externalId: "", name: "", currency: "USD", spendCapCents:"" });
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
    try {const r=await api<{accounts?:WaAccount[]}>("/whatsapp/accounts");setWaAccounts(r.accounts??[]);} catch(e:unknown){failures.push(getErrorMessage(e,"Failed to load WhatsApp destinations"));}
    try {const r=await api<MetaControls>("/ads/meta/publishing-controls");setMetaControls(r);} catch(e:unknown){failures.push(getErrorMessage(e,"Failed to load Meta publishing controls"));}
    try {const r=await api<{publications:Publication[]}>("/ads/meta/publications");setPublications(r.publications??[]);} catch(e:unknown){failures.push(getErrorMessage(e,"Failed to load Meta provider receipts"));}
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
       await api("/ads/accounts", { method: "POST", body: JSON.stringify({ provider: newAcc.provider, externalId: newAcc.externalId.trim(), name: newAcc.name || undefined, currency: newAcc.currency || undefined, ...(newAcc.spendCapCents ? {spendCapCents:Number(newAcc.spendCapCents)} : {}) }) });
      setAccMsg("Ad account linked/saved. Live delivery, spend sync, and management require provider API access and OAuth configured on the server (see connectors below).");
       setNewAcc({ provider: "meta", externalId: "", name: "", currency: "USD", spendCapCents:"" });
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

  const sync = async (provider?: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api<{ message?: string }>("/ads/sync", { method: "POST", body: JSON.stringify(provider ? { provider } : {}) });
      setMsg(r.message || "Sync requested.");
    } catch (e: unknown) { setErr(getErrorMessage(e, "Sync failed")); }
    finally { setBusy(false); }
  };

  const runMeta = async (task:()=>Promise<string>)=>{
    setMetaBusy(true);setMetaError(null);setMetaMessage(null);
    try {const message=await task();setMetaMessage(message);await load();}
    catch(e:unknown){setMetaError(getErrorMessage(e,"Meta action failed; no success assumed"));}
    finally{setMetaBusy(false);}
  };
  const connectPublisher=async()=>{
    setMetaBusy(true);setMetaError(null);
    try {const r=await api<{url:string}>("/ads/oauth/meta/publish/start");window.location.assign(r.url);}
    catch(e:unknown){setMetaError(getErrorMessage(e,"Could not start Meta publishing authorization"));setMetaBusy(false);}
  };
  const metaSpec=()=>{
    const common={pageId:spec.pageId.trim(),imageHash:spec.imageHash.trim(),headline:spec.headline.trim(),primaryText:spec.primaryText.trim(),countries:spec.countries.split(',').map(s=>s.trim().toUpperCase()).filter(Boolean),lifetimeBudgetCents:Number(spec.lifetimeBudgetCents),startAt:new Date(spec.startAt).toISOString(),endAt:new Date(spec.endAt).toISOString()};
    return spec.destination==='website'?{...common,destination:'website',landingUrl:spec.landingUrl.trim()}:{...common,destination:'whatsapp',whatsappAccountId:spec.whatsappAccountId};
  };
  const prepareMeta=(planId:string,requestApproval:boolean)=>runMeta(async()=>{
    let payload:ReturnType<typeof metaSpec>;
    try {payload=metaSpec();}catch{throw new Error('Enter valid start and end dates before continuing.');}
    if(requestApproval && metaPreview!==planId) throw new Error('Preview this exact plan first; previews never call Meta.');
    const url=`/ads/plans/${planId}/meta/${requestApproval?'request-paused-creation':'preview'}`;
    const r=await api<{message?:string;approval?:{id:string}}>(url,{method:'POST',body:JSON.stringify(payload)});
    if(!requestApproval){setMetaPreview(planId);return r.message||'Local validation passed. No Meta request made.';}
    setMetaPreview(null);
    return `PAUSED ad creation approval ${r.approval?.id||''} requested. Nothing was created in Meta. An authorized second person must review and execute it in Approvals.`;
  });

  const thumb = (c: Creative, i: number) => (
    <div key={i} className="relative w-16 h-16 rounded-lg border bg-slate-100 overflow-hidden flex items-center justify-center" style={{ width: 64, height: 64, flexShrink: 0 }} title={c?.name || c?.headline || c?.type || "creative"}>
      {c?.type === "image" || (typeof c?.url === "string" && /^data:image/.test(c.url)) ? <Image src={c.url || ""} alt={c.name || "creative"} width={64} height={64} unoptimized className="object-cover" style={{ width: 64, height: 64, objectFit: "cover" }} /> :
       c?.type === "video" ? <video src={c.url} className="w-full h-full object-cover" /> :
       <span className="text-[10px] text-slate-500 px-1 text-center break-all">{c?.type || "file"}</span>}
    </div>
  );

  return (
    <div className="space-y-6">
      <Link href="/ads/configuration" className="btn-secondary inline-flex">Connect analytics & ad accounts</Link>
       <div><h1 className="text-2xl font-semibold">Ads (Meta & Google, governed)</h1><p className="text-sm text-slate-600 mt-1">Create local drafts and, when authorized, request real PAUSED Meta ad objects. Only provider receipts confirm creation. Activation, delivery, and spend are separate and not available here.</p></div>
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert variant="error" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
      {loading && <LoadingState label="Loading ads..." />}
      <section className="card p-5 space-y-3 border-amber-200" aria-label="Meta publishing controls">
        <h2 className="font-semibold">Meta publishing controls</h2>
        {metaError && <Alert variant="error" title="Meta action not completed" dismissible onDismiss={()=>setMetaError(null)}>{metaError}</Alert>}
        {metaMessage && <Alert variant="success" dismissible onDismiss={()=>setMetaMessage(null)}>{metaMessage}</Alert>}
        <p className="text-sm text-slate-700">Server: <b>{metaControls?.serverAvailable?'PAUSED creation available':'not enabled'}</b> · Workspace: <b>{metaControls?.workspaceEnabled?'PAUSED creation on':'off'}</b> · Publishing authorization: <b>{metaControls?.publishingAuthorized?'valid':'missing or expired'}</b>. Activation/spend: <b>not available</b>.</p>
        {metaControls?.blockers?.length ? <ul className="list-disc pl-5 text-sm text-amber-900 space-y-1">{metaControls.blockers.map((b,i)=><li key={i}>{b}</li>)}</ul>:null}
        <div className="flex flex-wrap gap-2">
          <Link className="btn-secondary" href="/ads/configuration">Select Meta ad account</Link>
          <button className="btn-secondary" type="button" onClick={connectPublisher} disabled={metaBusy}>Authorize Meta publishing permissions</button>
          <button className={metaControls?.workspaceEnabled?'btn-secondary':'btn-primary'} type="button" disabled={metaBusy || !metaControls} onClick={()=>runMeta(async()=>{
            const r=await api<{message:string}>("/ads/meta/publishing-controls",{method:'PUT',body:JSON.stringify({enabled:!metaControls?.workspaceEnabled})});return r.message;
          })}>{metaBusy?'Working…':metaControls?.workspaceEnabled?'Turn off Meta publishing':'Enable Meta publishing (PAUSED only)'}</button>
        </div>
        <p className="text-xs text-slate-600">Authorization and the workspace switch do not approve any plan or spend. A second authorized person must approve each scoped creation request.</p>
      </section>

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
                {c.configurationUrl && <Link className="block text-xs text-emerald-700 underline" href={c.configurationUrl}>Open connection setup</Link>}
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
             <div><label className="label">Maximum lifetime spend per plan (cents)</label><input className="input" type="number" min="1" value={newAcc.spendCapCents} onChange={e=>setNewAcc({...newAcc,spendCapCents:e.target.value})} placeholder="Required for Meta PAUSED creation" /></div>
          </div>
          <button className="btn-secondary" onClick={createAccount}>Save ad account</button>
          <div className="overflow-auto border rounded-xl">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Provider</th><th>Name</th><th>External ID</th><th>Status</th></tr></thead><tbody>
               {accounts.map((a) => (<tr key={a.id} className="border-t"><td className="p-3 font-medium">{a.provider}</td><td>{a.name || "-"}</td><td className="font-mono text-xs">{a.externalId || a.external_id}</td><td><span className="badge bg-slate-100 text-slate-700">Saved locally — provider access not implied</span></td></tr>))}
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
                     <button key={a.id} type="button" onClick={() => addAssetCreative(a)} className={`relative rounded-lg border overflow-hidden aspect-square bg-white hover:ring-2 hover:ring-emerald-400 ${creatives.some(c => c.assetId === a.id) ? "ring-2 ring-emerald-500" : ""}`} style={{ width: 72, maxWidth: "100%", height: 72, overflow: "hidden" }} title={a.name || a.kind}>
                       {a.kind === 'image' ? <Image src={a.url || ""} alt={a.name || "asset"} width={72} height={72} unoptimized className="object-cover" style={{ width: "100%", height: 72, objectFit: "cover" }} /> : a.kind === 'video' ? <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-600 bg-slate-100">video</div> : <div className="w-full h-full flex items-center justify-center text-[10px] text-slate-600 bg-slate-100">{a.kind || "file"}</div>}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="text-xs text-slate-500">No library assets yet. Upload or link your content in <a href="/content" className="text-emerald-600 underline">Content</a>, then reuse it here (no AI required).</div>
            )}
          </div>

          <button className="btn-primary w-full" onClick={create} disabled={busy}>{busy ? "Creating..." : "Create draft plan"}</button>
           <div className="text-xs text-amber-800">This saves a local draft only. Use the separate Meta workflow below for scoped PAUSED creation; activation and budget changes remain unavailable.</div>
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
                  <span className="badge bg-amber-100 text-amber-700">{publications.find(r=>r.planId===p.id)?.status==='paused_verified'?'PAUSED in Meta (verified)':p.externalCampaignId?.startsWith("log_") ? "Recorded only — not published" : `Local ${p.status} — not verified as published`}</span>
              </div>
              {pcs.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2 items-center">{pcs.slice(0, 6).map((c, i) => thumb(c, i))}{pcs.length > 6 && <span className="text-xs text-slate-500">+{pcs.length - 6} more</span>}</div>
                  {(pcs[0]?.headline || pcs[0]?.primaryText) && <div className="text-xs text-slate-600"><span className="font-medium">Sample copy:</span> {pcs[0].headline ? <span>{pcs[0].headline}</span> : null}{pcs[0].headline && pcs[0].primaryText ? " - " : ""}{pcs[0].primaryText ? <span>{pcs[0].primaryText}</span> : null}</div>}
                </div>
              )}
               <div className="flex flex-wrap gap-2"><button className="btn-secondary text-xs" onClick={() => loadInsights(p.id)} disabled={insightsLoading === p.id}>{insightsLoading === p.id ? "Loading..." : "View insights & conversions"}</button>{p.provider==='meta' && p.status==='draft' && !publications.some(r=>r.planId===p.id)?<button type="button" className="btn-secondary text-xs" onClick={()=>{setEditingPlan(editingPlan===p.id?null:p.id);setMetaPreview(null);}}>Prepare Meta ad</button>:null}<span className="text-xs text-amber-800 self-center">Activation/spend are not enabled.</span></div>
               {publications.find(r=>r.planId===p.id) && <div className="rounded-lg border bg-slate-50 p-3 text-xs text-slate-700">Provider creation: <b>{publications.find(r=>r.planId===p.id)?.status}</b> · Campaign {publications.find(r=>r.planId===p.id)?.campaignId||'—'} · Ad set {publications.find(r=>r.planId===p.id)?.adSetId||'—'} · Creative {publications.find(r=>r.planId===p.id)?.creativeId||'—'} · Ad {publications.find(r=>r.planId===p.id)?.adId||'—'}. {publications.find(r=>r.planId===p.id)?.status==='unknown'?'Outcome uncertain: reconcile in Ads Manager. Do not retry.':''}</div>}
               {editingPlan===p.id && <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
                 <h3 className="font-medium">Scoped Meta PAUSED ad specification</h3>
                 <p className="text-xs text-slate-700">Use a Meta-uploaded image hash and Page linked to this account. This form does not upload a local Content asset. Preview is local; the approval execution is the only provider creation step.</p>
                 <div className="grid sm:grid-cols-2 gap-3">
                   <div><label className="label">Destination</label><select className="input" value={spec.destination} onChange={e=>{setSpec({...spec,destination:e.target.value});setMetaPreview(null);}}><option value="website">Website traffic</option><option value="whatsapp">Click-to-WhatsApp</option></select></div>
                   <div><label className="label">Meta Page ID</label><input className="input" value={spec.pageId} onChange={e=>{setSpec({...spec,pageId:e.target.value});setMetaPreview(null);}} /></div>
                   <div><label className="label">Image hash (already uploaded in Meta)</label><input className="input" value={spec.imageHash} onChange={e=>{setSpec({...spec,imageHash:e.target.value});setMetaPreview(null);}} /></div>
                   <div><label className="label">Headline</label><input className="input" value={spec.headline} onChange={e=>{setSpec({...spec,headline:e.target.value});setMetaPreview(null);}} /></div>
                   <div className="sm:col-span-2"><label className="label">Primary text</label><textarea className="input" value={spec.primaryText} onChange={e=>{setSpec({...spec,primaryText:e.target.value});setMetaPreview(null);}} /></div>
                   {spec.destination==='website'?<div className="sm:col-span-2"><label className="label">Public HTTPS landing page</label><input className="input" type="url" value={spec.landingUrl} onChange={e=>{setSpec({...spec,landingUrl:e.target.value});setMetaPreview(null);}} /></div>:<div className="sm:col-span-2"><label className="label">Verified workspace WhatsApp number</label><select className="input" value={spec.whatsappAccountId} onChange={e=>{setSpec({...spec,whatsappAccountId:e.target.value});setMetaPreview(null);}}><option value="">Select verified account</option>{waAccounts.filter(a=>a.verifiedAt && a.status==='active').map(a=><option key={a.id} value={a.id}>{a.displayPhone||a.display_phone||a.id}</option>)}</select></div>}
                   <div><label className="label">Target countries (ISO codes, comma-separated)</label><input className="input" value={spec.countries} onChange={e=>{setSpec({...spec,countries:e.target.value});setMetaPreview(null);}} placeholder="ZW, ZA" /></div>
                   <div><label className="label">USD lifetime budget (cents)</label><input className="input" type="number" min="1" value={spec.lifetimeBudgetCents} onChange={e=>{setSpec({...spec,lifetimeBudgetCents:e.target.value});setMetaPreview(null);}} /></div>
                   <div><label className="label">Start (at least one hour ahead)</label><input className="input" type="datetime-local" value={spec.startAt} onChange={e=>{setSpec({...spec,startAt:e.target.value});setMetaPreview(null);}} /></div>
                   <div><label className="label">End (25 hours–14 days after start)</label><input className="input" type="datetime-local" value={spec.endAt} onChange={e=>{setSpec({...spec,endAt:e.target.value});setMetaPreview(null);}} /></div>
                 </div>
                 <div className="flex flex-wrap gap-2"><button className="btn-secondary" type="button" disabled={metaBusy} onClick={()=>prepareMeta(p.id,false)}>Preview locally (no Meta call)</button><button className="btn-primary" type="button" disabled={metaBusy || metaPreview!==p.id} onClick={()=>prepareMeta(p.id,true)}>Request approval to create PAUSED ad</button></div>
                 <p className="text-xs text-slate-700">Approval must be reviewed by someone other than the requester. PAUSED creation is not activation or permission to spend.</p>
               </div>}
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
