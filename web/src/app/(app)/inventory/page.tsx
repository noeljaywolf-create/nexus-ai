"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, formatMoney } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";

type Item = {
  id: string; name: string; sku: string | null; description: string | null; category: string | null;
  unitPriceCents: number | null; currency: string; stockQuantity: number; trackStock: boolean; status: string;
  attributes: Record<string, unknown>; createdAt: string; updatedAt: string;
};
type InventoryResponse = { items?: Item[]; total?: number };
type InventoryForm = {
  name: string; sku: string; description: string; category: string; price: string; currency: string;
  stockQuantity: string; trackStock: boolean; status: "active" | "inactive" | "archived";
};

const emptyForm = (): InventoryForm => ({
  name: "", sku: "", description: "", category: "", price: "", currency: "USD",
  stockQuantity: "0", trackStock: true, status: "active",
});

function csvEscape(v: unknown): string {
  const s = v == null ? "" : String(v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function getErrorMessage(e: unknown, fallback: string) {
  if (e && typeof e === "object") {
    const obj = e as { message?: unknown; data?: { error?: unknown } };
    if (typeof obj.data?.error === "string") return obj.data.error;
    if (typeof obj.message === "string") return obj.message;
  }
  return fallback;
}

function toCsv(rows: Item[]): string {
  const headers = ["name","sku","description","category","price","currency","stockQuantity","trackStock","status"];
  const lines = [headers.join(",")];
  for (const it of rows) {
    const price = it.unitPriceCents == null ? "" : (it.unitPriceCents / 100).toFixed(2);
    lines.push([
      csvEscape(it.name), csvEscape(it.sku || ""), csvEscape(it.description || ""), csvEscape(it.category || ""),
      csvEscape(price), csvEscape(it.currency || "USD"), csvEscape(it.stockQuantity ?? 0),
      csvEscape(it.trackStock ? "true" : "false"), csvEscape(it.status || "active"),
    ].join(","));
  }
  return lines.join("\n");
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let i = 0, field = "", row: string[] = [], inQuotes = false;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); if (row.some((c) => c.trim() !== "")) rows.push(row); row = []; };
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 2; continue; }
      if (ch === '"') { inQuotes = false; i++; continue; }
      field += ch; i++; continue;
    } else {
      if (ch === '"') { inQuotes = true; i++; continue; }
      if (ch === ',') { pushField(); i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { pushRow(); i++; continue; }
      field += ch; i++; continue;
    }
  }
  if (field.length > 0 || row.length > 0) pushRow();
  return rows;
}

