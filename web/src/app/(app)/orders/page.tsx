"use client";
import { useEffect, useState } from "react";
import { api, formatDate, formatMoney } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";
import { recordIdFromSearch } from "@/lib/inbox-deep-link";
import Link from "next/link";

type OrderItem = { id?: string; name?: string };
type Order = {
  id: string;
  externalId?: string | null;
  status?: string | null;
  totalCents?: number | null;
  currency?: string | null;
  items?: OrderItem[];
  contactId?: string | null;
  campaignId?: string | null;
  createdAt?: string | null;
};
type OrdersResponse = { orders?: Order[]; total?: number };

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function getErrorMessage(e: unknown, fallback: string) {
  if (e && typeof e === "object" && "message" in e && typeof (e as { message?: unknown }).message === "string") {
    return (e as { message: string }).message;
  }
  return fallback;
}

export default function OrdersPage() {
  const [data, setData] = useState<OrdersResponse>({ orders: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);

  const load = async () => {
    setLoading(true);
    setErr(null);
    try {
      const id = recordIdFromSearch(window.location.search, "orderId");
      setFocused(Boolean(id));
      if (id) {
        const { order } = await api<{ order: Order }>(`/orders/${id}`);
        setData({ orders: [order], total: 1 });
      } else {
        setData(await api<OrdersResponse>("/orders?limit=50"));
      }
    } catch (e: unknown) {
      setErr(getErrorMessage(e, "Failed to load orders."));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const exportCsv = async () => {
    setExporting(true); setMsg(null); setErr(null);
    try {
      const res = await api<OrdersResponse>('/orders?limit=200');
      const rows: Order[] = res.orders || [];
      const headers = ["id","externalId","status","totalCents","currency","itemsCount","contactId","campaignId","createdAt"];
      const lines = [headers.join(",")];
      for (const o of rows) {
        lines.push([
          csvEscape(o.id||""), csvEscape(o.externalId||""), csvEscape(o.status||""), csvEscape(o.totalCents??""),
          csvEscape(o.currency||"USD"), csvEscape((o.items||[]).length), csvEscape(o.contactId||""), csvEscape(o.campaignId||""),
          csvEscape(o.createdAt||""),
        ].join(","));
      }
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = "nexus-orders.csv"; a.click();
      URL.revokeObjectURL(url);
      setMsg(`Exported ${rows.length} order(s).`);
    } catch (e: unknown) { setErr(getErrorMessage(e, "Export failed.")); }
    finally { setExporting(false); }
  };

  const orders = data.orders || [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Orders & revenue"
        description="Commerce linked to conversations and campaigns for closed-loop ROI attribution."
        actions={
          <div className="flex gap-2">
            {focused && <Link href="/orders" className="btn-secondary" onClick={() => {
              window.history.replaceState(null, "", "/orders");
              void load();
            }}>All orders</Link>}
            <button className="btn-secondary" onClick={() => void load()} disabled={loading}>Refresh</button>
            <button className="btn-secondary" onClick={() => void exportCsv()} disabled={exporting || loading}>{exporting ? "Exporting..." : "Export CSV"}</button>
          </div>
        }
      />
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Orders could not be loaded">{err}</Alert> : null}
      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      <div className="card p-0 overflow-auto">
        <table className="mobile-records w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Order</th><th>Status</th><th>Total</th><th>Items</th><th>Created</th></tr></thead>
          <tbody>
            {loading ? <tr><td colSpan={5} className="p-2"><LoadingState label="Loading orders..." /></td></tr> : null}
            {!loading && orders.map((o) => (
              <tr key={o.id} className="border-t">
                <td className="p-3 font-medium">{o.id.slice(0, 8)}{o.externalId ? ` · ${o.externalId}` : ""}</td>
                <td data-label="Status"><span className="badge bg-slate-100 text-slate-700">{o.status || "unknown"}</span></td>
                <td data-label="Total">{formatMoney(o.totalCents, o.currency || "USD")}</td>
                <td data-label="Items">{(o.items || []).length}</td>
                <td data-label="Created">{formatDate(o.createdAt)}</td>
              </tr>
            ))}
            {!loading && orders.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-0">
                  <EmptyState
                    title={err ? "Orders unavailable" : "No orders yet"}
                    description={err ? "We could not load orders. Check the error above and try again." : "Orders linked to conversations and campaigns will appear here for closed-loop revenue attribution."}
                    action={<button className="btn-secondary" onClick={() => void load()}>Refresh</button>}
                  />
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <div className="text-xs text-slate-500">Total: {data.total ?? 0}</div>
    </div>
  );
}
