"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { currentOrg, useAuth } from "@/lib/auth";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { Alert } from "@/components/ui";

const nav: { href: string; label: string; icon: AppIconName }[] = [
  { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
  { href: "/onboarding", label: "Guided setup", icon: "learning" },
  { href: "/inbox", label: "Inbox", icon: "inbox" },
  { href: "/operations", label: "Operations", icon: "intelligence" },
  { href: "/approvals", label: "Approvals", icon: "approvals" },
  { href: "/campaigns", label: "Campaigns", icon: "campaigns" },
  { href: "/contacts", label: "Contacts", icon: "contacts" },
  { href: "/orders", label: "Orders", icon: "orders" },
  { href: "/sales", label: "Sales", icon: "sales" },
  { href: "/inventory", label: "Inventory", icon: "inventory" },
  { href: "/content", label: "Content", icon: "content" },
  { href: "/ads", label: "Ads", icon: "ads" },
  { href: "/analysis", label: "Analysis", icon: "analysis" },
  { href: "/learning", label: "Learning", icon: "learning" },
  { href: "/intelligence", label: "Intelligence", icon: "intelligence" },
  { href: "/settings", label: "Settings", icon: "settings" },
];
const mobileTabs = nav.filter(item => ["/dashboard", "/inbox", "/operations", "/approvals"].includes(item.href));
const mobileTabLabels: Record<string, string> = { "/dashboard": "Home", "/operations": "Ops" };
const mobileShortcuts = nav.filter(item => ["/contacts", "/orders", "/inventory", "/ads"].includes(item.href));
const moreTools = nav.filter(item => !mobileTabs.includes(item) && !mobileShortcuts.includes(item));

function Brand() {
  return <div className="flex items-center gap-3">
    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-950 text-teal-300 shadow-sm">
      <svg aria-hidden="true" viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 8 5v8l-8 5-8-5V8l8-5Z"/><path d="m8 10 4-2.5 4 2.5v4l-4 2.5L8 14v-4Z"/><path d="M12 7.5V3m4 7 4-2.5M8 10 4 8m8 8.5V21m-4-7-4 2"/></svg>
    </div>
    <div className="text-lg font-semibold tracking-tight">NEXUS <span className="text-teal-700">AI</span></div>
  </div>;
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { auth, ready, logout, setOrg } = useAuth();
  const router = useRouter();
  const path = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const menuOpener = useRef<HTMLButtonElement | null>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);

  useEffect(() => { if (ready && !auth) router.replace("/login"); }, [auth, ready, router]);
  useEffect(() => { setMenuOpen(false); }, [path]);
  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeButton.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setMenuOpen(false); menuOpener.current?.focus(); }
      if (event.key === "Tab") {
        const focusable = drawer.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], select:not([disabled])');
        if (!focusable?.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!drawer.current?.contains(document.activeElement)) { event.preventDefault(); first.focus(); return; }
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", onKeyDown); };
  }, [menuOpen]);

  if (!ready) return <div role="status" aria-live="polite" className="flex min-h-screen items-center justify-center text-slate-500">Loading…</div>;
  if (!auth) return null;
  const org = currentOrg(auth);
  const signOut = async () => {
    setSignOutError(null);
    try {
      await logout();
      router.push("/login");
      return true;
    } catch {
      setSignOutError("Could not sign out. Please try again.");
      return false;
    }
  };
  const pageTitle = nav.find(item => path === item.href || path.startsWith(item.href + "/"))?.label ?? (path === "/account" ? "Account" : "Dashboard");
  const sidebarContent = <>
    <div className="border-b p-5">
      <Brand />
      <div className="mt-1 text-xs text-slate-500">AI operator for conversations, marketing &amp; growth</div>
    </div>
    <div className="border-b p-3">
      <label className="text-xs text-slate-600" htmlFor="desktop-workspace">Workspace</label>
      <select id="desktop-workspace" className="input mt-1" value={org?.organizationId ?? ""} onChange={event => setOrg(event.target.value)}>
        {auth.memberships.map(m => <option key={m.organizationId} value={m.organizationId}>{m.organizationName} · {m.role}</option>)}
      </select>
    </div>
    <nav aria-label="Main navigation" className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-3">
      {nav.filter(item => item.href !== "/onboarding" || ["owner", "admin"].includes(org?.role ?? "")).map(item => {
        const active = path === item.href || path.startsWith(item.href + "/");
        return <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined}
          className={`group flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${active ? "bg-teal-50 font-medium text-teal-800" : "text-slate-700 hover:bg-slate-50 hover:text-slate-950"}`}>
          <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${active ? "bg-white text-teal-700 shadow-sm" : "text-slate-500 group-hover:text-slate-700"}`}><AppIcon name={item.icon} className="h-[18px] w-[18px]" /></span>{item.label}
        </Link>;
      })}
    </nav>
    <div className="shrink-0 border-t p-3">
      <div className="px-3 py-2 text-sm"><div className="truncate font-medium">{auth.user.fullName}</div><div className="truncate text-xs text-slate-600">{auth.user.email}</div><Link href="/account" className="mt-2 inline-block text-teal-700 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">Manage account</Link></div>
      {signOutError ? <Alert variant="error" className="mt-2">{signOutError}</Alert> : null}
      <button type="button" className="btn-secondary mt-2 w-full" onClick={() => void signOut()}>Sign out</button>
    </div>
  </>;

  const mobileLink = (item: (typeof nav)[number], tile: boolean) => {
    const active = path === item.href || path.startsWith(item.href + "/");
    return <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)} aria-current={active ? "page" : undefined}
      className={`flex min-w-0 items-center gap-3 rounded-2xl border p-3 text-sm font-medium shadow-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${tile ? "min-h-20 flex-col justify-center text-center" : "min-h-14"} ${active ? "border-teal-300 bg-teal-50 text-teal-900" : "bg-white text-slate-800 hover:bg-slate-50"}`}>
      <AppIcon name={item.icon} className="h-6 w-6 shrink-0 text-teal-700" /><span className="min-w-0 truncate">{item.label}</span>
    </Link>;
  };

  return <div className="min-h-screen lg:grid lg:grid-cols-[260px_minmax(0,1fr)]">
    <a href="#main-content" className="skip-link">Skip to content</a>
    <aside className="sticky top-0 hidden h-screen flex-col border-r bg-white/90 lg:flex">{sidebarContent}</aside>
    {menuOpen && <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Navigation menu">
      <button type="button" aria-label="Close navigation" className="absolute inset-0 h-full w-full bg-slate-950/55" onClick={() => { setMenuOpen(false); menuOpener.current?.focus(); }} />
      <aside ref={drawer} className="absolute inset-y-0 left-0 flex w-[min(26rem,calc(100vw-2rem))] flex-col bg-slate-50 shadow-2xl">
        <div className="flex shrink-0 items-center justify-between border-b bg-white px-5 py-3">
          <div><p className="text-xs font-medium uppercase tracking-wide text-teal-700">NEXUS AI</p><h2 className="text-xl font-bold">Menu</h2></div>
          <button ref={closeButton} type="button" aria-label="Close menu" onClick={() => { setMenuOpen(false); menuOpener.current?.focus(); }} className="grid h-11 w-11 place-items-center rounded-full bg-slate-100 text-slate-800 hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-6 w-6"><path d="M6 6l12 12M18 6 6 18"/></svg>
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-4 py-5">
          <div className="rounded-2xl border bg-white p-4 shadow-sm">
            <Link href="/account" onClick={() => setMenuOpen(false)} className="flex min-h-11 items-center gap-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-teal-100 text-lg font-semibold text-teal-900">{auth.user.fullName.slice(0, 1).toUpperCase()}</span>
              <span className="min-w-0"><span className="block truncate font-semibold">{auth.user.fullName}</span><span className="block truncate text-xs text-slate-600">Manage account</span></span>
            </Link>
            <div className="mt-4 border-t pt-3"><label htmlFor="mobile-workspace" className="mb-1 block text-xs font-medium text-slate-600">Workspace</label>
              <select id="mobile-workspace" className="input" value={org?.organizationId ?? ""} onChange={event => { setOrg(event.target.value); setMenuOpen(false); }}>
                {auth.memberships.map(m => <option key={m.organizationId} value={m.organizationId}>{m.organizationName} · {m.role}</option>)}
              </select>
            </div>
          </div>
          <nav aria-label="Menu shortcuts"><h3 className="mb-3 px-1 text-xs font-semibold uppercase tracking-wider text-slate-600">Shortcuts</h3>
            <div className="grid grid-cols-2 gap-3">{mobileShortcuts.map(item => mobileLink(item, true))}</div>
          </nav>
          <nav aria-label="All tools"><h3 className="mb-3 px-1 text-xs font-semibold uppercase tracking-wider text-slate-600">More tools</h3>
            <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">{moreTools.filter(item => item.href !== "/onboarding" || ["owner", "admin"].includes(org?.role ?? "")).map(item => mobileLink(item, false))}</div>
          </nav>
          {signOutError ? <Alert variant="error">{signOutError}</Alert> : null}
          <button type="button" className="btn-secondary w-full" onClick={async () => { const ok = await signOut(); if (ok) setMenuOpen(false); }}>Sign out</button>
        </div>
      </aside>
    </div>}
    <main className="min-w-0">
      <header className="sticky top-0 z-10 flex items-center gap-3 border-b bg-white/95 px-4 py-3 backdrop-blur sm:px-8 lg:justify-between lg:py-4">
        <button ref={menuButton} type="button" aria-label="Open menu" aria-expanded={menuOpen} onClick={event => { menuOpener.current = event.currentTarget; setMenuOpen(true); }} className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-800 hover:bg-slate-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 lg:hidden">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-6 w-6"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
        </button>
        <div className="min-w-0 flex-1 lg:flex-none"><div className="truncate text-xs text-slate-600 sm:text-sm">{org?.organizationName}</div><div className="font-semibold">{pageTitle}</div></div>
        <Link href="/settings" className="hidden text-xs text-slate-600 underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 sm:block">Review workspace controls</Link>
      </header>
      <div id="main-content" tabIndex={-1} className="min-w-0 p-4 pb-28 outline-none sm:p-8 lg:pb-8">{children}</div>
    </main>
    <nav aria-label="Mobile tabs" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t bg-white/95 px-1 pt-1 shadow-[0_-4px_20px_rgba(15,23,42,0.08)] backdrop-blur lg:hidden" style={{ paddingBottom: "env(safe-area-inset-bottom)" }}>
      {mobileTabs.map(item => {
        const active = path === item.href || path.startsWith(item.href + "/");
        return <Link key={item.href} href={item.href} aria-label={item.label} aria-current={active ? "page" : undefined} className={`flex min-h-[3.75rem] min-w-0 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${active ? "bg-teal-50 text-teal-800" : "text-slate-600"}`}>
          <AppIcon name={item.icon} className="h-5 w-5" /><span className="truncate">{mobileTabLabels[item.href] ?? item.label}</span>
        </Link>;
      })}
      <button type="button" aria-label="Open menu" aria-expanded={menuOpen} onClick={event => { menuOpener.current = event.currentTarget; setMenuOpen(true); }} className={`flex min-h-[3.75rem] min-w-0 flex-col items-center justify-center gap-1 rounded-xl text-[11px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${menuOpen || !mobileTabs.some(item => path === item.href || path.startsWith(item.href + "/")) ? "bg-teal-50 text-teal-800" : "text-slate-600"}`}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="h-5 w-5"><path d="M4 7h16M4 12h16M4 17h16"/></svg><span>Menu</span>
      </button>
    </nav>
  </div>;
}
