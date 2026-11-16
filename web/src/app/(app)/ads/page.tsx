"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export default function AdsPage() {
  const [plans, setPlans] = useState<any[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [name, setName] = useState("");
  const [budget, setBudget] = useState("2000");
  const [accountId, setAccountId] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [accMsg, setAccMsg] = useState<string | null>(null);
  const [accErr, setAccErr] = useState<string | null>(null);
  const [newAcc, setNewAcc] = useState({ provider: "meta", externalId: "", name: "", currency: "USD" });

  const load = async () => {
    try { const r = await api("/ads/plans"); setPlans(r.plans || []); } catch (e: any) { setErr(e.message); }
    try { const r = await api("/ads/accounts"); setAccounts(r.accounts || []); } catch { /* optional */ }
  };
  useEffect(() => { load(); }, []);

  const createAccount = async () => {
    setAccErr(null); setAccMsg(null);
    if (!newAcc.externalId.trim()) { setAccErr("External ad account ID is required."); return; }
    try {
      await api("/ads/accounts", { method: "POST", body: JSON.stringify({ provider: newAcc.provider, externalId: newAcc.externalId.trim(), name: newAcc.name || undefined, currency: newAcc.currency || undefined }) });
      setAccMsg("Ad account connected/saved. Live spend sync and campaign management require Meta Marketing API credentials on the server.");
      setNewAcc({ provider: "meta", externalId: "", name: "", currency: "USD" });
      await load();
    } catch (e: any) { setAccErr(e.message || "Failed to save ad account"); }
  };

  const create = async () => {
    if (!name.trim()) { setErr("Plan name is required."); return; }
    setBusy(true); setErr(null); setMsg(null);
    try {
      await api("/ads/plans", { method: "POST", body: JSON.stringify({ name: name.trim(), provider: "meta", dailyBudgetCents: Number(budget) || 0, adAccountId: accountId || null }) });
      setMsg("Ad plan draft created");
      setName("");
      await load();
    } catch (e: any) { setErr(e.message); }
    finally { setBusy(false); }
  };
  const [busy, setBusy] = useState(false);

  const act = async (id: string, action: string) => {
    setErr(null); setMsg(null);
    try {
      const r = await api(`/ads/plans/${id}/actions`, { method: "POST", body: JSON.stringify({ action }) });
      setMsg(r.executed ? `Action ${action} executed (scaffold)` : "Approval requested for ad action");
      load();
    } catch (e: any) { setErr(e.message); }
  };

  return (
    <div className="space-y-6">
      <div><h1 className="text-2xl font-semibold">Ads (Meta, controlled)</h1><p className="text-sm text-slate-500 mt-1">Connect ad accounts, create plans, and manage actions with spend caps and approval gates. Live Meta Marketing API connectors can be enabled per account.</p></div>
      {msg && <div className="card p-3 bg-emerald-50 text-emerald-800 text-sm border-emerald-200">{msg}</div>}
      {err && <div className="card p-3 bg-rose-50 text-rose-800 text-sm border-rose-200">{err}</div>}

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="card p-5 space-y-3">
          <h2 className="font-semibold">Connect ad account</h2>
          <p className="text-sm text-slate-500">Register your Meta/ads account ID here. Live campaign sync and spend require Marketing API access configured on the backend.</p>
          {accMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{accMsg}</div>}
          {accErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{accErr}</div>}
          <div className="grid sm:grid-cols-2 gap-3">
            <div><label className="label">Provider</label><select className="input" value={newAcc.provider} onChange={e => setNewAcc({ ...newAcc, provider: e.target.value })}><option value="meta">Meta</option><option value="google">Google</option><option value="tiktok">TikTok</option><option value="other">Other</option></select></div>
            <div><label className="label">External ad account ID</label><input className="input" value={newAcc.externalId} onChange={e => setNewAcc({ ...newAcc, externalId: e.target.value })} placeholder="e.g. act_123456789" /></div>
            <div><label className="label">Name (optional)</label><input className="input" value={newAcc.name} onChange={e => setNewAcc({ ...newAcc, name: e.target.value })} /></div>
            <div><label className="label">Currency</label><input className="input" value={newAcc.currency} onChange={e => setNewAcc({ ...newAcc, currency: e.target.value })} /></div>
          </div>
          <button className="btn-secondary" onClick={createAccount}>Save ad account</button>
          <div className="overflow-auto border rounded-xl">
            <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Provider</th><th>Name</th><th>External ID</th><th>Status</th></tr></thead><tbody>
              {accounts.map((a: any) => (<tr key={a.id} className="border-t"><td className="p-3 font-medium">{a.provider}</td><td>{a.name || "—"}</td><td className="font-mono text-xs">{a.externalId || a.external_id}</td><td><span className="badge bg-slate-100 text-slate-700">{a.status || "active"}</span></td></tr>))}
              {accounts.length === 0 && <tr><td colSpan={4} className="p-4 text-slate-500">No ad accounts connected yet.</td></tr>}
            </tbody></table>
          </div>
        </section>

        <section className="card p-5 space-y-3">
          <h2 className="font-semibold">New ad plan</h2>
          <div><label className="label">Ad account (optional)</label><select className="input" value={accountId} onChange={e => setAccountId(e.target.value)}><option value="">None / draft</option>{accounts.map((a: any) => <option key={a.id} value={a.id}>{a.name || a.externalId || a.external_id} ({a.provider})</option>)}</select></div>
          <div><label className="label">Name</label><input className={`input ${err && !name.trim() ? "border-red-500 bg-red-50" : ""}`} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Harare leads - plumbing" /></div>
          <div><label className="label">Daily budget (cents)</label><input className="input" value={budget} onChange={e => setBudget(e.target.value)} /></div>
          <button className="btn-primary w-full" onClick={create} disabled={busy}>{busy ? "Creating…" : "Create draft plan"}</button>
          <div className="text-xs text-slate-500">Drafting is allowed. Launch, pause, and budget changes are approval-gated by policy/spend thresholds.</div>
        </section>
      </div>

      <section className="card p-5">
        <h2 className="font-semibold mb-4">Ad plans</h2>
        <div className="space-y-3">
          {plans.map((p: any) => (<div key={p.id} className="border rounded-xl p-4"><div className="flex items-center justify-between gap-2"><div><div className="font-medium">{p.name}</div><div className="text-xs text-slate-500">{p.provider} · {p.objective || "objective n/a"} · daily {p.dailyBudgetCents ?? "—"}c</div></div><span className={`badge ${p.status === "active" ? "bg-emerald-100 text-emerald-700" : p.status === "pending_approval" ? "bg-amber-100 text-amber-700" : "bg-slate-100 text-slate-700"}`}>{p.status}</span></div><div className="mt-3 flex flex-wrap gap-2"><button className="btn-primary text-xs" onClick={() => act(p.id, "launch")}>Launch</button><button className="btn-secondary text-xs" onClick={() => act(p.id, "pause")}>Pause</button><button className="btn-secondary text-xs" onClick={() => act(p.id, "update_budget")}>Request budget change</button></div></div>))}
          {plans.length === 0 && <div className="text-sm text-slate-500">No ad plans yet.</div>}
        </div>
      </section>
    </div>
  );
}