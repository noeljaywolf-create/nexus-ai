"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api, formatDate } from "@/lib/api";
import { Alert, EmptyState } from "@/components/ui";
import type { ExceptionQueue, ExceptionSignal } from "../../../../../src/modules/operations/exceptions.model";

const signalNames: Record<ExceptionSignal, string> = {
  waiting_customer: "Customer waiting", human_handoff: "Human review", delivery_unknown: "Delivery uncertain",
  delivery_failed: "Delivery failed", unassigned: "No owner", inactive: "Inactive for 24 hours",
};
const control = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600";

export default function OperationsPage() {
  const [queue, setQueue] = useState<ExceptionQueue | null>(null);
  const [signal, setSignal] = useState("");
  const [owner, setOwner] = useState("all");
  const [priority, setPriority] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null); setQueue(null);
    const params = new URLSearchParams({ limit: "50", owner });
    if (signal) params.set("signal", signal);
    if (priority) params.set("priority", priority);
    api<{ exceptions: ExceptionQueue }>(`/operations/exceptions?${params}`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setQueue(data.exceptions); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not load the workspace."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [signal, owner, priority, refresh]);

  return <div className="mx-auto min-w-0 max-w-6xl space-y-6 text-slate-900">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-emerald-800">Staff workspace · review only</p>
        <h1 className="mt-2 text-2xl font-semibold sm:text-3xl">Put exceptions first.</h1>
        <p className="mt-2 max-w-2xl text-sm text-slate-600">See who needs a person, why the work surfaced, and what is safe to do next. Opening this workspace never sends a message or resumes AI.</p></div>
      <div className="flex w-full flex-wrap gap-2 sm:w-auto"><Link href="/inbox" className="btn-secondary focus-visible:ring-2 focus-visible:ring-emerald-600">Open inbox</Link>
        <button type="button" disabled={loading} onClick={() => setRefresh(value => value + 1)} className="btn-primary cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-emerald-600">{loading ? "Refreshing…" : "Refresh evidence"}</button></div>
    </header>

    <details className="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3 text-sm text-slate-700">
      <summary className="font-medium text-amber-900">Delivery safety guidance</summary>
      <p className="mt-2">An unknown send may already have reached the customer. Reconcile delivery before considering another send. Human handoffs stay under human control; there are no resend or resume shortcuts here.</p>
    </details>

    <section aria-label="Filter exceptions" className="card flex flex-col gap-4 p-4 sm:flex-row sm:flex-wrap sm:items-end">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium sm:min-w-48">What needs attention
        <select value={signal} onChange={event => setSignal(event.target.value)} className={control}><option value="">All exceptions</option>
          {Object.entries(signalNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium sm:min-w-40">Owner
        <select value={owner} onChange={event => setOwner(event.target.value)} className={control}><option value="all">Anyone</option><option value="mine">Assigned to me</option><option value="unassigned">Unassigned</option></select></label>
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium sm:min-w-40">Priority
        <select value={priority} onChange={event => setPriority(event.target.value)} className={control}><option value="">All priorities</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select></label>
    </section>

    <div aria-live="polite" role="status" className="text-sm text-slate-600">
      {loading ? "Loading recorded evidence…" : queue ? `${queue.summary.total} displayed · ${queue.summary.high} high priority · Snapshot ${formatDate(queue.generatedAt)}` : "Workspace unavailable"}
    </div>
    {error && <Alert variant="error" title="We could not load these exceptions" action={<button type="button" className="btn-secondary text-xs" onClick={() => setRefresh(value => value + 1)}>Retry</button>}><p>{error}</p><p className="mt-1">This is not an empty queue. Check your connection or organization access, then refresh.</p></Alert>}
    {queue && <>
      <section aria-label="Coverage and ordering" className="card p-4 text-sm text-slate-600">
        <p>{queue.coverage.scope}</p>
        <p className="mt-2">Order: overdue customer replies, uncertain delivery, human review, failed delivery, other waiting customers, then unassigned and inactive work. Oldest evidence first within each group.</p>
        {queue.coverage.possiblyTruncated && <p className="mt-2 font-semibold text-amber-900">This is a bounded snapshot, not your entire backlog. More items may exist outside these results.</p>}
        <details className="mt-3"><summary className="cursor-pointer font-medium text-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-600">What this view cannot tell you</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">{queue.coverage.limitations.map(limit => <li key={limit}>{limit}</li>)}</ul></details>
      </section>
      {queue.items.length === 0 && <EmptyState title="No matching exceptions in this snapshot" description="Try broader filters or open the inbox. This does not confirm that every customer has been helped." action={<Link href="/inbox" className="btn-secondary text-xs">Open inbox</Link>} className="card" />}
      <ol className="space-y-4" aria-label="Prioritized exceptions">
        {queue.items.map(item => <li key={item.id} className="card overflow-hidden p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0"><h2 className="break-words text-lg font-semibold">{item.title}</h2>
              <div className="mt-2 flex flex-wrap gap-2">{item.signals.map(value => <span key={value} className="rounded-full border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-700">{signalNames[value]}</span>)}</div></div>
            <span className={`rounded-full px-3 py-1 text-xs font-semibold ${item.priority === "high" ? "bg-rose-100 text-rose-900" : item.priority === "medium" ? "bg-amber-100 text-amber-950" : "bg-slate-100 text-slate-800"}`}>{item.priority} priority</span>
          </div>
          {item.signals.includes("delivery_unknown") && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">Delivery uncertain: this message may already have reached the customer. Inspect provider evidence before considering another send.</p>}
          <h3 className="mt-4 text-sm font-semibold">Why this surfaced</h3><p className="mt-1 text-sm leading-relaxed text-slate-700">{item.reason}</p>
          {item.sla.ageMinutes !== null && <p className="mt-2 text-sm text-slate-600">At least {item.sla.ageMinutes} minutes since the latest customer message · reply target {item.sla.state === "overdue" ? "exceeded" : item.sla.state === "due_soon" ? "due soon" : "not yet due"}</p>}
          <div className="mt-4 rounded-lg border border-emerald-100 bg-emerald-50 p-3"><h3 className="text-sm font-semibold text-emerald-950">Safe next step</h3><p className="mt-1 text-sm text-emerald-950">{item.suggestedAction}</p></div>
          <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
            <details className="min-w-0 flex-1"><summary className="cursor-pointer text-sm font-medium text-emerald-800 focus-visible:ring-2 focus-visible:ring-emerald-600">Inspect recorded evidence</summary>
              <dl className="mt-3 space-y-3 text-sm">{item.evidence.map((fact, index) => <div key={`${fact.label}-${index}`}><dt className="font-medium">{fact.label}</dt><dd className="break-all text-slate-600">{fact.value}{fact.recordedAt && <> · <time dateTime={fact.recordedAt}>{formatDate(fact.recordedAt)}</time></>}</dd></div>)}</dl>
              <p className="mt-3 text-xs text-slate-600">Conversation updated {formatDate(item.updatedAt)}. This is not a handoff start timestamp. Message bodies and provider payloads are deliberately omitted.</p>
            </details>
            <Link href={item.href} className="btn-primary shrink-0 focus-visible:ring-2 focus-visible:ring-emerald-600" aria-label={`Review conversation: ${item.title}`}>Review conversation</Link>
          </div>
        </li>)}
      </ol>
    </>}
  </div>;
}
