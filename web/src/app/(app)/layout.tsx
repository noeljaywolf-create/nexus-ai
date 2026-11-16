"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { currentOrg, useAuth } from "@/lib/auth";

const nav = [
  { href: "/dashboard", label: "Dashboard", icon: "◫" },
  { href: "/inbox", label: "Inbox", icon: "✉" },
  { href: "/approvals", label: "Approvals", icon: "✓" },
  { href: "/campaigns", label: "Campaigns", icon: "📣" },
  { href: "/contacts", label: "Contacts", icon: "👥" },
  { href: "/orders", label: "Orders", icon: "🧾" },
  { href: "/content", label: "Content", icon: "📝" },
  { href: "/ads", label: "Ads", icon: "📈" },
  { href: "/settings", label: "Settings", icon: "⚙" },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { auth, ready, logout, setOrg } = useAuth();
  const router = useRouter();
  const path = usePathname();
  useEffect(() => { if (ready && !auth) router.replace("/login"); }, [auth, ready, router]);
  if (!ready) return <div className="min-h-screen flex items-center justify-center text-slate-500">Loading…</div>;
  if (!auth) return null;
  const org = currentOrg(auth);
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[260px_1fr]">
      <aside className="border-r bg-white/80 backdrop-blur lg:sticky lg:top-0 lg:h-screen flex flex-col">
        <div className="p-5 border-b">
          <div className="text-lg font-semibold tracking-tight">NEXUS <span className="text-teal-700">AI</span></div>
          <div className="text-xs text-slate-500 mt-1">AI operator for conversations, marketing & growth</div>
        </div>
        <div className="p-3 border-b">
          <label className="text-xs text-slate-500">Workspace</label>
          <select className="input mt-1" value={org?.organizationId} onChange={(e)=>setOrg(e.target.value)}>
            {auth.memberships.map(m => <option key={m.organizationId} value={m.organizationId}>{m.organizationName} · {m.role}</option>)}
          </select>
        </div>
        <nav className="flex-1 p-3 space-y-1 overflow-auto">
          {nav.map(item => {
            const active = path === item.href || path.startsWith(item.href + "/");
            return <Link key={item.href} href={item.href} className={`flex items-center gap-3 rounded-xl px-3 py-2 text-sm ${active ? "bg-teal-50 text-teal-800 font-medium" : "text-slate-700 hover:bg-slate-50"}`}><span className="w-5 text-center">{item.icon}</span>{item.label}</Link>;
          })}
        </nav>
        <div className="p-3 border-t">
          <div className="px-3 py-2 text-sm"><div className="font-medium truncate">{auth.user.fullName}</div><div className="text-xs text-slate-500 truncate">{auth.user.email}</div></div>
          <button className="btn-secondary w-full mt-2" onClick={async()=>{ await logout(); router.push('/login'); }}>Sign out</button>
        </div>
      </aside>
      <main className="min-w-0">
        <header className="sticky top-0 z-10 border-b bg-white/70 backdrop-blur px-4 sm:px-8 py-4 flex items-center justify-between">
          <div>
            <div className="text-sm text-slate-500">{org?.organizationName}</div>
            <div className="font-semibold capitalize">{path.split('/').filter(Boolean).slice(-1)[0] || 'Dashboard'}</div>
          </div>
          <div className="flex items-center gap-2 text-xs"><span className="badge bg-emerald-50 text-emerald-700 border border-emerald-200">API: 127.0.0.1:3000</span><span className="badge bg-slate-100 text-slate-700">Mode: log</span></div>
        </header>
        <div className="p-4 sm:p-8">{children}</div>
      </main>
    </div>
  );
}