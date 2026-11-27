"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { currentOrg, useAuth } from "@/lib/auth";
import { AppIcon, type AppIconName } from "@/components/app-icon";

const nav: { href: string; label: string; icon: AppIconName }[] = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/onboarding", label: "Guided setup", icon: "learning" },
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  { href: "/operations", label: "Operations", icon: "intelligence" },
  { href: "/approvals", label: "Approvals", icon: "approvals" },
  { href: "/campaigns", label: "Campaigns", icon: "campaigns" },
  { href: "/contacts", label: "Contacts", icon: "contacts" },
  { href: "/orders", label: "Orders", icon: "orders" },
  { href: "/inventory", label: "Inventory", icon: "inventory" },
  { href: "/content", label: "Content", icon: "content" },
  { href: "/ads", label: "Ads", icon: "ads" },
  { href: "/analysis", label: "Analysis", icon: "analysis" },
  { href: "/learning", label: "Learning", icon: "learning" },
  { href: "/intelligence", label: "Intelligence", icon: "intelligence" },
  { href: "/settings", label: "Settings", icon: "settings" },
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
          <div className="flex items-center gap-3">
            <div className="grid h-9 w-9 place-items-center rounded-xl bg-slate-950 text-teal-300 shadow-sm">
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 8 5v8l-8 5-8-5V8l8-5Z"/><path d="m8 10 4-2.5 4 2.5v4l-4 2.5L8 14v-4Z"/><path d="M12 7.5V3m4 7 4-2.5M8 10 4 8m8 8.5V21m-4-7-4 2"/></svg>
            </div>
            <div className="text-lg font-semibold tracking-tight">NEXUS <span className="text-teal-700">AI</span></div>
          </div>
          <div className="text-xs text-slate-500 mt-1">AI operator for conversations, marketing & growth</div>
        </div>
        <div className="p-3 border-b">
          <label className="text-xs text-slate-500">Workspace</label>
          <select className="input mt-1" value={org?.organizationId} onChange={(e)=>setOrg(e.target.value)}>
            {auth.memberships.map(m => <option key={m.organizationId} value={m.organizationId}>{m.organizationName} · {m.role}</option>)}
          </select>
        </div>
        <nav className="flex-1 p-3 space-y-1 overflow-auto">
          {nav.filter(item => item.href !== "/onboarding" || ["owner", "admin"].includes(org?.role ?? "")).map(item => {
            const active = path === item.href || path.startsWith(item.href + "/");
            return <Link key={item.href} href={item.href} className={`group flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors ${active ? "bg-teal-50 text-teal-800 font-medium" : "text-slate-600 hover:bg-slate-50 hover:text-slate-950"}`}><span className={`grid h-8 w-8 place-items-center rounded-lg transition-colors ${active ? "bg-white text-teal-700 shadow-sm" : "text-slate-400 group-hover:text-slate-700"}`}><AppIcon name={item.icon} className="h-[18px] w-[18px]" /></span>{item.label}</Link>;
          })}
        </nav>
        <div className="p-3 border-t">
          <div className="px-3 py-2 text-sm"><div className="font-medium truncate">{auth.user.fullName}</div><div className="text-xs text-slate-500 truncate">{auth.user.email}</div><Link href="/account" className="mt-2 inline-block text-teal-700 underline">Manage account</Link></div>
          <button className="btn-secondary w-full mt-2" onClick={async()=>{ await logout(); router.push('/login'); }}>Sign out</button>
        </div>
      </aside>
      <main className="min-w-0">
        <header className="sticky top-0 z-10 border-b bg-white/70 backdrop-blur px-4 sm:px-8 py-4 flex items-center justify-between">
          <div>
            <div className="text-sm text-slate-500">{org?.organizationName}</div>
            <div className="font-semibold capitalize">{path.split('/').filter(Boolean).slice(-1)[0] || 'Dashboard'}</div>
          </div>
          <Link href="/settings" className="text-xs text-slate-600 underline">Review workspace controls</Link>
        </header>
        <div className="p-4 sm:p-8">{children}</div>
      </main>
    </div>
  );
}
