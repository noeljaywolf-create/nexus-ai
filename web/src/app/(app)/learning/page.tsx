"use client";
import { useEffect, useState } from "react";
import { api, formatDate } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";

type KnowledgeItem = { id: string; itemType: string; title: string; content: string; status: string; source: string; approvalRequestId?: string | null; appliedAt?: string | null; rejectedReason?: string | null; createdAt: string; updatedAt: string; metadata?: Record<string, unknown> };
type FeedbackItem = { id: string; kind?: string; signal?: string | null; outcome?: string | null; originalText?: string | null; finalText?: string | null; createdAt?: string | null };
type KnowledgeResponse = { items?: KnowledgeItem[] };
type FeedbackResponse = { items?: FeedbackItem[] };
type SaveKnowledgeResponse = { approval?: unknown; executed?: boolean };

function getErrorMessage(e: unknown, fallback: string) {
  if (e && typeof e === "object") {
    const obj = e as { message?: unknown; data?: { error?: unknown } };
    if (typeof obj.data?.error === "string") return obj.data.error;
    if (typeof obj.message === "string") return obj.message;
  }
  return fallback;
}

export default function LearningPage() {
  const [items, setItems] = useState<KnowledgeItem[]>([]);
  const [feedback, setFeedback] = useState<FeedbackItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ itemType: "knowledge", title: "", content: "", requestApproval: true });

  const load = async () => {
    setLoading(true); setErr(null);
    try {
      const [k, f] = await Promise.allSettled([
        api<KnowledgeResponse>("/learning/knowledge?limit=100"),
        api<FeedbackResponse>("/learning/feedback?limit=30"),
      ]);
      const errors: string[] = [];
      if (k.status === "fulfilled") setItems(k.value.items || []);
      else { setItems([]); errors.push(getErrorMessage(k.reason, "Failed to load knowledge")); }
      if (f.status === "fulfilled") setFeedback(f.value.items || []);
      else { setFeedback([]); errors.push(getErrorMessage(f.reason, "Failed to load feedback")); }
      if (errors.length) setErr(errors.join(" "));
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to load learning data")); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const propose = async () => {
    if (!form.title.trim() || !form.content.trim()) { setErr("Title and content are required."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      const res = await api<SaveKnowledgeResponse>("/learning/knowledge", { method: "POST", body: JSON.stringify({ itemType: form.itemType, title: form.title.trim(), content: form.content.trim(), source: "manual", requestApproval: form.requestApproval }) });
      if (res.approval) setMsg("Learning proposed and approval requested. Review it in Approvals before it can influence AI behavior.");
      else if (res.executed) setMsg("Learning applied (policy allowed). It is now active and can inform future AI responses.");
      else setMsg("Learning saved as a proposal. Request approval when you want it applied.");
      setForm({ itemType: "knowledge", title: "", content: "", requestApproval: true });
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to save")); }
    finally { setBusy(false); }
  };

  const requestApproval = async (id: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try {
      const res = await api<SaveKnowledgeResponse>(`/learning/knowledge/${id}/request-approval`, { method: "POST", body: JSON.stringify({}) });
      if (res.approval) setMsg("Approval requested. The learning will only become active after approval (and execution).");
      else if (res.executed) setMsg("Learning applied and is now active.");
      else setMsg("Request submitted.");
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to request approval")); }
    finally { setBusy(false); }
  };

  const archive = async (id: string) => {
    setBusy(true); setErr(null); setMsg(null);
    try { await api(`/learning/knowledge/${id}/archive`, { method: "POST", body: JSON.stringify({}) }); setMsg("Learning archived (no longer active)."); await load(); }
    catch (e: unknown) { setErr(getErrorMessage(e, "Failed to archive")); }
    finally { setBusy(false); }
  };

  const badge = (status: string) => {
    const cls = status === "active" ? "bg-emerald-100 text-emerald-700" : status === "proposed" ? "bg-amber-100 text-amber-700" : status === "approved" ? "bg-emerald-100 text-emerald-700" : status === "rejected" ? "bg-rose-100 text-rose-700" : "bg-slate-100 text-slate-700";
    return <span className={`badge ${cls}`}>{status}</span>;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Knowledge base & learning (governed)"
        description={<>Add business knowledge, FAQs, policies, and playbooks the assistant can use, and capture improvements from real work. Every applied change is <b>approved, auditable, and reversible</b> (no uncontrolled self-training). Active approved entries are included in assistant context.</>}
        actions={<button className="btn-secondary" onClick={() => void load()} disabled={loading || busy}>Refresh</button>}
      />
      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Learning action failed">{err}</Alert> : null}

      <div className="grid lg:grid-cols-3 gap-6">
        <section className="card p-5 space-y-4 lg:col-span-1">
          <h2 className="font-semibold">Add knowledge / FAQ</h2>
          <p className="text-sm text-slate-500">Add facts, FAQs, policies, or playbooks the assistant should follow. Applying to AI is approval-gated (governed and auditable). Keep entries clear, accurate, and international (multi-market) where relevant.</p>
          <div>
            <label className="label">Type</label>
            <select className="input" value={form.itemType} onChange={e => setForm({ ...form, itemType: e.target.value })}>
              <option value="knowledge">Knowledge / FAQ (facts, services, pricing, hours)</option>
              <option value="policy_note">Policy (refunds, bookings, delivery, terms)</option>
              <option value="playbook">Playbook (how to handle situations)</option>
              <option value="example">Example (good answer / correction)</option>
            </select>
          </div>
          <div><label className="label">Title</label><input className="input" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="e.g. Pricing & quotes FAQ" /></div>
          <div><label className="label">Content / guidance</label><textarea className="input min-h-[140px]" value={form.content} onChange={e => setForm({ ...form, content: e.target.value })} placeholder="Write specific, accurate information (what you offer, hours, policies, pricing rules, common Q&A). Avoid secrets. The assistant will use this to answer without guessing." /></div>
          <label className="flex items-center gap-2 text-sm text-slate-700"><input type="checkbox" checked={form.requestApproval} onChange={e => setForm({ ...form, requestApproval: e.target.checked })} /> Request approval now (recommended)</label>
          <button className="btn-primary w-full" onClick={propose} disabled={busy}>{busy ? "Saving..." : "Save entry"}</button>
          <div className="text-xs text-slate-500">Tip: add hours, service areas, pricing/how quotes work, delivery/booking/refund policies, and common FAQs. Active approved entries are injected into AI replies/assist context. You can archive any entry to stop using it.</div>
        </section>

        <section className="space-y-6 lg:col-span-2">
          <div className="card p-5">
            <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Knowledge & playbooks</h2><span className="text-xs text-slate-500">Proposed and active learnings</span></div>
            {loading ? <LoadingState label="Loading knowledge..." /> : items.length === 0 ? (
              <EmptyState
                title={err ? "Learning data unavailable" : "No learnings yet"}
                description={err ? "We could not load learning data. Check the error above and refresh." : "Propose knowledge, playbooks, or corrected examples — once approved, they guide the AI using real-world feedback."}
                action={<button className="btn-secondary" onClick={() => void load()}>Refresh</button>}
              />
            ) : (
              <div className="space-y-3">
                {items.map((it) => (
                  <div key={it.id} className="border rounded-xl p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium">{it.title}</div>
                        <div className="text-xs text-slate-500">{it.itemType} · source: {it.source}{it.appliedAt ? ` · applied ${formatDate(it.appliedAt)}` : ""}</div>
                      </div>
                      <div className="flex gap-2 flex-wrap justify-end">{badge(it.status)}</div>
                    </div>
                    <p className="text-sm text-slate-700 whitespace-pre-wrap">{it.content}</p>
                    {it.rejectedReason && <div className="text-xs text-rose-700">Rejected: {it.rejectedReason}</div>}
                    <div className="flex flex-wrap gap-2 pt-1">
                      {(it.status === "proposed") && <button className="btn-primary text-xs" onClick={() => requestApproval(it.id)} disabled={busy}>Request approval</button>}
                      {it.status !== "archived" && <button className="btn-secondary text-xs" onClick={() => archive(it.id)} disabled={busy}>Archive</button>}
                      {it.approvalRequestId && <span className="text-xs text-slate-500 self-center">Approval: {it.approvalRequestId.slice(0, 8)}… (see Approvals)</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="card p-5">
            <div className="flex items-center justify-between mb-3"><h2 className="font-semibold">Recent feedback & outcomes</h2><span className="text-xs text-slate-500">Captured from real work (auditable)</span></div>
            {loading ? <LoadingState label="Loading feedback..." /> : feedback.length === 0 ? (
              <EmptyState
                title={err ? "Feedback unavailable" : "No feedback captured yet"}
                description={err ? "We could not load feedback. Check the error above and refresh." : "Rate AI assist suggestions, record corrections, and log outcomes from conversations to build a governed learning loop."}
                action={<button className="btn-secondary" onClick={() => void load()}>Refresh</button>}
              />
            ) : (
              <div className="space-y-2">
                {feedback.map((f) => (
                  <div key={f.id} className="border rounded-xl p-3 text-sm">
                    <div className="flex items-center justify-between gap-2"><div className="font-medium">{f.kind}{f.signal ? ` · ${f.signal}` : ""}</div><div className="text-xs text-slate-500">{formatDate(f.createdAt)}</div></div>
                    {f.outcome && <div className="text-slate-700 mt-1">Outcome: {f.outcome}</div>}
                    {(f.originalText || f.finalText) && <div className="mt-1 text-slate-600"><span className="text-slate-500">Original:</span> {f.originalText ? String(f.originalText).slice(0, 160) : "-"}{f.finalText ? <> <span className="text-slate-500">→ Final:</span> {String(f.finalText).slice(0, 160)}</> : null}</div>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
