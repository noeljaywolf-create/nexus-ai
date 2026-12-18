import type { ReactNode } from "react";

/**
 * Data-integrity states (product-wide policy). A value is only "verified"
 * when it came from the authoritative source for the stated period;
 * missing data is never rendered as zero.
 */
export type DataState = "verified" | "partial" | "estimated" | "pending" | "unavailable" | "stale" | "error" | "disconnected";

const STATE_META: Record<DataState, { label: string; className: string }> = {
  verified: { label: "Verified", className: "bg-emerald-50 text-emerald-700 ring-emerald-200" },
  partial: { label: "Partial", className: "bg-amber-50 text-amber-800 ring-amber-200" },
  estimated: { label: "Estimated", className: "bg-violet-50 text-violet-700 ring-violet-200" },
  pending: { label: "Pending", className: "bg-slate-100 text-slate-600 ring-slate-200" },
  unavailable: { label: "Unavailable", className: "bg-slate-100 text-slate-600 ring-slate-200" },
  stale: { label: "Stale", className: "bg-amber-50 text-amber-800 ring-amber-200" },
  error: { label: "Error", className: "bg-rose-50 text-rose-700 ring-rose-200" },
  disconnected: { label: "Disconnected", className: "bg-rose-50 text-rose-700 ring-rose-200" },
};

export function DataStateBadge({ state, detail }: { state: DataState; detail?: string }) {
  const meta = STATE_META[state];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${meta.className}`} title={detail}>
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />
      {meta.label}{detail ? <span className="font-normal opacity-80">{" · "}{detail}</span> : null}
    </span>
  );
}

/**
 * Traceable origin for an important metric: definition, source system,
 * period, method, sync time and completeness. Rendered as an accessible
 * disclosure so the figure can always be reproduced from its records.
 */
export interface Provenance {
  metric: string;
  definition: string;
  source: string;
  period: string;
  method: string;
  lastSync?: string | null;
  completeness?: string;
  attribution?: string;
}

export function MetricProvenance({ provenance, children }: { provenance: Provenance; children?: ReactNode }) {
  const p = provenance;
  return (
    <details className="group text-[11px] text-slate-500">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded px-1 py-0.5 hover:bg-slate-100 hover:text-slate-700" aria-label={`About ${p.metric}`}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8v.5"/></svg>
        {children ?? "source & method"}
      </summary>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg border bg-white p-2 text-left">
        <dt className="font-semibold">Metric</dt><dd>{p.metric}</dd>
        <dt className="font-semibold">Definition</dt><dd>{p.definition}</dd>
        <dt className="font-semibold">Source</dt><dd>{p.source}</dd>
        <dt className="font-semibold">Period</dt><dd>{p.period}</dd>
        <dt className="font-semibold">Method</dt><dd>{p.method}</dd>
        {p.lastSync ? <><dt className="font-semibold">Last sync</dt><dd>{p.lastSync}</dd></> : null}
        {p.completeness ? <><dt className="font-semibold">Completeness</dt><dd>{p.completeness}</dd></> : null}
        {p.attribution ? <><dt className="font-semibold">Attribution</dt><dd>{p.attribution}</dd></> : null}
      </dl>
    </details>
  );
}
