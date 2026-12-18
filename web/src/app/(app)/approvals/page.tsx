"use client";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";
import { recordIdFromSearch } from "@/lib/inbox-deep-link";
import { currentOrg, useAuth } from "@/lib/auth";
import { roleCan } from "@/lib/permissions";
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
  requestedByUserId?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  createdAt?: string | null;
  decidedAt?: string | null;
  decisionReason?: string | null;
  executedAt?: string | null;
  expiresAt?: string | null;
  result?: unknown;
  payload?: { preview?: ApprovalPreview; channel?: string | null; [k: string]: unknown } | null;
};
type ApprovalsResponse = { requests?: ApprovalRequest[]; items?: ApprovalRequest[]; total?: number };
type ActResponse = { request?: ApprovalRequest; executed?: boolean; result?: { status?: string; [k: string]: unknown } };

function getErrorMessage(e: unknown, fallback = "Request failed") {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message?: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return fallback;
}

// No explanatory text is generated here: the UI shows only fields recorded
// on the approval request itself (reason, payload preview, audit fields).

type ExecutionInfo = {
  published?: unknown;
  recorded?: unknown;
  delivery?: unknown;
  note?: unknown;
  status?: unknown;
  item?: { recorded?: unknown; publishedAt?: unknown; result?: { published?: unknown; delivery?: unknown; note?: unknown } | null } | null;
};

/**
 * "Executed" is the internal approval status, not proof of external delivery.
 * Describe what the recorded result actually says — for content publish/schedule
 * that is a local scaffold-log record (published=false), never a live post.
 */
function describeExecution(result: unknown, actionType?: string | null): string {
  const r = (result ?? {}) as ExecutionInfo;
  const itemResult = r.item?.result ?? null;
  const isLogRecord = r.published === false || r.recorded === true || r.delivery === "scaffold-log"
    || itemResult?.published === false || itemResult?.delivery === "scaffold-log" || r.item?.recorded === true;
  if (isLogRecord) {
    return "Approved and recorded locally only (scaffold-log) — not posted live to any channel. The approval status is “executed”, which means the internal recording step ran; nothing was published externally.";
  }
  if (r.status === "no_handler") {
    return "Approved, but no executor is registered for this action type — it was marked executed as acknowledged only. Nothing was carried out externally.";
  }
  const note = typeof r.note === "string" && r.note.trim() ? r.note.trim() : null;
  if (note) return `Approved (internal status: executed). ${note}`;
  if (actionType === "content.publish" || actionType === "content.schedule") {
    return "Approved (internal status: executed). This action records content locally; check the recorded result below before assuming anything was posted.";
  }
  return "Approved (internal status: executed). See the recorded result in Audit details for exactly what ran.";
}

function executedLabel(r: ApprovalRequest): string {
  if (r.actionType === "content.publish" || r.actionType === "content.schedule") {
    return "Approved · recorded locally (not posted live)";
  }
  const res = (r.result ?? {}) as ExecutionInfo;
  if (res.status === "no_handler") return "Approved · acknowledged only (no executor)";
  return "Approved · executed & recorded";
}

