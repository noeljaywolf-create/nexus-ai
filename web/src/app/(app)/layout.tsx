"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { currentOrg, useAuth } from "@/lib/auth";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import "./workspace.css";

const primary = [
  ["/dashboard", "Overview", "dashboard"], ["/inbox", "Shared inbox", "inbox"],
  ["/contacts", "Contacts", "contacts"], ["/orders", "Orders", "orders"],
  ["/operations", "Operations", "intelligence"], ["/approvals", "Approvals", "approvals"],
] as const;

const tools = [
  ["/onboarding", "Guided setup", "learning"], ["/campaigns", "Campaigns", "campaigns"],
  ["/sales", "Sales", "sales"], ["/inventory", "Inventory", "inventory"],
  ["/content", "Content", "content"], ["/ads", "Ads", "ads"],
  ["/analysis", "Analysis", "analysis"], ["/learning", "Learning", "learning"],
  ["/intelligence", "Intelligence", "intelligence"], ["/settings", "Settings", "settings"],
] as const;

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const { auth, ready, logout, setOrg } = useAuth();
  const router = useRouter();
  const path = usePathname();
  const menu = useRef<HTMLDialogElement>(null);

  useEffect(() => { if (ready && !auth) router.replace("/login"); }, [auth, ready, router]);
  useEffect(() => { menu.current?.close(); }, [path]);

  if (!ready) return <div className="ws-centered" role="status">Loading workspace…</div>;
  if (!auth) return null;
  const org = currentOrg(auth);
  const isInbox = path === "/inbox";
  const isOverview = path === "/dashboard";
  const title = [...primary, ...tools].find(([href]) => path === href || path.startsWith(href + "/"))?.[1] ?? "Account";
  const switchOrg = (id: string) => {
    if (id === org?.organizationId) return;
    // Drop resource links and filters from the previous workspace before mounting the new tenant.
    window.history.replaceState(window.history.state, "", path);
    setOrg(id);
    menu.current?.close();
  };
  const navLink = ([href, label, icon]: readonly [string, string, AppIconName]) => (
    <Link key={href} className="ws-nav-link" href={href}
      aria-current={path === href || path.startsWith(href + "/") ? "page" : undefined}
      onClick={() => menu.current?.close()}>
      <AppIcon name={icon}/><span>{label}</span>
    </Link>
  );
  const sidebar = (id: string) => <>
    <div className="ws-brand"><span className="ws-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 8 5v8l-8 5-8-5V8l8-5Z"/><path d="m8 10 4-2.5 4 2.5v4l-4 2.5L8 14v-4Z"/><path d="M12 7.5V3m4 7 4-2.5M8 10 4 8m8 8.5V21m-4-7-4 2"/></svg></span><strong>NEXUS <span>AI</span></strong></div>
    <div className="ws-switcher">
      <label htmlFor={id}>Workspace</label>
      <select id={id} className="ws-control" value={org?.organizationId ?? ""} onChange={event => switchOrg(event.target.value)}>
        {auth.memberships.map(item => <option key={item.organizationId} value={item.organizationId}>{item.organizationName}</option>)}
      </select>
    </div>
    <nav className="ws-nav" aria-label="Main navigation">
      {primary.map(navLink)}
      <details open={tools.some(([href]) => path === href || path.startsWith(href + "/")) || undefined}>
        <summary>More tools</summary>
        {tools.filter(([href]) => href !== "/onboarding" || org?.role === "owner" || org?.role === "admin").map(navLink)}
      </details>
    </nav>
    <div className="ws-account">
      <Link href="/account" className="ws-account-link" onClick={() => menu.current?.close()}><span className="ws-avatar" aria-hidden="true">{auth.user.fullName.slice(0, 1).toUpperCase()}</span><span className="ws-truncate">{auth.user.fullName}<small className="ws-truncate">{org?.role}</small></span></Link>
      <button className="ws-control" type="button" onClick={() => void logout()}>Sign out</button>
    </div>
  </>;

  return <div className="ws-shell">
    <a href="#main-content" className="skip-link">Skip to content</a>
    <aside className="ws-sidebar">{sidebar("desktop-workspace")}</aside>
    <dialog className="ws-menu" ref={menu} aria-label="Workspace navigation">
      <form method="dialog"><button className="ws-control">Close menu</button></form>
      {sidebar("mobile-workspace")}
    </dialog>
    <main className="ws-main">
      <header className="ws-topbar">
        <button className="ws-control ws-menu-trigger" type="button" onClick={() => menu.current?.showModal()} aria-label="Open workspace menu">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.75"><path d="M4 6h16M4 12h16M4 18h16"/></svg>
        </button>
        <span className="ws-truncate">{org?.organizationName}</span><span className="ws-crumb" aria-hidden="true">/</span><strong>{title}</strong>
      </header>
      <div id="main-content" tabIndex={-1} key={org?.organizationId}
        className={isInbox ? "ws-inbox-host" : isOverview ? "ws-overview-host" : "ws-legacy-host min-w-0 p-4 sm:p-8"}>{children}</div>
    </main>
  </div>;
}
