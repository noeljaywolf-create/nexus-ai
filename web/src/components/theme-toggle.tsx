"use client";

import { useEffect, useState } from "react";

/**
 * Light/dark theme toggle. The `dark` class on <html> is applied before paint
 * by the boot script in the root layout; this control flips it and persists
 * the choice (localStorage). It renders nothing theme-specific until mounted,
 * so SSR and hydration agree.
 */
export function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);
  useEffect(() => { setDark(document.documentElement.classList.contains("dark")); }, []);
  const toggle = () => {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try { localStorage.setItem("nexus-theme", next ? "dark" : "light"); } catch { /* storage disabled */ }
    setDark(next);
  };
  return (
    <button type="button" className="ws-control ws-theme-toggle" onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"} aria-pressed={dark ?? false}>
      {dark === null ? <span aria-hidden="true" className="h-[15px] w-[15px]" />
        : dark
          ? <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>
          : <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/></svg>}
    </button>
  );
}
