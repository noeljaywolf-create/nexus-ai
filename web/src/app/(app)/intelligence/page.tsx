"use client";
import { useEffect, useState } from "react";
import { api, formatDate } from "@/lib/api";
import { Alert, EmptyState, LoadingState } from "@/components/ui";

type IntelligenceItem = {
  id: string;
  kind?: string;
  subject?: string | null;
  title?: string | null;
  content?: string | null;
  sourceType?: string | null;
  sourceUrl?: string | null;
  sentiment?: string | null;
  createdAt?: string | null;
};
type IntelligenceResponse = { items?: IntelligenceItem[] };

function getErrorMessage(e: unknown, fallback: string) {
  if (e && typeof e === "object") {
    const obj = e as { message?: unknown; data?: { error?: unknown } };
    if (typeof obj.data?.error === "string") return obj.data.error;
    if (typeof obj.message === "string") return obj.message;
  }
  return fallback;
}

export default function IntelligencePage() {
  const [items, setItems] = useState<IntelligenceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ kind: "review", subject: "", title: "", content: "", sourceType: "manual", sourceUrl: "", sentiment: "neutral" });

  const load = async () => {
    setLoading(true); setErr(null);
    try { const res = await api<IntelligenceResponse>("/intelligence/items?limit=100"); setItems(res.items || []); }
    catch (e: unknown) { setErr(getErrorMessage(e, "Failed to load intelligence")); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    if (!form.content.trim()) { setErr("Content/observation is required."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      await api("/intelligence/items", { method: "POST", body: JSON.stringify({
        kind: form.kind,
        subject: form.subject.trim() || undefined,
        title: form.title.trim() || undefined,
        content: form.content.trim(),
        sourceType: form.sourceType,
        sourceUrl: form.sourceType === "url" && form.sourceUrl.trim() ? form.sourceUrl.trim() : undefined,
        sentiment: form.sentiment || undefined,
      })});
      setMsg("Intelligence item saved (governed, auditable).");
      setForm({ kind: "review", subject: "", title: "", content: "", sourceType: "manual", sourceUrl: "", sentiment: "neutral" });
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to save")); }
    finally { setBusy(false); }
  };

  const remove = async (id: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { await api(`/intelligence/items/${id}`, { method: "DELETE" }); setMsg("Item removed."); await load(); }
    catch (e: unknown) { setErr(getErrorMessage(e, "Failed to delete")); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Market & competitor intelligence</h1>
        <p className="text-sm text-slate-500 mt-1">Capture competitor reviews, pricing/promotions, and market observations from <b>compliant, permitted sources</b> (manual notes, your own research, approved imports/URLs). Insights are stored with audit context to inform strategy — no unauthorized scraping.</p>
      </div>
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert variant="error" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}

      <div className="grid lg:grid-cols-3 gap-6">
        <section className="card p-5 space-y-4 lg:col-span-1">
          <h2 className="font-semibold">Add observation</h2>
          <p className="text-sm text-slate-500">Record what you learn from permitted sources (customer feedback, public info you are allowed to use, your own checks, approved reports).</p>
          <div><label className="label">Type</label><select className="input" value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}><option value="review">Competitor review</option><option value="competitor">Competitor profile</option><option value="price">Pricing</option><option value="promo">Promotion/offer</option><option value="trend">Market trend</option><option value="note">General note</option></select></div>
          <div><label className="label">Subject (competitor/brand)</label><input className="input" value={form.subject} onChange={e => setForm({ ...form, subject: e.target.value })} placeholder="e.g. Acme Plumbing" /></div>
          <div><label className="label">Title (optional)</label><input className="input" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="Short summary" /></div>
          <div><label className="label">Observation / content</label><textarea className="input min-h-[140px]" value={form.content} onChange={e => setForm({ ...form, content: e.target.value })} placeholder="What did you observe? (reviews, pricing, strengths/weaknesses, opportunities)" /></div>
          <div className="grid grid-cols-2 gap-2">
            <div><label className="label">Sentiment</label><select className="input" value={form.sentiment} onChange={e => setForm({ ...form, sentiment: e.target.value })}><option value="positive">Positive</option><option value="neutral">Neutral</option><option value="negative">Negative</option><option value="mixed">Mixed</option></select></div>
            <div><label className="label">Source</label><select className="input" value={form.sourceType} onChange={e => setForm({ ...form, sourceType: e.target.value })}><option value="manual">Manual note</option><option value="url">URL (permitted)</option><option value="import">Import</option><option value="document">Document</option></select></div>
          </div>
          {form.sourceType === "url" && <div><label className="label">Source URL</label><input className="input" value={form.sourceUrl} onChange={e => setForm({ ...form, sourceUrl: e.target.value })} placeholder="https://..." /></div>}
          <button className="btn-primary w-full" onClick={save} disabled={busy}>{busy ? "Saving..." : "Save intelligence"}</button>
          <div className="text-xs text-slate-500">Use only data you are permitted to collect and store. Automated ingestion can be added for approved/compliant sources.</div>
        </section>

        <section className="card p-5 lg:col-span-2">
          <div className="flex items-center justify-between mb-4"><h2 className="font-semibold">Intelligence log</h2><span className="text-xs text-slate-500">Governed, auditable observations</span></div>
          {loading ? <LoadingState label="Loading intelligence..." /> : items.length === 0 ? (
            <EmptyState title="No intelligence captured yet" description="Add competitor reviews, pricing, promotions, or market notes from permitted sources to inform campaigns and positioning." className="py-8" />
          ) : (
            <div className="space-y-3">
              {items.map((it) => (
                <div key={it.id} className="border rounded-xl p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-medium">{it.title || it.subject || "(untitled observation)"}</div>
                      <div className="text-xs text-slate-500">{it.kind}{it.subject ? ` · ${it.subject}` : ""} · {it.sourceType}{it.sentiment ? ` · ${it.sentiment}` : ""} · {formatDate(it.createdAt)}</div>
                    </div>
                    <div className="flex gap-2 flex-wrap justify-end"><span className="badge bg-slate-100 text-slate-700">{it.kind}</span></div>
                  </div>
                  <p className="text-sm text-slate-700 whitespace-pre-wrap">{it.content}</p>
                  {it.sourceUrl && <a className="text-xs text-emerald-700 underline" href={it.sourceUrl} target="_blank" rel="noreferrer">Source link</a>}
                  <div className="pt-1"><button className="btn-secondary text-xs" onClick={() => remove(it.id)} disabled={busy}>Delete</button></div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