export default function ApprovalsPage() {
  const { auth } = useAuth();
  const myUserId = auth?.user.id ?? null;
  const myRole = currentOrg(auth)?.role ?? null;
  // Same matrix as navigation and the backend (backend remains authoritative).
  const canManageApprovals = roleCan(myRole, "approval:manage");
  const [items, setItems] = useState<ApprovalRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [total, setTotal] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    setLoaded(false);
    setErr(null);
    try {
      const id = recordIdFromSearch(window.location.search, "approvalId");
      setFocused(Boolean(id));
      if (id) {
        const { request } = await api<{ request: ApprovalRequest }>(`/approvals/${id}`);
        setItems([request]);
        setTotal(null);
      } else {
        const res = await api<ApprovalsResponse>("/approvals?limit=100");
        setItems(res.requests || res.items || []);
        setTotal(typeof res.total === "number" ? res.total : null);
      }
      setLoaded(true);
    } catch (e: unknown) {
      setErr(getErrorMessage(e));
      setItems([]);
      setTotal(null);
      setLoaded(false);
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
      const res = await api<ActResponse>(`/approvals/${id}/${kind}`, { method: "POST", body: JSON.stringify({}) });
      const status = res.request?.status ?? res.result?.status;
      if (kind === "approve") {
        setMsg(describeExecution(res.result, res.request?.actionType));
      } else {
        setMsg(status ? `Request rejected (status: ${status}).` : "Request rejected.");
      }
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
        description="Important actions are recorded here with their recorded reason, payload preview (when present), and audit details. You can approve or reject pending requests."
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
        <div className="card p-4 bg-amber-50"><div className="text-sm text-slate-600">Pending (loaded sample)</div><div className="text-2xl font-semibold">{loaded ? pendingCount : "—"}</div><div className="text-xs text-slate-500 mt-1">{loaded ? (focused ? "Focused request only" : `Counted over ${items.length} loaded request(s)`) : "Not loaded yet"}</div></div>
        <div className="card p-4 bg-emerald-50"><div className="text-sm text-slate-600">Executed/approved (loaded sample)</div><div className="text-2xl font-semibold">{loaded ? items.filter((r) => r.status === "executed" || r.status === "approved").length : "—"}</div><div className="text-xs text-slate-500 mt-1">{loaded ? (focused ? "Focused request only" : `Counted over ${items.length} loaded request(s)`) : "Not loaded yet"}</div></div>
        <div className="card p-4 bg-slate-50"><div className="text-sm text-slate-600">Loaded requests</div><div className="text-2xl font-semibold">{loaded ? items.length : "—"}</div><div className="text-xs text-slate-500 mt-1">{loaded ? (typeof total === "number" ? `Showing ${items.length} loaded of ${total} total (limit 100)` : "Loaded sample only (limit 100)") : "Not loaded yet"}</div></div>
      </div>

      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Could not load or update approvals">{err}</Alert> : null}

      <div className="grid gap-4">
        {loading ? <div className="card"><LoadingState label="Loading approvals..." /></div> : null}
        {!loading && shown.length === 0 ? (
          <div className="card">
            <EmptyState
              title={err ? "Approvals unavailable" : "No approval requests"}
              description={err ? "We could not load approval requests. Fix the issue above and refresh." : "When an important action is proposed for approval, it appears here with its recorded details and payload."}
              action={<button className="btn-secondary" onClick={() => void load()}>Refresh</button>}
            />
          </div>
        ) : null}
        {shown.map((r)=> {
          const preview = r.payload?.preview;
          const risk = r.riskLevel || r.risk_level;
          // Mirror the server rule exactly: owners/admins/managers decide;
          // non-owner requesters cannot decide their own request (owners may,
          // and the decision is audited server-side as self-approval).
          const isApproverRole = canManageApprovals;
          const isOwnRequest = Boolean(r.requestedByUserId && myUserId && r.requestedByUserId === myUserId);
          const canDecide = isApproverRole && !(isOwnRequest && myRole !== "owner");
          return (
          <div key={r.id} className="card p-5">
            <div className="flex flex-col xl:flex-row xl:items-start xl:justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-semibold">{r.title || "—"}</h3>
                  <span className={`badge ${r.status==='pending'?'bg-amber-100 text-amber-700':r.status==='approved'||r.status==='executed'?'bg-emerald-100 text-emerald-700':r.status==='rejected'?'bg-rose-100 text-rose-700':'bg-slate-100 text-slate-700'}`}>{r.status || "—"}</span>
                  {risk && <span className="badge bg-slate-100 text-slate-700">{risk}</span>}
                  <span className="badge bg-emerald-50 text-emerald-700 border border-emerald-200">{r.actionType || "—"}</span>
                  {r.requestedBySource && <span className="badge bg-emerald-50 text-emerald-700 border border-emerald-200">source: {r.requestedBySource}</span>}
                </div>

                {r.reason && (
                  <div className="rounded-xl border bg-white p-3">
                    <div className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">Reason recorded</div>
                    <p className="text-sm text-slate-700">{r.reason}</p>
                  </div>
                )}

                {preview && (
                  <div className="rounded-xl border bg-white p-3 text-sm">
                    <div className="font-medium text-slate-800 mb-1">Preview (as recorded)</div>
                    <div className="text-slate-600">Recipients: <b>{preview.recipientCount ?? '—'}</b> · Skipped: <b>{preview.skippedCount ?? '—'}</b> · Channel: {preview.channel || r.payload?.channel || '—'}</div>
                    {preview.template && <div className="text-slate-600">Template: {preview.template.name || '—'} ({preview.template.languageCode || '—'})</div>}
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
                    <div><span className="font-medium text-slate-700">Expires:</span> {r.expiresAt ? new Date(r.expiresAt).toLocaleString() : '—'}</div>
                  </div>
                  {r.result != null && <pre className="mt-2 bg-slate-950 text-slate-100 rounded-xl p-3 overflow-auto max-h-48">{JSON.stringify(r.result, null, 2)}</pre>}
                  {r.payload && <pre className="mt-2 bg-slate-100 text-slate-800 rounded-xl p-3 overflow-auto max-h-48">{JSON.stringify(r.payload, null, 2)}</pre>}
                </details>
              </div>

               <div className="flex flex-wrap gap-2 xl:shrink-0 xl:flex-col">
                {r.status === "pending" ? (canDecide ? (<>
                  <button className="btn-primary" disabled={busyId !== null} onClick={() => void act(r.id, "approve")}>{busyId === `${r.id}:approve` ? "Approving..." : (r.actionType === "content.publish" || r.actionType === "content.schedule") ? "Approve & record locally" : "Approve & execute"}</button>
                  <button className="btn-secondary" disabled={busyId !== null} onClick={() => void act(r.id, "reject")}>{busyId === `${r.id}:reject` ? "Rejecting..." : "Reject"}</button>
                  {(r.actionType === "content.publish" || r.actionType === "content.schedule") && <div className="text-xs text-slate-500 max-w-[260px]">Records locally (scaffold-log) only — this does not post live to any channel.</div>}
                </>) : <div className="text-sm text-slate-600 px-2 py-1 max-w-[260px]">{!isApproverRole ? "Only owners, admins or managers can decide this request." : "You requested this — another approver must decide it. (Workspace owners may decide their own requests.)"}</div>) : <div className="text-sm text-slate-500 px-2 py-1">{r.status === "executed" ? executedLabel(r) : r.status === "approved" ? "Approved" : r.status === "rejected" ? "Rejected" : "No actions available"}</div>}
              </div>
            </div>
          </div>
        );})}
      </div>
    </div>
  );
}
