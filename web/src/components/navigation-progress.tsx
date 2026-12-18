"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * Modern top loading bar for route transitions (all pages, mounted in the
 * root layout). Starts on internal link clicks and on pathname/search
 * changes, trickles toward 90% while navigation settles, then completes and
 * fades. Purely indicative — it never blocks input and makes no claims
 * about data; page-level loading states remain the source of truth.
 */
function NavigationProgressInner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);
  const timers = useRef<number[]>([]);
  const first = useRef(true);

  const clearTimers = () => {
    timers.current.forEach((t) => window.clearInterval(t));
    timers.current = [];
  };

  const start = () => {
    clearTimers();
    setVisible(true);
    setProgress(12);
    const trickle = window.setInterval(() => {
      setProgress((p) => {
        if (p >= 90) return p;
        const next = p + Math.max(1, (90 - p) * 0.12);
        return Math.min(next, 90);
      });
    }, 140);
    timers.current.push(trickle);
  };

  const finish = () => {
    clearTimers();
    setVisible(true);
    setProgress(100);
    const t = window.setTimeout(() => { setVisible(false); setProgress(0); }, 320);
    timers.current.push(t);
  };

  // Start on internal navigations (link clicks) so the bar reacts instantly.
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) return;
      try {
        const url = new URL(anchor.href, window.location.href);
        if (url.origin !== window.location.origin) return;
        if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      } catch { return; }
      start();
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Complete when the route actually changes; first mount only completes
  // the initial navigation signal.
  const locationKey = `${pathname}?${searchParams.toString()}`;
  const previous = useRef(locationKey);
  useEffect(() => {
    if (first.current) { first.current = false; previous.current = locationKey; return; }
    if (previous.current !== locationKey) {
      previous.current = locationKey;
      finish();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationKey]);

  useEffect(() => () => clearTimers(), []);

  if (!visible) return null;
  return (
    <div className="nav-progress" role="progressbar" aria-label="Loading page" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress)}>
      <div className="nav-progress-bar" style={{ width: `${progress}%` }} />
    </div>
  );
}

export function NavigationProgress() {
  return <Suspense fallback={null}><NavigationProgressInner /></Suspense>;
}
