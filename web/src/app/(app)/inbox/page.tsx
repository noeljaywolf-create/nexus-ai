"use client";
import { useEffect, useMemo, useState } from "react";
import { api, formatDate } from "@/lib/api";

export default function InboxPage() {
  const [conversations, setConversations] = useState<any[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [assist, setAssist] = useState<any>(null);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string|null>(null);

  const load = async () => {
    setLoading(true); setErr(null);
    try { const res = await api("/conversations?limit=50"); setConversations(res.conversations || res.items || []); }
    catch(e:any){ setErr(e.message); } finally { setLoading(false); }
  };
  const openConv = async (id:string) => {
    setSelected(id); setAssist(null); setDetail(null);
    try { const res = await api(`/conversations/${id}?limit=50`); setDetail(res); } catch(e:any){ setErr(e.message); }
  };
  const getAssist = async () => {
    if (!selected) return; setBusy(true);
    try { const res = await api(`/conversations/${selected}/assist`); setAssist(res.assist || res); } catch(e:any){ setErr(e.message); } finally { setBusy(false); }
  };
  const send = async (body?: string) => {
    if (!selected) return; const msg = (body ?? text).trim(); if (!msg) return;
    setBusy(true); setErr(null);
    try { await api(`/conversations/${selected}/reply`, { method:"POST", body: JSON.stringify({ text: msg }) }); setText(""); await openConv(selected); }
    catch(e:any){ setErr(e.message); } finally { setBusy(false); }
  };

  useEffect(()=>{ load(); }, []);
  const messages = useMemo(()=> detail?.messages || detail?.conversation?.messages || [], [detail]);
  const conv = detail?.conversation || conversations.find(c=>c.id===selected);

  return (
    <div className="grid xl:grid-cols-[360px_1fr] gap-6 min-h-[70vh]">
      <section className="card p-3 flex flex-col">
        <div className="flex items-center justify-between p-2"><h1 className="font-semibold">Unified Inbox</h1><button className="text-sm text-teal-700 hover:underline" onClick={load}>Refresh</button></div>
        <p className="text-xs text-slate-500 px-2 pb-2">WhatsApp and connected Meta channels, with AI assist and handoff controls.</p>
        <div className="flex-1 overflow-auto space-y-1">
          {loading && <div className="p-3 text-sm text-slate-500">Loading conversations…</div>}
          {!loading && conversations.length===0 && <div className="p-3 text-sm text-slate-500">No conversations yet. Inbound messages will appear here.</div>}
          {conversations.map((c:any)=> (
            <button key={c.id} onClick={()=>openConv(c.id)} className={`w-full text-left rounded-xl p-3 border ${selected===c.id?'bg-teal-50 border-teal-200':'bg-white hover:bg-slate-50 border-transparent'}`}>
              <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm truncate">{c.contactName || c.contactPhone || c.contactWaId || 'Contact'}</div><span className="text-[11px] text-slate-500">{c.channel || 'whatsapp'}</span></div>
              <div className="text-xs text-slate-600 truncate mt-1">{c.lastMessagePreview || 'No messages yet'}</div>
              <div className="flex items-center gap-2 mt-2">{c.status && <span className={`badge ${c.status==='handoff'?'bg-rose-100 text-rose-700':c.status==='open'?'bg-emerald-100 text-emerald-700':'bg-slate-100 text-slate-700'}`}>{c.status}</span>}{c.automationPaused && <span className="badge bg-amber-100 text-amber-700">paused</span>}</div>
            </button>
          ))}
        </div>
      </section>

      <section className="card p-0 flex flex-col min-h-[70vh]">
        {!selected ? (
          <div className="flex-1 flex items-center justify-center text-slate-500 p-8 text-center"><div><div className="font-medium text-slate-800">Select a conversation</div><div className="text-sm mt-1">View messages, get AI assist, and reply safely within policy.</div></div></div>
        ) : (
          <>
            <div className="p-4 border-b flex items-center justify-between gap-3">
              <div><div className="font-semibold">{conv?.contactName || conv?.contactPhone || conv?.contactWaId || 'Conversation'}</div><div className="text-xs text-slate-500">{conv?.channel || 'whatsapp'} · {conv?.status} {conv?.automationPaused?'· AI paused':''}</div></div>
              <div className="flex gap-2"><button className="btn-secondary" onClick={getAssist} disabled={busy}>{busy?'Working…':'AI assist'}</button></div>
            </div>
            {err && <div className="mx-4 mt-3 rounded-lg bg-rose-50 text-rose-700 text-sm px-3 py-2 border border-rose-100">{err}</div>}
            <div className="flex-1 overflow-auto p-4 space-y-3 bg-slate-50/40">
              {messages.length===0 && <div className="text-sm text-slate-500">No messages loaded.</div>}
              {[...messages].reverse().map((m:any)=> (
                <div key={m.id || m.createdAt+Math.random()} className={`max-w-[85%] rounded-2xl px-4 py-2 text-sm border ${m.direction==='outbound'?'ml-auto bg-teal-700 text-white border-teal-700':'bg-white text-slate-800'}`}>
                  <div className="whitespace-pre-wrap">{m.body || `[${m.type||'message'}]`}</div>
                  <div className={`text-[11px] mt-1 ${m.direction==='outbound'?'text-teal-100':'text-slate-400'}`}>{m.sender || m.direction} · {m.status || ''} · {formatDate(m.createdAt)}</div>
                </div>
              ))}
            </div>
            {assist && (
              <div className="border-t bg-white p-4 space-y-3">
                <div className="flex items-center justify-between"><div className="font-medium text-sm">AI assist</div><span className="badge bg-slate-100 text-slate-700">{assist.intent} · {assist.confidence}{assist.fallback ? " · fallback" : ""}</span></div>
                <div className="text-sm text-slate-700"><b>Summary:</b> {assist.summary}</div>
                <div className="text-sm text-slate-700"><b>Next best action:</b> {assist.nextBestAction}</div>
                {Array.isArray(assist.opportunities) && assist.opportunities.length > 0 && (
                  <div className="text-sm text-emerald-800"><b>Opportunities:</b>
                    <ul className="list-disc pl-5 mt-1 space-y-0.5">{assist.opportunities.map((o: string, i: number) => <li key={i}>{o}</li>)}</ul>
                  </div>
                )}
                {Array.isArray(assist.risks) && assist.risks.length > 0 && (
                  <div className="text-sm text-rose-800"><b>Risks:</b>
                    <ul className="list-disc pl-5 mt-1 space-y-0.5">{assist.risks.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                  </div>
                )}
                {Array.isArray(assist.keyFacts) && assist.keyFacts.length > 0 && (
                  <div className="text-sm text-slate-700"><b>Key facts:</b>
                    <ul className="list-disc pl-5 mt-1 space-y-0.5">{assist.keyFacts.map((k: string, i: number) => <li key={i}>{k}</li>)}</ul>
                  </div>
                )}
                {assist.reasoning && <div className="text-xs text-slate-500"><b>Reasoning:</b> {assist.reasoning}</div>}
                <div>
                  <div className="text-sm font-medium text-slate-700 mb-1">Suggested replies</div>
                  <div className="flex flex-wrap gap-2">{(assist.suggestedReplies||[]).map((s:string,i:number)=>(<button key={i} className="btn-secondary text-xs text-left" onClick={()=>setText(s)} title={s}>{s.slice(0,80)}{s.length>80?'…':''}</button>))}</div>
                </div>
              </div>
            )}
            <div className="p-4 border-t bg-white">
              <div className="flex gap-2"><textarea className="input min-h-[44px]" placeholder="Type a reply (sent via safeguarded pipeline)…" value={text} onChange={e=>setText(e.target.value)} /><button className="btn-primary" onClick={()=>send()} disabled={busy || !text.trim()}>Send</button></div>
              <div className="text-xs text-slate-500 mt-2">Replies respect consent, WhatsApp service window, and account rules. Important autonomous actions remain policy-gated.</div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}