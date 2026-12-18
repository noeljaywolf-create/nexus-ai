"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import { apiError } from "@/components/workspace-ui";
import { currentOrg, useAuth } from "./auth";

export function useWorkspaceQuery<T>(path: string | null, revision = 0, interval = 0) {
  const { auth } = useAuth();
  const orgId = currentOrg(auth)?.organizationId;
  const userId = auth?.user.id;
  const key = `${userId ?? ""}:${orgId ?? ""}:${path ?? ""}`;
  const [state, setState] = useState<{ key: string; data: T | null; error: string | null; status?: number } | null>(null);
  useEffect(() => {
    if (!path || !orgId || !userId) return;
    const controller = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      try {
        const data = await api<T>(path, { signal: controller.signal, cache: "no-store" });
        if (!controller.signal.aborted) setState({ key, data, error: null });
      } catch (error) {
        if (controller.signal.aborted) return;
        const status = error instanceof Error && "status" in error ? Number(error.status) : undefined;
        setState(previous => ({ key, error: apiError(error), status,
          data: status === 403 || status === 404 || previous?.key !== key ? null : previous.data }));
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = interval ? window.setInterval(() => { if (!document.hidden) void load(); }, interval) : undefined;
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [key, path, orgId, userId, revision, interval]);
  const current = path && orgId && userId && state?.key === key ? state : null;
  // Additive: `isStale` is true when previous data is retained after a failed
  // refresh for the same key, so consumers can render a stale-data notice
  // instead of silently presenting last-known values as current.
  const isStale = Boolean(current?.error && current.data != null);
  return { data: current?.data ?? null, error: current?.error ?? null, loading: Boolean(path && orgId && userId && !current), isStale };
}
