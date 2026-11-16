"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export default function ContentPage() {
  const [items, setItems] = useState<any[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [form, setForm] = useState({ channel: "facebook", title: "", body: "", topic: "", imagePrompt: "", videoPrompt: "", campaignId: "", costText: "", costImage: "", costVideo: "" });
  const [msg, setMsg] = useState<string|null>(null); const [err, setErr] = useState<string|null>(null);
  const [busy, setBusy] = useState(false);
  const load = async ()=>{ try{ const r=await api('/content'); setItems(r.items||[]);}catch(e:any){setErr(e.message);} try{ const c=await api('/campaigns?limit=100'); setCampaigns(c.campaigns||[]);}catch{} };
  useEffect(()=>{ load(); }, []);
  const create = async()=>{ setErr(null); setMsg(null); try{ await api('/content',{method:'POST',body:JSON.stringify({channel:form.channel,title:form.title,body:form.body})}); setMsg('Draft created'); setForm(f=>({...f,title:'',body:''})); load(); }catch(e:any){setErr(e.message);} };
  const cents = (v: string) => { if (!v.trim()) return undefined; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined; };
  const generate = async()=>{ if(!form.topic.trim()) { setErr("Enter a topic/goal to generate ad copy."); return; } setBusy(true); setErr(null); setMsg(null); try{ const body:any={channel:form.channel,topic:form.topic,variants:2}; if(form.campaignId) body.campaignId=form.campaignId; const c=cents(form.costText); if(c!=null) body.estimatedCostCents=c; await api('/content/generate',{method:'POST',body:JSON.stringify(body)}); setMsg('Generated copy variants (drafts) using the configured content/copy AI.' + (form.campaignId && c ? ' Cost charged to campaign budget.' : '')); setForm(f=>({...f,topic:''})); load(); }catch(e:any){setErr(e.message);} finally{ setBusy(false); } };
  const generateImage = async()=>{ if(!form.imagePrompt.trim()) { setErr("Enter an image prompt to generate an image."); return; } setBusy(true); setErr(null); setMsg(null); try{ const body:any={channel:form.channel,prompt:form.imagePrompt,title:form.title||undefined}; if(form.campaignId) body.campaignId=form.campaignId; const c=cents(form.costImage); if(c!=null) body.estimatedCostCents=c; await api('/content/generate-image',{method:'POST',body:JSON.stringify(body)}); setMsg('Image generated and saved as a draft (uses the Image AI capability/provider).' + (form.campaignId && c ? ' Cost charged to campaign budget.' : '')); setForm(f=>({...f,imagePrompt:''})); load(); }catch(e:any){setErr(e?.message||'Image generation failed');} finally{ setBusy(false); } };
  const generateVideo = async()=>{ if(!form.videoPrompt.trim()) { setErr("Enter a video prompt/script to generate a video."); return; } setBusy(true); setErr(null); setMsg(null); try{ const body:any={channel:form.channel,prompt:form.videoPrompt,title:form.title||undefined}; if(form.campaignId) body.campaignId=form.campaignId; const c=cents(form.costVideo); if(c!=null) body.estimatedCostCents=c; await api('/content/generate-video',{method:'POST',body:JSON.stringify(body)}); setMsg('Video generated and saved as a draft (uses the Video AI capability/provider, e.g. Runway). Review before publishing.' + (form.campaignId && c ? ' Cost charged to campaign budget.' : '')); setForm(f=>({...f,videoPrompt:''})); load(); }catch(e:any){setErr(e?.message||'Video generation failed');} finally{ setBusy(false); } };
  const publish = async(id:string)=>{ setErr(null); setMsg(null); try{ const r=await api(`/content/${id}/publish`,{method:'POST',body:JSON.stringify({mode:'publish_now'})}); setMsg(r.executed?'Published/scheduled (scaffold)':'Approval requested for publishing'); load(); }catch(e:any){setErr(e.message);} };
  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Content & ad creative studio</h1><p className="text-sm text-slate-500 mt-1">Build ads with the right model for each job: generate copy, images, and video from scratch, save drafts, and publish/schedule across channels — important actions are approval-gated by policy. Optionally tie generations to a campaign to plan within its budget. Configure providers per capability in Settings (e.g. Ollama for chat, OpenAI for copy/images, Runway for video).</p></div>
      {msg && <div className="card p-3 bg-emerald-50 text-emerald-800 text-sm border-emerald-200">{msg}</div>}
      {err && <div className="card p-3 bg-rose-50 text-rose-800 text-sm border-rose-200">{err}</div>}
      <div className="grid lg:grid-cols-3 gap-6">
        <section className="card p-5 space-y-3 lg:col-span-1">
          <h2 className="font-semibold">Create / generate</h2>
          <div className="rounded-xl border bg-slate-50 p-3 space-y-2">
            <div className="font-medium text-sm">Campaign & budget (optional)</div>
            <div><label className="label">Campaign</label><select className="input" value={form.campaignId} onChange={e=>setForm({...form,campaignId:e.target.value})}><option value="">No campaign</option>{campaigns.map((c:any)=><option key={c.id} value={c.id}>{c.name}{c.budgetCents!=null?` (budget ${(c.budgetCents/100).toFixed(2)})`:''}</option>)}</select></div>
            <p className="text-xs text-slate-500">If set, AI is given campaign goal/budget context and (when you enter an estimated cost) the spend is charged to the campaign and blocked if it would exceed the remaining budget.</p>
          </div>
          <div><label className="label">Channel</label><select className="input" value={form.channel} onChange={e=>setForm({...form,channel:e.target.value})}><option value="facebook">Facebook</option><option value="instagram">Instagram</option><option value="whatsapp">WhatsApp</option></select></div>
          <div><label className="label">Title</label><input className="input" value={form.title} onChange={e=>setForm({...form,title:e.target.value})} placeholder="Optional title" /></div>
          <div><label className="label">Body</label><textarea className="input min-h-[80px]" value={form.body} onChange={e=>setForm({...form,body:e.target.value})} placeholder="Write or paste content…" /></div>
          <button className="btn-secondary w-full" onClick={create} disabled={busy}>Save draft</button>

          <div className="border-t pt-3 space-y-2">
            <div className="font-medium text-sm">AI ad copy (multi-variant)</div>
            <textarea className="input min-h-[70px]" placeholder="Goal/offer, audience, key message (e.g. Weekend promo for plumbing service, 20% off, book now)" value={form.topic} onChange={e=>setForm({...form,topic:e.target.value})} />
            <div><label className="label">Est. cost to charge (USD, optional)</label><input className="input" type="number" min="0" step="0.01" placeholder="0.00" value={form.costText} onChange={e=>setForm({...form,costText:e.target.value})} /></div>
            <button className="btn-primary w-full" onClick={generate} disabled={busy}>{busy ? 'Working…' : 'Generate copy variants'}</button>
            <p className="text-xs text-slate-500">Uses the <b>Content/Copy</b> AI capability.</p>
          </div>

          <div className="border-t pt-3 space-y-2">
            <div className="font-medium text-sm">AI image from scratch</div>
            <textarea className="input min-h-[80px]" placeholder="Describe the visual (subject, style, composition, brand colors, aspect) — e.g. clean product shot, bright lighting, space for headline…" value={form.imagePrompt} onChange={e=>setForm({...form,imagePrompt:e.target.value})} />
            <div><label className="label">Est. cost to charge (USD, optional)</label><input className="input" type="number" min="0" step="0.01" placeholder="0.00" value={form.costImage} onChange={e=>setForm({...form,costImage:e.target.value})} /></div>
            <button className="btn-primary w-full" onClick={generateImage} disabled={busy}>{busy ? 'Generating image…' : 'Generate image'}</button>
            <p className="text-xs text-slate-500">Uses the <b>Image</b> capability (OpenAI/self-hosted compatible or Runway). Saved as draft.</p>
          </div>

          <div className="border-t pt-3 space-y-2">
            <div className="font-medium text-sm">AI video from scratch</div>
            <textarea className="input min-h-[80px]" placeholder="Script/prompt for the ad video (hook, scenes, message, CTA, duration/feel)…" value={form.videoPrompt} onChange={e=>setForm({...form,videoPrompt:e.target.value})} />
            <div><label className="label">Est. cost to charge (USD, optional)</label><input className="input" type="number" min="0" step="0.01" placeholder="0.00" value={form.costVideo} onChange={e=>setForm({...form,costVideo:e.target.value})} /></div>
            <button className="btn-primary w-full" onClick={generateVideo} disabled={busy}>{busy ? 'Generating video (may take a while)…' : 'Generate video'}</button>
            <p className="text-xs text-slate-500">Uses the <b>Video</b> capability (e.g. Runway). Generation can take time; result saved as a draft for review/approval.</p>
          </div>
        </section>
        <section className="card p-5 lg:col-span-2">
          <h2 className="font-semibold mb-4">Content items & creatives</h2>
          <div className="space-y-3">
            {items.map((it:any)=> {
              const imgs = (it.media||[]).filter((m:any)=>m && (m.type==='image' || (typeof m.url==='string' && m.url?.startsWith?.('data:image')) || m.mimeType?.startsWith?.('image')));
              const vids = (it.media||[]).filter((m:any)=>m && (m.type==='video' || m.mimeType?.startsWith?.('video')));
              return (<div key={it.id} className="border rounded-xl p-4"><div className="flex items-center justify-between gap-2"><div className="font-medium">{it.title||'(untitled)'}</div><div className="flex gap-2 flex-wrap justify-end">{it.aiGenerated && <span className="badge bg-indigo-50 text-indigo-700 border border-indigo-200">AI</span>}<span className="badge bg-slate-100 text-slate-700">{it.channel}</span><span className={`badge ${it.status==='published'||it.status==='scheduled'?'bg-emerald-100 text-emerald-700':it.status==='pending_approval'?'bg-amber-100 text-amber-700':'bg-slate-100 text-slate-700'}`}>{it.status}</span></div></div>
              {imgs.length>0 && <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">{imgs.map((m:any,i:number)=>(<div key={i} className="rounded-xl overflow-hidden border bg-slate-50"><img src={m.url} alt={m.prompt||it.title||'Generated image'} className="w-full h-auto max-h-80 object-contain bg-white" />{m.provider && <div className="text-[10px] text-slate-500 px-2 py-1">{m.provider}{m.model?` · ${m.model}`:''}</div>}</div>))}</div>}
              {vids.length>0 && <div className="mt-3 grid grid-cols-1 gap-3">{vids.map((m:any,i:number)=>(<div key={i} className="rounded-xl overflow-hidden border bg-slate-50 p-2"><video src={m.url} controls className="w-full max-h-96 bg-black rounded-lg" />{m.provider && <div className="text-[10px] text-slate-500 px-1 pt-1">{m.provider}{m.model?` · ${m.model}`:''}</div>}</div>))}</div>}
              <p className="text-sm text-slate-600 mt-2 whitespace-pre-wrap">{it.body||'—'}</p>
              <div className="mt-3 flex gap-2 flex-wrap"><button className="btn-primary text-xs" onClick={()=>publish(it.id)}>Publish / Request approval</button>{(it.metadata?.provider || it.metadata?.type) && <span className="text-xs text-slate-500 self-center">{[it.metadata?.type, it.metadata?.provider].filter(Boolean).join(' · ')}</span>}</div></div>);
            })}
            {items.length===0 && <div className="text-sm text-slate-500">No content yet. Generate ad copy, an image, or a video draft to get started.</div>}
          </div>
        </section>
      </div>
    </div>
  );
}
