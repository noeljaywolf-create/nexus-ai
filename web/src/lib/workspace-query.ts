"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import { apiError } from "@/components/workspace-ui";

export function useWorkspaceQuery<T>(path: string | null, revision = 0, interval = 0) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null; status?: number } | null>(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let pending = false;
    const load = async () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      try {
        const data = await api<T>(path, { signal: controller.signal, cache: "no-store" });
        if (!controller.signal.aborted) setState({ path, data, error: null });
      } catch (error) {
        if (controller.signal.aborted) return;
        const status = error instanceof Error && "status" in error ? Number(error.status) : undefined;
        setState(previous => ({ path, error: apiError(error), status,
          data: status === 403 || status === 404 || previous?.path !== path ? null : previous.data }));
      } finally {
        pending = false;
      }
    };
    void load();
    const timer = interval ? window.setInterval(() => { if (!document.hidden) void load(); }, interval) : undefined;
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [path, revision, interval]);
  const current = path && state?.path === path ? state : null;
  return { data: current?.data ?? null, error: current?.error ?? null, loading: Boolean(path && !current) };
}