export default function InventoryPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<string>("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Item | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<InventoryForm>(emptyForm());
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const params = new URLSearchParams({ limit: "100" });
      if (q.trim()) params.set("search", q.trim());
      if (status) params.set("status", status);
      const res = await api<InventoryResponse>(`/inventory?${params.toString()}`);
      setItems(res.items || []);
      setTotal(res.total ?? 0);
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to load inventory")); }
    finally { setLoading(false); }
  }, [q, status]);
  useEffect(() => { void load(); }, [load]);

  const startCreate = () => { setEditing(null); setForm(emptyForm()); setShowForm(true); setMsg(null); setErr(null); };
  const startEdit = (it: Item) => {
    const statusValue: InventoryForm["status"] = it.status === "inactive" || it.status === "archived" ? it.status : "active";
    setEditing(it);
    setForm({
      name: it.name || "", sku: it.sku || "", description: it.description || "", category: it.category || "",
      price: it.unitPriceCents == null ? "" : (it.unitPriceCents / 100).toFixed(2),
      currency: it.currency || "USD", stockQuantity: String(it.stockQuantity ?? 0), trackStock: !!it.trackStock, status: statusValue,
    });
    setShowForm(true); setMsg(null); setErr(null);
  };

  const save = async () => {
    if (!form.name.trim()) { setErr("Name is required."); return; }
    const priceStr = String(form.price ?? "").trim();
    let unitPriceCents: number | null = null;
    if (priceStr !== "") {
      const n = Number(priceStr);
      if (!Number.isFinite(n) || n < 0) { setErr("Price must be a valid non-negative number."); return; }
      unitPriceCents = Math.round(n * 100);
    }
    const currency = String(form.currency || "USD").trim().toUpperCase().slice(0, 3) || "USD";
    const stockQuantity = Number(form.stockQuantity);
    if (!Number.isFinite(stockQuantity)) { setErr("Stock quantity must be a number."); return; }
    const payload = {
      name: form.name.trim(), sku: form.sku.trim() || null, description: form.description.trim() || null,
      category: form.category.trim() || null, unitPriceCents, currency, stockQuantity: Math.trunc(stockQuantity),
      trackStock: !!form.trackStock, status: form.status || "active",
    };
    setBusy(true); setErr(null); setMsg(null);
    try {
      if (editing) {
        await api(`/inventory/${editing.id}`, { method: "PATCH", body: JSON.stringify(payload) });
        setMsg("Item updated. Active items are available to the assistant for accurate availability/pricing context.");
      } else {
        await api(`/inventory`, { method: "POST", body: JSON.stringify(payload) });
        setMsg("Item added to catalog. Active items are available to the assistant for accurate availability/pricing context.");
      }
      setShowForm(false); setEditing(null); setForm(emptyForm());
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to save item")); }
    finally { setBusy(false); }
  };

  const remove = async (id: string) => {
    if (!confirm("Delete this inventory item?")) return;
    setBusy(true); setErr(null); setMsg(null);
    try { await api(`/inventory/${id}`, { method: "DELETE" }); setMsg("Item deleted."); await load(); }
    catch (e: unknown) { setErr(getErrorMessage(e, "Failed to delete")); }
    finally { setBusy(false); }
  };

  const exportCsv = async () => {
    setErr(null); setMsg(null);
    try {
      // fetch up to 500 for export (simple client-side export)
      const res = await api<InventoryResponse>(`/inventory?limit=100`);
      let all: Item[] = res.items || [];
      const totalCount = res.total ?? all.length;
      if (totalCount > all.length) {
        const res2 = await api<InventoryResponse>(`/inventory?limit=100&offset=100`);
        all = all.concat(res2.items || []);
      }
      if (all.length === 0) { setMsg("No items to export."); return; }
      const csv = toCsv(all);
      const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "nexus-inventory.csv"; a.click();
      URL.revokeObjectURL(url);
      setMsg(`Exported ${all.length} item(s) to CSV.`);
    } catch (e: unknown) { setErr(getErrorMessage(e, "Export failed")); }
  };

  const onImportFile = async (file: File) => {
    setImporting(true); setErr(null); setMsg(null);
    try {
      const text = await file.text();
      const rows = parseCsv(text);
      if (rows.length < 2) { setErr("CSV must include a header row and at least one data row."); return; }
      const headers = rows[0].map((h) => h.trim().toLowerCase());
      const idx = (name: string) => headers.indexOf(name.toLowerCase());
      const nameI = [ "name", "title", "product", "item", "product_name", "item_name" ].map(idx).find(i => i >= 0) ?? -1;
      if (nameI < 0) { setErr("CSV must include a 'name' column (also accepted: title, product, item)."); return; }
      const skuI = idx("sku"), descI = idx("description"), catI = idx("category"), priceI = idx("price"), curI = idx("currency"), stockI = idx("stockquantity"), trackI = idx("trackstock"), statusI = idx("status");
      let created = 0, failed = 0; const errors: string[] = [];
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r];
        const get = (i: number) => (i >= 0 && i < row.length ? row[i].trim() : "");
        const name = get(nameI);
        if (!name) continue;
        const priceStr = get(priceI);
        let unitPriceCents: number | null = null;
        if (priceStr) { const n = Number(priceStr); if (Number.isFinite(n) && n >= 0) unitPriceCents = Math.round(n * 100); }
        const currency = (get(curI) || "USD").toUpperCase().slice(0, 3) || "USD";
        const stockStr = get(stockI);
        const stockQuantity = stockStr ? Math.trunc(Number(stockStr) || 0) : 0;
        const trackStr = get(trackI).toLowerCase();
        const trackStock = trackStr ? !(trackStr === "false" || trackStr === "0" || trackStr === "no") : true;
        const st = (get(statusI) || "active").toLowerCase();
        const stVal: InventoryForm["status"] = st === "inactive" ? "inactive" : st === "archived" ? "archived" : "active";
        const payload = {
          name, sku: get(skuI) || null, description: get(descI) || null, category: get(catI) || null,
          unitPriceCents, currency, stockQuantity, trackStock, status: stVal,
        };
        try { await api(`/inventory`, { method: "POST", body: JSON.stringify(payload) }); created++; }
        catch (e: unknown) { failed++; if (errors.length < 3) errors.push(`${name}: ${getErrorMessage(e, "Failed")}`); }
      }
      setMsg(`Import complete: ${created} added${failed ? `, ${failed} failed` : ""}. ${created ? "Active items are available to the assistant for accurate availability/pricing context." : ""}`);
      if (errors.length) setErr(`Some rows failed: ${errors.join(" | ")}`);
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Import failed")); }
    finally { setImporting(false); if (fileRef.current) fileRef.current.value = ""; }
  };

  const downloadTemplate = () => {
    const csv = "name,sku,description,category,price,currency,stockQuantity,trackStock,status\n\"Example product\",\"SKU-001\",\"Short description\",\"General\",19.99,USD,10,true,active\n";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "nexus-inventory-template.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const priceLabel = (it: Item) => it.unitPriceCents == null ? "-" : (typeof formatMoney === "function" ? formatMoney(it.unitPriceCents, it.currency || "USD") : `${(it.unitPriceCents/100).toFixed(2)} ${it.currency || "USD"}`);
  const stockLabel = (it: Item) => it.trackStock ? (it.stockQuantity > 0 ? `${it.stockQuantity} in stock` : "Out of stock") : "Not tracked";

  return (
    <div className="space-y-5">
      <PageHeader
        title="Inventory & catalog"
        description="Manage products and services (international, multi-currency). Active items with accurate pricing and stock help the assistant answer without guessing."
        actions={
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary" onClick={downloadTemplate} type="button">CSV template</button>
            <button className="btn-secondary" onClick={() => void exportCsv()} disabled={busy || importing} type="button">Export CSV</button>
            <label className={`btn-secondary cursor-pointer ${importing ? "opacity-60 pointer-events-none" : ""}`}>
              {importing ? "Importing..." : "Import CSV"}
              <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" disabled={importing || busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void onImportFile(f); }} />
            </label>
            <button className="btn-secondary" onClick={() => void load()} disabled={loading} type="button">Refresh</button>
            <button className="btn-primary" onClick={startCreate} type="button">Add item</button>
          </div>
        }
      />
      {msg ? <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert> : null}
      {err ? <Alert variant="error" dismissible onDismiss={() => setErr(null)} title="Inventory issue">{err}</Alert> : null}

      {showForm && (
        <section className="card p-5 space-y-4">
          <div className="flex items-center justify-between"><h2 className="font-semibold">{editing ? "Edit item" : "Add item"}</h2><button className="text-sm text-slate-500 hover:underline" onClick={() => { setShowForm(false); setEditing(null); }}>Cancel</button></div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div className="lg:col-span-2"><label className="label">Name *</label><input className="input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Product or service name" /></div>
            <div><label className="label">SKU</label><input className="input" value={form.sku} onChange={e => setForm({ ...form, sku: e.target.value })} placeholder="Optional" /></div>
            <div><label className="label">Category</label><input className="input" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} placeholder="e.g. Services, Electronics" /></div>
            <div><label className="label">Price (amount)</label><input className="input" type="number" min="0" step="0.01" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} placeholder="e.g. 19.99 (blank if varies)" /></div>
            <div><label className="label">Currency</label><input className="input" value={form.currency} onChange={e => setForm({ ...form, currency: e.target.value.toUpperCase() })} placeholder="USD" maxLength={3} /></div>
            <div className="lg:col-span-3"><label className="label">Description</label><textarea className="input min-h-[80px]" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} placeholder="Details the assistant can use (features, variants, terms). Do not include secrets." /></div>
            <div><label className="label">Status</label><select className="input" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as InventoryForm["status"] })}><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option></select></div>
            <label className="flex items-center gap-2 mt-6"><input type="checkbox" checked={!!form.trackStock} onChange={e => setForm({ ...form, trackStock: e.target.checked })} /><span className="text-sm">Track stock quantity</span></label>
            <div><label className="label">Stock quantity</label><input className="input" type="number" value={form.stockQuantity} onChange={e => setForm({ ...form, stockQuantity: e.target.value })} disabled={!form.trackStock} /></div>
          </div>
          <div className="flex gap-2"><button className="btn-primary" onClick={save} disabled={busy}>{busy ? "Saving..." : (editing ? "Save changes" : "Add item")}</button><button className="btn-secondary" onClick={() => { setShowForm(false); setEditing(null); }}>Cancel</button></div>
        </section>
      )}

      <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
        <div className="flex min-w-0 flex-1 gap-2"><input aria-label="Search inventory" className="input w-full sm:w-80" placeholder="Search name, SKU, description..." value={q} onChange={e => setQ(e.target.value)} /><button className="btn-secondary shrink-0" onClick={() => void load()} disabled={loading}>Search</button></div>
        <div><label className="label" htmlFor="inventory-status">Status</label><select id="inventory-status" className="input w-full sm:w-40" value={status} onChange={e => setStatus(e.target.value)}><option value="">All</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="archived">Archived</option></select></div>
      </div>

      <div className="card p-0 overflow-auto">
        <table className="mobile-records w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Item</th><th>SKU</th><th>Category</th><th>Price</th><th>Stock</th><th>Status</th><th>Actions</th></tr></thead><tbody>
          {loading ? <tr><td colSpan={7} className="p-2"><LoadingState label="Loading inventory..." /></td></tr> : null}
          {!loading && items.map((it) => (
            <tr key={it.id} className="border-t align-top">
              <td className="p-3"><div className="font-medium">{it.name}</div>{it.description && <div className="text-xs text-slate-500 mt-0.5 line-clamp-2">{it.description}</div>}</td>
              <td data-label="SKU" className="font-mono text-xs text-slate-600">{it.sku || "-"}</td>
              <td data-label="Category" className="text-slate-600">{it.category || "-"}</td>
              <td data-label="Price">{priceLabel(it)}</td>
              <td data-label="Stock"><span className={`${it.trackStock && it.stockQuantity <= 0 ? "text-amber-700" : "text-slate-700"}`}>{stockLabel(it)}</span></td>
              <td data-label="Status"><span className={`badge ${it.status === "active" ? "bg-emerald-100 text-emerald-700" : it.status === "inactive" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{it.status}</span></td>
              <td data-label="Actions" className="whitespace-nowrap"><div className="flex flex-wrap gap-2"><button type="button" className="btn-secondary text-xs text-teal-700" onClick={() => startEdit(it)}>Edit</button><button type="button" className="btn-secondary text-xs text-red-700" onClick={() => void remove(it.id)} disabled={busy}>Delete</button></div></td>
            </tr>
          ))}
          {!loading && items.length === 0 ? <tr><td colSpan={7} className="p-0"><EmptyState title={err ? "Inventory unavailable" : "No inventory items yet"} description={err ? "We could not load inventory. Check the error above and try again." : "Add products/services so the assistant can share accurate availability and pricing (international, multi-currency). You can also import a CSV."} action={<button type="button" className="btn-secondary" onClick={() => void load()}>Refresh</button>} /></td></tr> : null}
        </tbody></table>
      </div>
      <div className="text-xs text-slate-500">Total: {total} item(s). Active items are included in assistant context; keep details accurate and up to date. CSV columns: name, sku, description, category, price, currency, stockQuantity, trackStock, status.</div>
    </div>
  );
}
