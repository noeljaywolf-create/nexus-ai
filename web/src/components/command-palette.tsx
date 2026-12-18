"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AppIcon, type AppIconName } from "@/components/app-icon";

export interface PaletteItem {
  label: string;
  href: string;
  icon: AppIconName;
  hint?: string;
  keywords?: string;
}

/**
 * ⌘K command palette: navigation only, to routes that already exist in the
 * app shell. It never fabricates results — an empty filter shows an honest
 * "no matching page" state, and every row links to a real page/view.
 */
export function CommandPalette({ items }: { items: PaletteItem[] }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const pathname = usePathname();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(item => `${item.label} ${item.hint ?? ""} ${item.keywords ?? ""}`.toLowerCase().includes(q));
  }, [items, query]);

  useEffect(() => { setActive(0); }, [query, open]);
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
      if (event.key === "ArrowDown") { event.preventDefault(); setActive(i => Math.min(i + 1, Math.max(0, filtered.length - 1))); }
      if (event.key === "ArrowUp") { event.preventDefault(); setActive(i => Math.max(i - 1, 0)); }
      if (event.key === "Enter" && filtered[active]) { event.preventDefault(); setOpen(false); router.push(filtered[active].href); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, filtered, active, router]);

  useEffect(() => {
    const toggle = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(value => !value);
      }
    };
    document.addEventListener("keydown", toggle);
    return () => document.removeEventListener("keydown", toggle);
  }, []);

  return <>
    <button type="button" className="ws-control ws-palette-trigger" onClick={() => setOpen(true)} aria-label="Open navigation search (Control K)" aria-keyshortcuts="Control+K">
      <AppIcon name="intelligence" /> <span className="ws-palette-label">Search pages</span> <kbd aria-hidden="true">Ctrl K</kbd>
    </button>
    {open && <div className="ws-palette-backdrop" onClick={() => setOpen(false)}>
      <div className="ws-palette" role="dialog" aria-modal="true" aria-label="Search pages" onClick={event => event.stopPropagation()}>
        <div className="ws-palette-input-row">
          <AppIcon name="intelligence" />
          <input ref={inputRef} value={query} onChange={event => setQuery(event.target.value)} placeholder="Go to a page or inbox view…" aria-label="Search pages and inbox views" />
          <kbd aria-hidden="true">esc</kbd>
        </div>
        {filtered.length ? <ul className="ws-palette-list" role="listbox" aria-label="Pages">
          {filtered.map((item, i) => <li key={item.href + item.label} role="option" aria-selected={i === active}>
            <button type="button" className={i === active ? "is-active" : ""} onMouseEnter={() => setActive(i)} onClick={() => { setOpen(false); router.push(item.href); }}>
              <AppIcon name={item.icon} /><span>{item.label}{item.hint && <small>{item.hint}</small>}</span><span aria-hidden="true">↗</span>
            </button>
          </li>)}
        </ul> : <p className="ws-palette-empty">No matching page for “{query.trim()}”. Try a page name like “Inbox”, “Approvals” or “Settings”.</p>}
        <p className="ws-palette-foot">Navigation only — same pages as the sidebar. Use ↑ ↓ and Enter, or click.</p>
      </div>
    </div>}
  </>;
}
