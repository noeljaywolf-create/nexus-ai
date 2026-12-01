"use client";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";

type Contact = {
  id: string;
  name?: string | null;
  phone?: string | null;
  waId?: string | null;
  email?: string | null;
  consentStatus?: string | null;
  optOut?: boolean | null;
  tags?: string[];
  createdAt?: string | null;
};
type ContactsResponse = { contacts?: Contact[]; total?: number };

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

export default function ContactsPage() {
  const [data, setData] = useState<ContactsResponse>({ contacts: [], total: 0 });
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await api<ContactsResponse>(`/contacts?limit=50&search=${encodeURIComponent(q)}`);
      setData(res);
    } catch (e: unknown) {
      setErr(getErrorMessage(e, "Failed to load contacts."));
    } finally {
      setLoading(false);
    }
  }, [q]);
  useEffect(() => { void load(); }, [load]);

  const exportCsv = async () => {
    setExporting(true); setMsg(null); setErr(null);
    try {
      const res = await api<ContactsResponse>(`/contacts?limit=200&search=${encodeURIComponent(q)}`);
      const rows: Contact[] = res.contacts || [];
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
    } catch (e: unknown) { setErr(getErrorMessage(e, "Export failed.")); }
    finally { setExporting(false); }
  };

  const contacts = data.contacts || [];

  return (
    <div className="space-y-5">
      <PageHeader
        title="Contacts"
        description="Unified customer records across channels, consent, and journey."
        actions={
          <div className="flex min-w-0 flex-wrap gap-2">
            <input aria-label="Search contacts" className="input w-full sm:w-64" placeholder="Search name, phone, email, WhatsApp..." value={q} onChange={(e) => setQ(e.target.value)} />
            <button className="btn-secondary" onClick={() => void load()} disabled={loading}>Search</button>
            <button className="btn-secondary" onClick={() => void exportCsv()} disabled={exporting || loading}>{exporting ? "Exporting..." : "Export CSV"}</button>
          </div>
        }
      />
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Contacts could not be loaded">{err}</Alert> : null}
      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      <div className="card p-0 overflow-auto">
        <table className="mobile-records w-full text-sm">
          <thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Name</th><th>Phone / WhatsApp</th><th>Email</th><th>Consent</th><th>Tags</th></tr></thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} className="p-2"><LoadingState label="Loading contacts..." /></td></tr>
            ) : null}
            {!loading && contacts.map((c) => (
              <tr key={c.id} className="border-t">
                <td className="p-3 font-medium">{c.name || "-"}</td>
                <td data-label="Phone / WhatsApp">{c.phone || c.waId || "-"}</td>
                <td data-label="Email">{c.email || "-"}</td>
                <td data-label="Consent"><span className={`badge ${c.optOut || c.consentStatus === "opted_out" ? "bg-rose-100 text-rose-700" : c.consentStatus === "opted_in" ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-700"}`}>{c.consentStatus || "unknown"}</span></td>
                <td data-label="Tags" className="text-slate-500">{(c.tags || []).join(", ") || "-"}</td>
              </tr>
            ))}
            {!loading && contacts.length === 0 ? (
              <tr>
                <td colSpan={5} className="p-0">
                  <EmptyState
                    title={err ? "Contacts unavailable" : "No contacts found"}
                    description={err ? "We could not load contacts. Check the error above and try again." : q.trim() ? "No contacts match your search. Try a different name, phone, email, or WhatsApp ID." : "Contacts will appear here as customers interact across channels."}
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
