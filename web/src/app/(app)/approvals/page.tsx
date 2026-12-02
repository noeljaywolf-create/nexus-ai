"use client";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";
import { recordIdFromSearch } from "@/lib/inbox-deep-link";
import Link from "next/link";

type ApprovalPreview = {
  recipientCount?: number | null;
  skippedCount?: number | null;
  channel?: string | null;
  template?: { name?: string; languageCode?: string } | null;
  notes?: string[];
};
type ApprovalRequest = {
  id: string;
  title?: string | null;
  status?: string | null;
  actionType?: string | null;
  riskLevel?: string | null;
  risk_level?: string | null;
  reason?: string | null;
  requestedBySource?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  createdAt?: string | null;
  decidedAt?: string | null;
  decisionReason?: string | null;
  executedAt?: string | null;
  result?: unknown;
  payload?: { preview?: ApprovalPreview; channel?: string | null; [k: string]: unknown } | null;
};
type ApprovalsResponse = { requests?: ApprovalRequest[]; items?: ApprovalRequest[] };

function getErrorMessage(e: unknown, fallback = "Request failed") {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message?: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return fallback;
}

function explain(r: ApprovalRequest) {
  const risk = r.riskLevel || r.risk_level || "medium";
  const src = r.requestedBySource || "ai";
  const preview = r.payload?.preview;
  const impact: string[] = [];
  if (preview?.recipientCount != null) impact.push(`Will reach ~${preview.recipientCount} eligible recipient(s)${preview.skippedCount ? ` (${preview.skippedCount} skipped by consent/eligibility).` : "."}`);
  if (r.actionType === "content.publish" || r.actionType === "content.schedule") impact.push("Publishes/schedules content to the selected channel and audience.");
  if (String(r.actionType || "").startsWith("ads.")) impact.push("May create/manage ads or change spend/delivery within connected accounts.");
  if (r.actionType === "learning.apply") impact.push("Activates a governed learning (knowledge/playbook/example) so future AI replies/assist can use it.");
  if (!impact.length) impact.push("Executes the proposed action within the system and connected services (where enabled).");
  const why = r.reason || (r.actionType === "learning.apply"
    ? "Applying learned knowledge changes how the AI behaves and requires human approval and audit."
    : (risk === "high" || risk === "critical" ? "High-impact or risky action requires human approval by policy." : "Policy requires approval for this action."));
  const checks = [
    `Risk assessed as ${String(risk).toUpperCase()}.`,
    `Requested by ${src} and recorded for audit.`,
    preview ? "Pre-execution preview/simulation available (recipients/eligibility/notes)." : "No pre-execution preview attached; review payload before approving.",
    r.actionType === "campaign.broadcast" ? "Consent/opt-out and eligibility enforced at execution time." : r.actionType === "learning.apply" ? "Only approved, auditable learnings become active and influence AI context." : "Policy and permissions enforced at execution time.",
  ];
  const onApprove = r.actionType === "campaign.broadcast"
    ? "Approve & execute will queue eligible messages (or create execution per policy). Delivery depends on provider/template status."
    : r.actionType === "learning.apply"
      ? "Approve & execute will activate this learning so the AI can use it in future responses (auditable, reversible by archiving)."
      : "Approve & execute will perform the action now (or per policy) and record the outcome.";
  return { why, impact, checks, onApprove };
}

