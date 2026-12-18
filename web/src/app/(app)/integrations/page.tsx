"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { Alert, PageHeader } from "@/components/ui";
import { DataStateBadge, type DataState } from "@/components/ui/data-state";

interface Connector { provider: string; name: string; status?: string; liveSync?: boolean }
interface IntegrationsResponse { connectors?: Connector[] }
interface HealthAlert { severity: "critical" | "warning" | "info"; code: string; message: string; action: string }
interface Health {
  checkedAt: string;
  database: { latencyMs: number; poolTotal: number; poolIdle: number; poolWaiting: number };
  queues: { webhookEvents: Record<string, number>; outboundJobs: Record<string, number>; approvals: Record<string, number>; metaPublications: Record<string, number> };
  ai: { budgetTokensPerMonth: number; settledTokensThisMonth: number; reservedTokensActive: number; activeReservations: number };
  alerts: HealthAlert[];
}

function getErrorMessage(e: unknown): string { return e instanceof Error ? e.message : "The request failed. Try again."; }

/**
 * Integration health. A connector is only shown as connected when the backend
 * says so; existing credentials are never treated as proof of health, and the
 * operational alerts come from the tenant-scoped health endpoint.
 */
export default function IntegrationsPage() {
  const [connectors, setConnectors] = useState<Connector[] | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const [integrations, ops] = await Promise.allSettled([
      api<IntegrationsResponse>("/ads/integrations"),
      api<{ health: Health }>("/operations/health"),
    ]);
    if (integrations.status === "fulfilled") setConnectors(integrations.value.connectors ?? []);
    else { setConnectors([]); setError(getErrorMessage(integrations.reason)); }
    if (ops.status === "fulfilled") setHealth(ops.value.health);
    else setHealth(null);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const connectorState = (c: Connector): DataState => {
    // Negative states are matched FIRST: "not_connected" contains "connected".
    const status = (c.status ?? "").toLowerCase();
    if (/error|revoked|expired|invalid/.test(status)) return "error";
    if (!status || /not[_ ]?connected|disconnected|missing/.test(status)) return "disconnected";
    if (/pending|select|awaiting/.test(status)) return "pending";
    if (/connected|active|healthy|\bok\b/.test(status)) return "verified";
    return "unavailable";
  };

  return (
    <div className="space-y-5">
      <PageHeader title="Integrations" description="Connected providers and operational health for this workspace. A credential existing is not the same as a healthy connection: status reflects the last verified state." actions={<button type="button" className="btn-secondary" onClick={() => void load()}>Refresh status</button>} />
      {error && <Alert variant="error">{error}</Alert>}

      <section className="card p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">Connected providers</h2>
          <Link href="/ads/configuration" className="btn-secondary text-sm">Manage connections</Link>
        </div>
        {connectors === null ? <p className="mt-3 text-sm text-slate-500">Loading provider status…</p> : connectors.length === 0 ? (
          <div className="mt-3 text-sm text-slate-600">
            <p>No marketing providers are connected yet. Connect Google Analytics, Search Console, Meta Ads or Google Ads to see their status here.</p>
            <Link href="/ads/configuration" className="btn-secondary mt-3 inline-flex">Connect a provider</Link>
          </div>
        ) : (
          <ul className="mt-4 divide-y">
            {connectors.map((c) => (
              <li key={c.provider} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0">
                  <strong className="block truncate text-sm">{c.name || c.provider}</strong>
                  <span className="text-xs text-slate-500">Provider {c.provider}{c.liveSync ? " · live sync capability" : " · read-only"}</span>
                </div>
                <div className="flex items-center gap-2">
                  <DataStateBadge state={connectorState(c)} detail={c.status || "no status reported"} />
                  <Link href="/ads/configuration" className="text-xs font-medium text-emerald-700 underline">configure</Link>
                </div>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-slate-500">Health reflects the backend&apos;s reported connection state; it is re-verified when data is fetched, not assumed from stored credentials.</p>
      </section>

      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Operational health</h2>
          {health && <span className="text-xs text-slate-500">checked {new Date(health.checkedAt).toLocaleString()} · DB {health.database.latencyMs} ms · pool {health.database.poolTotal - health.database.poolIdle}/{health.database.poolTotal} busy</span>}
        </div>
        {!health ? <p className="mt-3 text-sm text-slate-500">Operational health is available to owners and admins; it could not be loaded for this session.</p> : health.alerts.length === 0 ? (
          <p className="mt-3 text-sm text-emerald-800">No actionable alerts: queues, AI budget and database look healthy right now.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {health.alerts.map((alert) => (
              <li key={alert.code} className={`rounded-xl border p-3 text-sm ${alert.severity === "critical" ? "border-rose-200 bg-rose-50 text-rose-800" : alert.severity === "warning" ? "border-amber-200 bg-amber-50 text-amber-900" : "border-slate-200 bg-slate-50 text-slate-700"}`}>
                <strong className="block">{alert.severity.toUpperCase()} · {alert.message}</strong>
                <span className="text-xs">{alert.action}</span>
              </li>
            ))}
          </ul>
        )}
        {health && (
          <dl className="mt-4 grid grid-cols-2 gap-2 text-xs text-slate-600 sm:grid-cols-4">
            <div><dt className="font-semibold">Webhook queue</dt><dd>{Object.entries(health.queues.webhookEvents).map(([k, v]) => `${k} ${v}`).join(" · ") || "empty"}</dd></div>
            <div><dt className="font-semibold">Outbound</dt><dd>{Object.entries(health.queues.outboundJobs).map(([k, v]) => `${k} ${v}`).join(" · ") || "empty"}</dd></div>
            <div><dt className="font-semibold">Approvals</dt><dd>{Object.entries(health.queues.approvals).map(([k, v]) => `${k} ${v}`).join(" · ") || "empty"}</dd></div>
            <div><dt className="font-semibold">AI tokens</dt><dd>{health.ai.settledTokensThisMonth.toLocaleString()} used + {health.ai.reservedTokensActive.toLocaleString()} reserved of {health.ai.budgetTokensPerMonth.toLocaleString()}</dd></div>
          </dl>
        )}
      </section>
    </div>
  );
}
