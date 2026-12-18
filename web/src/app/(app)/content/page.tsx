"use client";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { api } from "@/lib/api";
import { Alert, EmptyState, LoadingState } from "@/components/ui";

type MediaItem = { type?: string; url?: string; name?: string; mimeType?: string; source?: string; assetId?: string; provider?: string; model?: string; prompt?: string };
type ContentItem = { id: string; title?: string; body?: string; channel?: string; status?: string; aiGenerated?: boolean; media?: MediaItem[] };
type AssetItem = { id: string; name?: string; kind?: string; url?: string; mimeType?: string; source?: string; sizeBytes?: number };
type CampaignItem = { id: string; name?: string; budgetCents?: number | null };

function getErrorMessage(e: unknown, fallback: string) {
  if (e && typeof e === "object") {
    const err = e as { message?: string; data?: { error?: string } };
    return err.data?.error || err.message || fallback;
  }
  return fallback;
}

export default function ContentPage() {
  const [items, setItems] = useState<ContentItem[]>([]);
  const [assets, setAssets] = useState<AssetItem[]>([]);
  const [campaigns, setCampaigns] = useState<CampaignItem[]>([]);
  const [form, setForm] = useState({ channel: "facebook", title: "", body: "", topic: "", imagePrompt: "", videoPrompt: "", campaignId: "", costText: "", costImage: "", costVideo: "" });
  const [own, setOwn] = useState({ title: "", body: "", url: "", name: "" });
  const [msg, setMsg] = useState<string|null>(null); const [err, setErr] = useState<string|null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const load = async () => {
    setLoading(true);
    const failures: string[] = [];
    try { const r = await api<{ items?: ContentItem[] }>("/content"); setItems(r.items || []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load content")); }
    try { const c = await api<{ campaigns?: CampaignItem[] }>("/campaigns?limit=100"); setCampaigns(c.campaigns || []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load campaigns")); }
    try { const a = await api<{ items?: AssetItem[] }>("/assets?limit=60"); setAssets(a.items || []); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load assets")); }
    if (failures.length) setErr(failures.join(" "));
    setLoading(false);
  };
  useEffect(()=>{ load(); }, []);
  const cents = (v: string) => { if (!v.trim()) return undefined; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined; };

  const saveDraft = async()=>{ setErr(null); setMsg(null); try{ await api('/content',{method:'POST',body:JSON.stringify({channel:form.channel,title:form.title||undefined,body:form.body||undefined})}); setMsg('Draft saved'); setForm(f=>({...f,title:'',body:''})); void load(); }catch(e: unknown){setErr(getErrorMessage(e, 'Failed to save draft'));} };

  const addAssetByUrl = async()=>{
    if(!own.url.trim()) { setErr("Paste a link (https URL) to your image, video, or file."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const asset = await api<{ item?: AssetItem } & Partial<AssetItem>>('/assets', { method:'POST', body: JSON.stringify({ name: own.name || own.title || undefined, url: own.url.trim(), source: 'url', metadata: { addedFrom: 'content-studio' } }) });
      const saved = asset.item ?? asset;
      const media = [{ type: saved.kind || 'file', url: saved.url || own.url.trim(), name: saved.name || own.name || undefined, mimeType: saved.mimeType, source: 'url' }];
      await api('/content', { method:'POST', body: JSON.stringify({ channel: form.channel, title: own.title || own.name || 'My content', body: own.body || undefined, media }) });
      setMsg('Your content was added and saved as a draft. You can reuse it for posts or ads.');
      setOwn({ title:"", body:"", url:"", name:"" });
      void load();
    } catch(e: unknown){ setErr(getErrorMessage(e, 'Could not add content')); }
    finally { setBusy(false); }
  };

  const onUploadFile = async (file: File) => {
    if (!file) return;
    if (file.size > 12 * 1024 * 1024) { setErr("File is too large to upload here (max ~12 MB). Use a link/URL for larger files."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const dataUrl: string = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(new Error('Could not read file')); r.readAsDataURL(file); });
      const kind = file.type.startsWith('image/') ? 'image' : file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'file';
      const asset = await api<{ item?: AssetItem } & Partial<AssetItem>>('/assets', { method:'POST', body: JSON.stringify({ name: file.name, kind, source: 'upload', url: dataUrl, mimeType: file.type || undefined, sizeBytes: file.size, metadata: { originalName: file.name } }) });
      const a = asset.item ?? asset;
      const media = [{ type: a.kind || kind, url: a.url || dataUrl, name: a.name || file.name, mimeType: a.mimeType || file.type, source: 'upload' }];
      await api('/content', { method:'POST', body: JSON.stringify({ channel: form.channel, title: own.title || file.name, body: own.body || undefined, media }) });
      setMsg('File uploaded and saved as a draft. You can reuse it for posts or ads (no AI needed).');
      setOwn({ title:"", body:"", url:"", name:"" });
      if (fileRef.current) fileRef.current.value = "";
      void load();
    } catch(e: unknown){ setErr(getErrorMessage(e, 'Upload failed')); }
    finally { setBusy(false); }
  };

  const createFromAsset = async (a: AssetItem) => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const media = [{ type: a.kind || 'file', url: a.url, name: a.name, mimeType: a.mimeType, assetId: a.id, source: a.source || 'library' }];
      await api('/content', { method:'POST', body: JSON.stringify({ channel: form.channel, title: a.name || 'Content from library', body: own.body || undefined, media }) });
      setMsg('Draft created from your saved content.');
      void load();
    } catch(e: unknown){ setErr(getErrorMessage(e, 'Could not create draft')); }
    finally { setBusy(false); }
  };

  const generate = async()=>{ if(!form.topic.trim()) { setErr("Enter a topic/goal to generate ad copy."); return; } setBusy(true); setErr(null); setMsg(null); try{ const body: { channel: string; topic: string; variants: number; campaignId?: string; estimatedCostCents?: number } = { channel: form.channel, topic: form.topic, variants: 2 }; if(form.campaignId) body.campaignId=form.campaignId; const c=cents(form.costText); if(c!=null) body.estimatedCostCents=c; await api('/content/generate',{method:'POST',body:JSON.stringify(body)}); setMsg('Generated copy variants (drafts) using the configured content/copy AI.' + (form.campaignId && c ? ' Cost charged to campaign budget.' : '')); setForm(f=>({...f,topic:''})); load(); }catch(e: unknown){setErr(getErrorMessage(e, 'Failed to generate content'));} finally{ setBusy(false); } };
  const generateImage = async()=>{ if(!form.imagePrompt.trim()) { setErr("Enter an image prompt to generate an image."); return; } setBusy(true); setErr(null); setMsg(null); try{ const body: { channel: string; prompt: string; title?: string; campaignId?: string; estimatedCostCents?: number } = { channel: form.channel, prompt: form.imagePrompt, title: form.title || undefined }; if(form.campaignId) body.campaignId=form.campaignId; const c=cents(form.costImage); if(c!=null) body.estimatedCostCents=c; await api('/content/generate-image',{method:'POST',body:JSON.stringify(body)}); setMsg('Image generated and saved as a draft (uses the Image AI capability/provider).' + (form.campaignId && c ? ' Cost charged to campaign budget.' : '')); setForm(f=>({...f,imagePrompt:''})); load(); }catch(e: unknown){setErr(getErrorMessage(e, 'Image generation failed'));} finally{ setBusy(false); } };
  const generateVideo = async()=>{ if(!form.videoPrompt.trim()) { setErr("Enter a video prompt/script to generate a video."); return; } setBusy(true); setErr(null); setMsg(null); try{ const body: { channel: string; prompt: string; title?: string; campaignId?: string; estimatedCostCents?: number } = { channel: form.channel, prompt: form.videoPrompt, title: form.title || undefined }; if(form.campaignId) body.campaignId=form.campaignId; const c=cents(form.costVideo); if(c!=null) body.estimatedCostCents=c; await api('/content/generate-video',{method:'POST',body:JSON.stringify(body)}); setMsg('Video generated and saved as a draft (uses the Video AI capability/provider). Review before publishing.' + (form.campaignId && c ? ' Cost charged to campaign budget.' : '')); setForm(f=>({...f,videoPrompt:''})); load(); }catch(e: unknown){setErr(getErrorMessage(e, 'Video generation failed'));} finally{ setBusy(false); } };
  const publish = async(id:string)=>{ setErr(null); setMsg(null); try{ const r=await api<{ executed?: boolean; item?: { recorded?: boolean; status?: string } }>(`/content/${id}/publish`,{method:'POST',body:JSON.stringify({mode:'publish_now'})}); setMsg(r.executed ? (r.item?.recorded || r.item?.status==='recorded' ? 'Recorded locally (scaffold-log) — approved/recorded in NEXUS, not posted live to any channel.' : 'Recorded locally (scaffold-log) — not posted live to any channel.') : 'Approval requested for publishing'); void load(); }catch(e: unknown){setErr(getErrorMessage(e, 'Publish failed'));} };

  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Content & ads creative</h1><p className="text-sm text-slate-500 mt-1">Use your own content (upload or link) or create with AI — your choice. Save drafts, reuse assets, and record or schedule them across channels. Important actions can be approval-gated by policy; recording is local (scaffold-log) and does not post live without a connected publishing channel.</p></div>
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert variant="error" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
      {loading && <LoadingState label="Loading content..." />}

      <div className="grid lg:grid-cols-3 gap-6">
        <section className="card p-5 space-y-4 lg:col-span-1">
          <h2 className="font-semibold">Add your own content</h2>
          <p className="text-sm text-slate-500">Upload files or add links you already have. No AI required. Saved content can be reused for posts and ads.</p>
          <div><label className="label">Channel</label><select className="input" value={form.channel} onChange={e=>setForm({...form,channel:e.target.value})}><option value="facebook">Facebook</option><option value="instagram">Instagram</option><option value="whatsapp">WhatsApp</option><option value="messenger">Messenger</option><option value="tiktok">TikTok</option><option value="google_ads">Google Ads (asset)</option><option value="meta_ads">Meta Ads (asset)</option><option value="other">Other</option></select></div>
          <div className="space-y-2 border rounded-xl p-3 bg-slate-50/60">
            <div className="font-medium text-sm">Upload a file (image/video)</div>
            <input ref={fileRef} type="file" accept="image/*,video/*,audio/*" className="block w-full text-sm" onChange={e=>{ const f=e.target.files?.[0]; if(f) onUploadFile(f); }} />
            <div><label className="label">Title (optional)</label><input className="input" value={own.title} onChange={e=>setOwn({...own,title:e.target.value})} placeholder="e.g. Summer promo poster" /></div>
            <div><label className="label">Caption/text (optional)</label><textarea className="input min-h-[70px]" value={own.body} onChange={e=>setOwn({...own,body:e.target.value})} placeholder="Add any text/caption to go with it…" /></div>
            <p className="text-xs text-slate-500">Select a file to upload and save as a draft. For large files, add a link instead.</p>
          </div>
          <div className="space-y-2 border rounded-xl p-3 bg-slate-50/60">
            <div className="font-medium text-sm">Add by link (URL)</div>
            <input className="input" value={own.url} onChange={e=>setOwn({...own,url:e.target.value})} placeholder="https://… (image, video, or file link)" />
            <input className="input" value={own.name} onChange={e=>setOwn({...own,name:e.target.value})} placeholder="Name (optional)" />
            <button className="btn-secondary w-full" onClick={addAssetByUrl} disabled={busy}>{busy ? "Saving…" : "Add link & save draft"}</button>
          </div>

          <div className="border-t pt-3 space-y-2">
            <div className="font-medium text-sm">Write a text draft</div>
            <input className="input" value={form.title} onChange={e=>setForm({...form,title:e.target.value})} placeholder="Title (optional)" />
            <textarea className="input min-h-[80px]" value={form.body} onChange={e=>setForm({...form,body:e.target.value})} placeholder="Write or paste your post/ad text…" />
            <button className="btn-secondary w-full" onClick={saveDraft} disabled={busy}>Save text draft</button>
          </div>

          <details className="border-t pt-3">
            <summary className="cursor-pointer font-medium text-sm text-slate-700">Optional: generate with AI</summary>
            <div className="mt-3 space-y-4">
              <div className="rounded-xl border bg-white p-3 space-y-2">
                <div className="text-xs font-medium text-slate-500 uppercase tracking-wide">Campaign & budget (optional)</div>
                <select className="input" value={form.campaignId} onChange={e=>setForm({...form,campaignId:e.target.value})}><option value="">No campaign</option>{campaigns.map((c)=><option key={c.id} value={c.id}>{c.name}{c.budgetCents!=null?` (budget ${(c.budgetCents/100).toFixed(2)})`:''}</option>)}</select>
              </div>
              <div className="space-y-2">
                <div className="font-medium text-sm">Ad copy</div>
                <textarea className="input min-h-[70px]" placeholder="Goal/offer, audience, key message…" value={form.topic} onChange={e=>setForm({...form,topic:e.target.value})} />
                <div><label className="label">Est. cost (USD, optional)</label><input className="input" type="number" min="0" step="0.01" placeholder="0.00" value={form.costText} onChange={e=>setForm({...form,costText:e.target.value})} /></div>
                <button className="btn-primary w-full" onClick={generate} disabled={busy}>{busy ? 'Working…' : 'Generate copy'}</button>
              </div>
              <div className="space-y-2">
                <div className="font-medium text-sm">Image</div>
                <textarea className="input min-h-[70px]" placeholder="Describe the visual you want…" value={form.imagePrompt} onChange={e=>setForm({...form,imagePrompt:e.target.value})} />
                <div><label className="label">Est. cost (USD, optional)</label><input className="input" type="number" min="0" step="0.01" placeholder="0.00" value={form.costImage} onChange={e=>setForm({...form,costImage:e.target.value})} /></div>
                <button className="btn-primary w-full" onClick={generateImage} disabled={busy}>{busy ? 'Generating…' : 'Generate image'}</button>
              </div>
              <div className="space-y-2">
                <div className="font-medium text-sm">Video</div>
                <textarea className="input min-h-[70px]" placeholder="Describe/script the video…" value={form.videoPrompt} onChange={e=>setForm({...form,videoPrompt:e.target.value})} />
                <div><label className="label">Est. cost (USD, optional)</label><input className="input" type="number" min="0" step="0.01" placeholder="0.00" value={form.costVideo} onChange={e=>setForm({...form,costVideo:e.target.value})} /></div>
                <button className="btn-primary w-full" onClick={generateVideo} disabled={busy}>{busy ? 'Generating…' : 'Generate video'}</button>
              </div>
              <p className="text-xs text-slate-500">AI generation uses the providers configured in Settings (optional). External AI is not required to create or run content.</p>
            </div>
          </details>
        </section>

        <section className="space-y-6 lg:col-span-2">
          <div className="card p-5">
            <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Your content library</h2><span className="text-xs text-slate-500">Uploaded/added assets you can reuse</span></div>
            {assets.length === 0 ? (
              <EmptyState title="No saved assets yet" description="Upload a file or add a link — your existing content will appear here for reuse." className="py-8" />
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {assets.map((a)=> (
                  <div key={a.id} className="border rounded-xl overflow-hidden bg-white">
                    <div className="relative aspect-video bg-slate-100 flex items-center justify-center overflow-hidden">
                      {a.kind === "image" ? <Image src={a.url || ""} alt={a.name || "asset"} fill unoptimized className="object-cover" /> :
                       a.kind === 'video' ? <video src={a.url} className="w-full h-full object-cover" /> :
                       <div className="text-xs text-slate-500 p-2 text-center">{a.kind || 'file'}</div>}
                    </div>
                    <div className="p-2">
                      <div className="text-xs font-medium truncate" title={a.name || a.url}>{a.name || (a.source === 'upload' ? 'Uploaded file' : 'Linked content')}</div>
                      <div className="text-[10px] text-slate-500">{a.kind} · {a.source}</div>
                      <button className="mt-2 text-xs btn-secondary w-full" onClick={()=>createFromAsset(a)} disabled={busy}>Use in draft</button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card p-5">
            <h2 className="font-semibold mb-4">Drafts & content items</h2>
            <div className="space-y-3">
              {items.map((it)=> {
                const imgs = (it.media||[]).filter((m): m is MediaItem => !!m && (m.type==='image' || (typeof m.url==='string' && m.url.startsWith('data:image')) || !!m.mimeType?.startsWith('image')));
                const vids = (it.media||[]).filter((m): m is MediaItem => !!m && (m.type==='video' || !!m.mimeType?.startsWith('video')));
                return (<div key={it.id} className="border rounded-xl p-4"><div className="flex items-center justify-between gap-2"><div className="font-medium">{it.title||'(untitled)'}</div><div className="flex gap-2 flex-wrap justify-end">{it.aiGenerated && <span className="badge bg-emerald-50 text-emerald-700 border border-emerald-200">AI</span>}<span className="badge bg-slate-100 text-slate-700">{it.channel}</span><span className={`badge ${it.status==='published'||it.status==='scheduled'?'bg-emerald-100 text-emerald-700':it.status==='pending_approval'?'bg-amber-100 text-amber-700':'bg-slate-100 text-slate-700'}`}>{it.status}</span></div></div>
                {imgs.length>0 && <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">{imgs.map((m, i)=>(<div key={i} className="rounded-xl overflow-hidden border bg-slate-50"><Image src={m.url || ""} alt={m.name || m.prompt || it.title || "Image"} width={1200} height={800} unoptimized className="w-full h-auto max-h-80 object-contain bg-white" />{(m.provider||m.source) && <div className="text-[10px] text-slate-500 px-2 py-1">{m.source==='upload'?'Your upload':m.source==='url'?'Your link':m.provider}{m.model?` · ${m.model}`:''}</div>}</div>))}</div>}
                {vids.length>0 && <div className="mt-3 grid grid-cols-1 gap-3">{vids.map((m, i)=>(<div key={i} className="rounded-xl overflow-hidden border bg-slate-50 p-2"><video src={m.url} controls className="w-full max-h-96 bg-black rounded-lg" />{(m.provider||m.source) && <div className="text-[10px] text-slate-500 px-1 pt-1">{m.source==='upload'?'Your upload':m.source==='url'?'Your link':m.provider}{m.model?` · ${m.model}`:''}</div>}</div>))}</div>}
                <p className="text-sm text-slate-600 mt-2 whitespace-pre-wrap">{it.body||'—'}</p>
                <div className="mt-3 flex gap-2 flex-wrap"><button className="btn-primary text-xs" onClick={()=>publish(it.id)}>Publish / Request approval</button></div></div>);
              })}
              {items.length===0 && !loading && <EmptyState title="No content yet" description="Upload your own content or add a link to get started (AI is optional)." className="py-8" />}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