export default function ApprovalsPage() {
  const [items, setItems] = useState<ApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const id = recordIdFromSearch(window.location.search, "approvalId");
      setFocused(Boolean(id));
      if (id) {
        const { request } = await api<{ request: ApprovalRequest }>(`/approvals/${id}`);
        setItems([request]);
      } else {
        const res = await api<ApprovalsResponse>("/approvals?limit=100");
        setItems(res.requests || res.items || []);
      }
    } catch (e: unknown) {
      setErr(getErrorMessage(e));
      setItems([]);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const act = async (id: string, kind: "approve" | "reject") => {
    setBusyId(`${id}:${kind}`);
    setMsg(null);
    setErr(null);
    try {
      await api(`/approvals/${id}/${kind}`, { method: "POST", body: JSON.stringify({}) });
      setMsg(`Request ${kind}d${kind === "approve" ? " and executed (if applicable)" : ""}.`);
      await load();
    } catch (e: unknown) {
      setErr(getErrorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const shown = useMemo(() => filter === "all" ? items : items.filter((r)=> (filter === "pending" ? r.status === "pending" : r.status !== "pending")), [items, filter]);
  const pendingCount = items.filter((r)=>r.status === "pending").length;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Governed approvals"
        description="Autonomous where safe, accountable where it matters. Important actions are previewed, explainable, and fully audited — you approve, reject, or let policy decide."
        actions={
          <div className="flex flex-wrap gap-2 items-center">
            {focused && <Link href="/approvals" className="btn-secondary" onClick={() => {
              window.history.replaceState(null, "", "/approvals");
              setFilter("all");
              void load();
            }}>All approvals</Link>}
            <select aria-label="Filter approvals" className="input w-40" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">All</option>
              <option value="pending">Pending</option>
              <option value="decided">Decided</option>
            </select>
            <button className="btn-secondary" onClick={() => void load()} disabled={loading}>Refresh</button>
          </div>
        }
      />

      <div className="grid sm:grid-cols-3 gap-3">
        <div className="card p-4 bg-amber-50"><div className="text-sm text-slate-600">Pending decisions</div><div className="text-2xl font-semibold">{pendingCount}</div><div className="text-xs text-slate-500 mt-1">Awaiting human mandate</div></div>
        <div className="card p-4 bg-emerald-50"><div className="text-sm text-slate-600">Executed/approved</div><div className="text-2xl font-semibold">{items.filter((r) => r.status === "executed" || r.status === "approved").length}</div><div className="text-xs text-slate-500 mt-1">Authorized actions</div></div>
        <div className="card p-4 bg-slate-50"><div className="text-sm text-slate-600">Trust trail</div><div className="text-2xl font-semibold">{items.length}</div><div className="text-xs text-slate-500 mt-1">Auditable requests (recent)</div></div>
      </div>

      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Could not load or update approvals">{err}</Alert> : null}

      <div className="grid gap-4">
        {loading ? <div className="card"><LoadingState label="Loading approvals..." /></div> : null}
        {!loading && shown.length === 0 ? (
          <div className="card">
            <EmptyState
              title={err ? "Approvals unavailable" : "No approval requests"}
              description={err ? "We could not load approval requests. Fix the issue above and refresh." : "When the AI or an operator proposes an important action (broadcasts, publishing, ads/spend), it appears here with preview, impact, and rationale."}
              action={<button className="btn-secondary" onClick={() => void load()}>Refresh</button>}
            />
          </div>
        ) : null}
        {shown.map((r)=> {
          const x = explain(r);
          const preview = r.payload?.preview;
          return (
          <div key={r.id} className="card p-5">
            <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-semibold">{r.title}</h3>
                  <span className={`badge ${r.status==='pending'?'bg-amber-100 text-amber-700':r.status==='approved'||r.status==='executed'?'bg-emerald-100 text-emerald-700':r.status==='rejected'?'bg-rose-100 text-rose-700':'bg-slate-100 text-slate-700'}`}>{r.status}</span>
                  <span className="badge bg-slate-100 text-slate-700">{r.riskLevel || r.risk_level || 'risk'}</span>
                  <span className="badge bg-teal-50 text-teal-700 border border-teal-200">{r.actionType}</span>
                  <span className="badge bg-indigo-50 text-indigo-700 border border-indigo-200">source: {r.requestedBySource || '—'}</span>
                </div>

                <div className="grid md:grid-cols-2 gap-3">
                  <div className="rounded-xl border bg-white p-3">
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Why approval is needed</div>
                    <p className="text-sm text-slate-700">{x.why}</p>
                  </div>
                  <div className="rounded-xl border bg-white p-3">
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Expected impact</div>
                    <ul className="text-sm text-slate-700 list-disc pl-5 space-y-1">{x.impact.map((t,i)=><li key={i}>{t}</li>)}</ul>
                  </div>
                </div>

                <div className="rounded-xl border bg-slate-50 p-3">
                  <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Checks & safeguards</div>
                  <ul className="text-sm text-slate-600 list-disc pl-5 space-y-1">{x.checks.map((t,i)=><li key={i}>{t}</li>)}</ul>
                  <div className="text-xs text-slate-500 mt-2"><span className="font-medium text-slate-700">On approve:</span> {x.onApprove}</div>
                </div>

                {preview && (
                  <div className="rounded-xl border bg-white p-3 text-sm">
                    <div className="font-medium text-slate-800 mb-1">Simulation / preview</div>
                    <div className="text-slate-600">Recipients: <b>{preview.recipientCount ?? '—'}</b> · Skipped: <b>{preview.skippedCount ?? 0}</b> · Channel: {preview.channel || r.payload?.channel || '—'}</div>
                    {preview.template && <div className="text-slate-600">Template: {preview.template.name} ({preview.template.languageCode})</div>}
                    {Array.isArray(preview.notes) && <ul className="mt-2 list-disc pl-5 text-xs text-slate-500 space-y-1">{preview.notes.map((n,i)=><li key={i}>{n}</li>)}</ul>}
                  </div>
                )}

                <details className="text-xs text-slate-500">
                  <summary className="cursor-pointer hover:text-slate-700">Audit details & payload</summary>
                  <div className="mt-2 grid sm:grid-cols-2 gap-2">
                    <div><span className="font-medium text-slate-700">Resource:</span> {r.resourceType || '—'} {r.resourceId ? `· ${String(r.resourceId).slice(0,8)}`:''}</div>
                    <div><span className="font-medium text-slate-700">Created:</span> {r.createdAt ? new Date(r.createdAt).toLocaleString() : '—'}</div>
                    <div><span className="font-medium text-slate-700">Decided:</span> {r.decidedAt ? new Date(r.decidedAt).toLocaleString() : '—'} {r.decisionReason ? `· ${r.decisionReason}`:''}</div>
                    <div><span className="font-medium text-slate-700">Executed:</span> {r.executedAt ? new Date(r.executedAt).toLocaleString() : '—'}</div>
                  </div>
                  {r.result != null && <pre className="mt-2 bg-slate-950 text-slate-100 rounded-xl p-3 overflow-auto max-h-48">{JSON.stringify(r.result, null, 2)}</pre>}
                  {r.payload && <pre className="mt-2 bg-slate-100 text-slate-800 rounded-xl p-3 overflow-auto max-h-48">{JSON.stringify(r.payload, null, 2)}</pre>}
                </details>
              </div>

               <div className="flex flex-wrap gap-2 xl:shrink-0 xl:flex-col">
                {r.status === "pending" ? (<>
                  <button className="btn-primary" disabled={busyId !== null} onClick={() => void act(r.id, "approve")}>{busyId === `${r.id}:approve` ? "Approving..." : "Approve & execute"}</button>
                  <button className="btn-secondary" disabled={busyId !== null} onClick={() => void act(r.id, "reject")}>{busyId === `${r.id}:reject` ? "Rejecting..." : "Reject"}</button>
                </>) : <div className="text-sm text-slate-500 px-2 py-1">{r.status === "executed" ? "Executed & recorded" : r.status === "approved" ? "Approved" : r.status === "rejected" ? "Rejected" : "No actions available"}</div>}
              </div>
            </div>
          </div>
        );})}
      </div>
    </div>
  );
}
