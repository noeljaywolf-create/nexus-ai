"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

function csvEscape(v: any): string {
  const s = v == null ? "" : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export default function ContactsPage() {
  const [data, setData] = useState<any>({ contacts: [], total: 0 });
  const [q, setQ] = useState("");
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => { try { const res = await api(`/contacts?limit=50&search=${encodeURIComponent(q)}`); setData(res); } catch {} };
  useEffect(()=>{ load(); }, []);

  const exportCsv = async () => {
    setExporting(true); setMsg(null);
    try {
      const res = await api(`/contacts?limit=200&search=${encodeURIComponent(q)}`);
      const rows: any[] = res.contacts || [];
      const headers = ["name","phone","waId","email","consentStatus","optOut","tags","createdAt"];
      const lines = [headers.join(",")];
      for (const c of rows) {
        lines.push([
          csvEscape(c.name||""), csvEscape(c.phone||""), csvEscape(c.waId||""), csvEscape(c.email||""),
          csvEscape(c.consentStatus||""), csvEscape(c.optOut?"true":"false"), csvEscape((c.tags||[]).join(";")),
          csvEscape(c.createdAt||""),
        ].join(","));
      }
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = "nexus-contacts.csv"; a.click();
      URL.revokeObjectURL(url);
      setMsg(`Exported ${rows.length} contact(s).`);
    } catch (e: any) { setMsg(e.message || "Export failed"); }
    finally { setExporting(false); }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Contacts</h1><p className="text-sm text-slate-500 mt-1">Unified customer records across channels, consent, and journey.</p></div>
        <div className="flex flex-wrap gap-2">
          <input className="input w-64" placeholder="Search name, phone, email, WhatsApp..." value={q} onChange={e=>setQ(e.target.value)} />
          <button className="btn-secondary" onClick={load}>Search</button>
          <button className="btn-secondary" onClick={exportCsv} disabled={exporting}>{exporting ? "Exporting..." : "Export CSV"}</button>
        </div>
      </div>
      {msg && <div className="text-sm text-slate-600">{msg}</div>}
      <div className="card p-0 overflow-auto">
        <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Name</th><th>Phone / WhatsApp</th><th>Email</th><th>Consent</th><th>Tags</th></tr></thead><tbody>
          {(data.contacts||[]).map((c:any)=>(<tr key={c.id} className="border-t"><td className="p-3 font-medium">{c.name||"-"}</td><td>{c.phone||c.waId||"-"}</td><td>{c.email||"-"}</td><td><span className={`badge ${c.optOut||c.consentStatus==='opted_out'?'bg-rose-100 text-rose-700':c.consentStatus==='opted_in'?'bg-emerald-100 text-emerald-700':'bg-slate-100 text-slate-700'}`}>{c.consentStatus||'unknown'}</span></td><td className="text-slate-500">{(c.tags||[]).join(', ')||"-"}</td></tr>))}
          {(data.contacts||[]).length===0 && <tr><td colSpan={5} className="p-6 text-slate-500">No contacts found.</td></tr>}
        </tbody></table>
      </div>
      <div className="text-xs text-slate-500">Total: {data.total ?? 0}</div>
    </div>
  );
}
