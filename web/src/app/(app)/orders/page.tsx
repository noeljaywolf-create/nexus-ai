"use client";
import { useEffect, useState } from "react";
import { api, formatDate, formatMoney } from "@/lib/api";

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
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(()=>{ (async()=>{ try{ setData(await api<OrdersResponse>('/orders?limit=50')); }catch{} })(); }, []);

  const exportCsv = async () => {
    setExporting(true); setMsg(null);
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
    } catch (e: unknown) { setMsg(getErrorMessage(e, "Export failed")); }
    finally { setExporting(false); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Orders & revenue</h1><p className="text-sm text-slate-500 mt-1">Commerce linked to conversations and campaigns for closed-loop ROI attribution.</p></div>
        <div className="flex gap-2"><button className="btn-secondary" onClick={exportCsv} disabled={exporting}>{exporting ? "Exporting..." : "Export CSV"}</button></div>
      </div>
      {msg && <div className="text-sm text-slate-600">{msg}</div>}
      <div className="card p-0 overflow-auto">
        <table className="mobile-records w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Order</th><th>Status</th><th>Total</th><th>Items</th><th>Created</th></tr></thead><tbody>
          {(data.orders||[]).map((o)=>(<tr key={o.id} className="border-t"><td className="p-3 font-medium">{o.id.slice(0,8)} {o.externalId?`· ${o.externalId}`:''}</td><td data-label="Status"><span className="badge bg-slate-100 text-slate-700">{o.status}</span></td><td data-label="Total">{formatMoney(o.totalCents, o.currency||'USD')}</td><td data-label="Items">{(o.items||[]).length}</td><td data-label="Created">{formatDate(o.createdAt)}</td></tr>))}
          {(data.orders||[]).length===0 && <tr><td colSpan={5} className="p-6 text-slate-500">No orders yet.</td></tr>}
        </tbody></table>
      </div>
    </div>
  );
}
