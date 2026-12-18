"use client";
import { useCallback, useEffect, useState } from "react";
import { api, formatDate, formatMoney } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";

type Opportunity = { id:string; title:string; stage:string; status:string; valueCents?:number|null; currency?:string; contactId?:string|null; notes?:string|null; expectedCloseDate?:string|null; updatedAt?:string };
type QuoteItem = { id?:string; description:string; quantity:number; unitPriceCents:number; lineTotalCents?:number; sku?:string|null };
type Quote = { id:string; quoteNumber:string; status:string; currency:string; subtotalCents:number; taxCents:number; totalCents:number; opportunityId?:string|null; contactId?:string|null; approvalRequestId?:string|null; validUntil?:string|null; notes?:string|null; updatedAt?:string; items?:QuoteItem[] };
type ListResp<T> = { opportunities?:T[]; quotes?:T[]; total?:number };

const stages = ["new","qualified","proposal","negotiation","won","lost","closed"] as const;

function errMsg(e: unknown, fallback: string) {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message?: unknown }).message === "string") return (e as { message: string }).message;
  return fallback;
}

export default function SalesPage() {
  const [tab, setTab] = useState<"opportunities" | "quotes">("opportunities");
  const [opps, setOpps] = useState<Opportunity[]>([]);
  const [quotes, setQuotes] = useState<Quote[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [oppForm, setOppForm] = useState({ title: "", stage: "new", valueCents: "", currency: "USD", notes: "" });
  const [quoteForm, setQuoteForm] = useState({ currency: "USD", taxCents: "0", notes: "", validUntil: "", items: [{ description: "", quantity: 1, unitPriceCents: 0 }] as Array<{ description: string; quantity: number; unitPriceCents: number }> });

  const loadOpps = useCallback(async (report = true) => {
    try {
      const r = await api<ListResp<Opportunity>>("/sales/opportunities?limit=50");
      setOpps(r.opportunities || []);
      return null;
    } catch (e) {
      const m = errMsg(e, "Failed to load opportunities.");
      if (report) setErr((prev) => prev ?? m);
      return m;
    }
  }, []);
  const loadQuotes = useCallback(async (report = true) => {
    try {
      const r = await api<ListResp<Quote>>("/sales/quotes?limit=50");
      setQuotes(r.quotes || []);
      return null;
    } catch (e) {
      const m = errMsg(e, "Failed to load quotes.");
      if (report) setErr((prev) => prev ?? m);
      return m;
    }
  }, []);
  const loadAll = useCallback(async () => {
    setLoading(true);
    setErr(null);
    const [oErr, qErr] = await Promise.all([loadOpps(false), loadQuotes(false)]);
    const errors = [oErr, qErr].filter(Boolean) as string[];
    if (errors.length) setErr(errors.join(" "));
    setLoading(false);
  }, [loadOpps, loadQuotes]);
  useEffect(() => { void loadAll(); }, [loadAll]);

  const createOpp = async () => {
    if (!oppForm.title.trim()) { setErr("Opportunity title is required."); return; }
    setBusy(true); setMsg(null); setErr(null);
    try {
      await api("/sales/opportunities", { method: "POST", body: JSON.stringify({ title: oppForm.title.trim(), stage: oppForm.stage, currency: oppForm.currency, valueCents: oppForm.valueCents === "" ? null : Number(oppForm.valueCents), notes: oppForm.notes || null }) });
      setOppForm({ title: "", stage: "new", valueCents: "", currency: "USD", notes: "" });
      setMsg("Opportunity created.");
      await loadOpps();
    } catch (e) { setErr(errMsg(e, "Could not create opportunity.")); } finally { setBusy(false); }
  };

  const updateOppStage = async (id: string, stage: string) => {
    setBusy(true); setMsg(null); setErr(null);
    try { await api(`/sales/opportunities/${id}`, { method: "PATCH", body: JSON.stringify({ stage }) }); await loadOpps(); }
    catch (e) { setErr(errMsg(e, "Could not update opportunity.")); } finally { setBusy(false); }
  };

  const createQuote = async () => {
    const items = quoteForm.items.filter(i => i.description.trim()).map(i => ({ description: i.description.trim(), quantity: Math.max(1, Number(i.quantity)||1), unitPriceCents: Math.max(0, Number(i.unitPriceCents)||0) }));
    if (!items.length) { setErr("Add at least one quote line item."); return; }
    setBusy(true); setMsg(null); setErr(null);
    try {
      await api("/sales/quotes", { method: "POST", body: JSON.stringify({ currency: quoteForm.currency, taxCents: Math.max(0, Number(quoteForm.taxCents)||0), notes: quoteForm.notes || null, validUntil: quoteForm.validUntil || null, items }) });
      setQuoteForm({ currency: "USD", taxCents: "0", notes: "", validUntil: "", items: [{ description: "", quantity: 1, unitPriceCents: 0 }] });
      setMsg("Draft quote created.");
      await loadQuotes();
    } catch (e) { setErr(errMsg(e, "Could not create quote.")); } finally { setBusy(false); }
  };

  const requestSend = async (id: string) => {
    setBusy(true); setMsg(null); setErr(null);
    try {
      const r = await api<{ approval?: unknown }>(`/sales/quotes/${id}/request-send`, { method: "POST", body: JSON.stringify({ reason: "Send quote to customer" }) });
      setMsg(r?.approval ? "Quote send requested; approval required before sending." : "Quote send processed.");
      await loadQuotes();
    } catch (e) { setErr(errMsg(e, "Could not request quote send.")); } finally { setBusy(false); }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Sales"
        description="Track opportunities and draft quotations. Quote sends are approval-gated. 'Send recorded' means the send was approved and recorded internally; no automatic external delivery occurs."
        actions={<button className="btn-secondary" onClick={() => void loadAll()} disabled={loading || busy}>Refresh</button>}
      />
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Sales action failed">{err}</Alert> : null}
      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      <div className="flex flex-wrap gap-2">
        <button className={`btn-secondary ${tab==="opportunities"?"bg-emerald-50 border-emerald-300 text-emerald-800":""}`} onClick={()=>setTab("opportunities")}>Opportunities</button>
        <button className={`btn-secondary ${tab==="quotes"?"bg-emerald-50 border-emerald-300 text-emerald-800":""}`} onClick={()=>setTab("quotes")}>Quotes</button>
      </div>

      {tab === "opportunities" && <div className="space-y-4">
        <section className="card p-4 space-y-3">
          <h2 className="font-semibold">Create opportunity</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="lg:col-span-2"><label className="label">Title</label><input className="input" value={oppForm.title} onChange={e=>setOppForm({...oppForm,title:e.target.value})} placeholder="e.g. Website redesign for Acme" /></div>
            <div><label className="label">Stage</label><select className="input" value={oppForm.stage} onChange={e=>setOppForm({...oppForm,stage:e.target.value})}>{stages.map(s=><option key={s} value={s}>{s}</option>)}</select></div>
            <div><label className="label">Value (cents)</label><input className="input" type="number" min="0" value={oppForm.valueCents} onChange={e=>setOppForm({...oppForm,valueCents:e.target.value})} placeholder="Optional" /></div>
            <div><label className="label">Currency</label><input className="input" value={oppForm.currency} onChange={e=>setOppForm({...oppForm,currency:e.target.value.toUpperCase()})} maxLength={3} /></div>
            <div className="sm:col-span-2 lg:col-span-3"><label className="label">Notes</label><input className="input" value={oppForm.notes} onChange={e=>setOppForm({...oppForm,notes:e.target.value})} placeholder="Optional context" /></div>
          </div>
          <button className="btn-primary" onClick={createOpp} disabled={busy}>Create opportunity</button>
        </section>
        <section className="card p-0 overflow-auto">
          <table className="mobile-records w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Opportunity</th><th>Stage</th><th>Status</th><th>Value</th><th>Updated</th></tr></thead><tbody>
            {loading ? <tr><td colSpan={5} className="p-2"><LoadingState label="Loading opportunities..." /></td></tr> : null}
            {!loading && opps.map((o) => <tr key={o.id} className="border-t"><td className="p-3 font-medium"><div>{o.title}</div>{o.notes && <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">{o.notes}</div>}</td><td data-label="Stage"><select className="input py-1 text-xs w-36" value={o.stage} disabled={busy} onChange={e => void updateOppStage(o.id, e.target.value)} aria-label={`Stage for ${o.title}`}>{stages.map(s => <option key={s} value={s}>{s}</option>)}</select></td><td data-label="Status"><span className="badge bg-slate-100 text-slate-700">{o.status}</span></td><td data-label="Value">{o.valueCents == null ? "—" : formatMoney(o.valueCents, o.currency || "USD")}</td><td data-label="Updated">{formatDate(o.updatedAt)}</td></tr>)}
            {!loading && opps.length === 0 ? <tr><td colSpan={5} className="p-0"><EmptyState title={err ? "Opportunities unavailable" : "No opportunities yet"} description={err ? "We could not load opportunities. Check the error above and refresh." : "Create an opportunity to start tracking your sales pipeline."} action={<button className="btn-secondary" onClick={() => void loadAll()}>Refresh</button>} /></td></tr> : null}
          </tbody></table>
        </section>
      </div>}

      {tab === "quotes" && <div className="space-y-4">
        <section className="card p-4 space-y-3">
          <h2 className="font-semibold">Create draft quote</h2>
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div><label className="label">Currency</label><input className="input" value={quoteForm.currency} onChange={e=>setQuoteForm({...quoteForm,currency:e.target.value.toUpperCase()})} maxLength={3} /></div>
            <div><label className="label">Tax (cents)</label><input className="input" type="number" min="0" value={quoteForm.taxCents} onChange={e=>setQuoteForm({...quoteForm,taxCents:e.target.value})} /></div>
            <div><label className="label">Valid until</label><input className="input" type="date" value={quoteForm.validUntil} onChange={e=>setQuoteForm({...quoteForm,validUntil:e.target.value})} /></div>
            <div className="sm:col-span-2 lg:col-span-4"><label className="label">Notes</label><input className="input" value={quoteForm.notes} onChange={e=>setQuoteForm({...quoteForm,notes:e.target.value})} placeholder="Optional notes for internal/customer context" /></div>
          </div>
          <div className="space-y-2">
            <div className="text-sm font-medium">Line items</div>
            {quoteForm.items.map((item, idx) => <div key={idx} className="grid sm:grid-cols-12 gap-2 items-end border rounded-xl p-3">
              <div className="sm:col-span-6"><label className="label">Description</label><input className="input" value={item.description} onChange={e=>{const items=[...quoteForm.items]; items[idx]={...item,description:e.target.value}; setQuoteForm({...quoteForm,items});}} /></div>
              <div className="sm:col-span-2"><label className="label">Qty</label><input className="input" type="number" min="1" value={item.quantity} onChange={e=>{const items=[...quoteForm.items]; items[idx]={...item,quantity:Number(e.target.value)}; setQuoteForm({...quoteForm,items});}} /></div>
              <div className="sm:col-span-3"><label className="label">Unit (cents)</label><input className="input" type="number" min="0" value={item.unitPriceCents} onChange={e=>{const items=[...quoteForm.items]; items[idx]={...item,unitPriceCents:Number(e.target.value)}; setQuoteForm({...quoteForm,items});}} /></div>
              <div className="sm:col-span-1"><button type="button" aria-label={`Remove line item ${idx + 1}`} className="btn-secondary w-full" onClick={() => setQuoteForm({ ...quoteForm, items: quoteForm.items.filter((_, i) => i !== idx) })} disabled={quoteForm.items.length === 1}>×</button></div>
            </div>)}
            <button className="btn-secondary" onClick={()=>setQuoteForm({...quoteForm,items:[...quoteForm.items,{description:"",quantity:1,unitPriceCents:0}]})}>Add line</button>
          </div>
          <button className="btn-primary" onClick={createQuote} disabled={busy}>Create draft quote</button>
        </section>
        <section className="card p-0 overflow-auto">
          <table className="mobile-records w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Quote</th><th>Status</th><th>Total</th><th>Valid until</th><th>Updated</th><th>Action</th></tr></thead><tbody>
            {loading ? <tr><td colSpan={6} className="p-2"><LoadingState label="Loading quotes..." /></td></tr> : null}
            {!loading && quotes.map((q) => {
              const statusLabel = q.status === "send_recorded" ? "Send recorded (manual, no auto delivery)" : q.status === "pending_approval" ? "Pending approval" : q.status === "approved" ? "Approved (await for execution)" : q.status;
              const canRequestSend = q.status === "draft";
              const canExecuteApproved = q.status === "approved" && !!q.approvalRequestId;
              return <tr key={q.id} className="border-t"><td className="p-3 font-medium">{q.quoteNumber}<div className="text-xs text-slate-500">{(q.items || []).length} item(s)</div></td><td data-label="Status"><span className="badge bg-slate-100 text-slate-700">{statusLabel}</span></td><td data-label="Total">{formatMoney(q.totalCents, q.currency || "USD")}</td><td data-label="Valid until">{q.validUntil || "—"}</td><td data-label="Updated">{formatDate(q.updatedAt)}</td><td data-label="Action">
                {canRequestSend ? <button className="btn-secondary text-xs" disabled={busy} onClick={() => void requestSend(q.id)}>Request send approval</button> : null}
                {canExecuteApproved ? <button className="btn-secondary text-xs" disabled={busy} onClick={async () => { setBusy(true); setMsg(null); setErr(null); try { await api(`/approvals/${q.approvalRequestId}/execute`, { method: "POST", body: JSON.stringify({}) }); setMsg("Approved send recorded (manual). No automatic external delivery."); await loadQuotes(); } catch (e) { setErr(errMsg(e, "Could not execute approved send.")); } finally { setBusy(false); } }}>Record send (execute)</button> : null}
                {q.status === "pending_approval" ? <span className="text-xs text-slate-500">Awaiting approval</span> : null}
                {q.status === "send_recorded" ? <span className="text-xs text-slate-500" title="Send was approved and recorded; external delivery is not automatic.">Recorded</span> : null}
                {!canRequestSend && !canExecuteApproved && q.status !== "pending_approval" && q.status !== "send_recorded" ? <span className="text-xs text-slate-500">No action</span> : null}
              </td></tr>;
            })}
            {!loading && quotes.length === 0 ? <tr><td colSpan={6} className="p-0"><EmptyState title={err ? "Quotes unavailable" : "No quotes yet"} description={err ? "We could not load quotes. Check the error above and refresh." : "Create a draft quote to prepare pricing for a customer. Sending requires approval and a verified channel."} action={<button className="btn-secondary" onClick={() => void loadAll()}>Refresh</button>} /></td></tr> : null}
          </tbody></table>
        </section>
      </div>}
    </div>
  );
}
