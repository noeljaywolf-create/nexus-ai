export const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "http://127.0.0.1:3002/api/v1";

export type Membership = { organizationId: string; organizationName: string; role: string };
export type AuthState = {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: string;
  user: { id: string; fullName: string; email: string };
  memberships: Membership[];
  currentOrgId?: string;
};

const KEY = "nexus_auth";
let refreshPromise: Promise<AuthState | null> | null = null;

export function getStoredAuth(): AuthState | null {
  if (typeof window === "undefined") return null;
  try { const raw = localStorage.getItem(KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}
export function setStoredAuth(auth: AuthState | null) {
  if (typeof window === "undefined") return;
  if (!auth) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(auth));
}

function isExpired(expiresAt?: string) {
  if (!expiresAt) return true;
  const t = new Date(expiresAt).getTime();
  return !Number.isFinite(t) || t <= Date.now();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

async function doRefresh(current: AuthState): Promise<AuthState | null> {
  if (!current.refreshToken || isExpired(current.refreshExpiresAt)) return null;
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: current.refreshToken }),
    });
    const text = await res.text();
    let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    const record = asRecord(data);
    if (!res.ok || typeof record?.accessToken !== "string") return null;
    const next: AuthState = { ...current, ...(record as Partial<AuthState>), currentOrgId: current.currentOrgId || (Array.isArray(record.memberships) ? (record.memberships[0] as Membership | undefined)?.organizationId : undefined) };
    setStoredAuth(next);
    return next;
  } catch {
    return null;
  }
}

async function ensureFreshAuth(): Promise<AuthState | null> {
  const current = getStoredAuth();
  if (!current?.refreshToken) return current;
  // if access token likely still fine, don't refresh preemptively; rely on 401 handling
  if (!refreshPromise) {
    refreshPromise = doRefresh(current).finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

function handleSessionExpired() {
  setStoredAuth(null);
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login") && !window.location.pathname.startsWith("/register")) {
    window.location.href = "/login?expired=1";
  }
}

export async function api<T = unknown>(path: string, opts: RequestInit & { auth?: boolean; org?: boolean; _retried?: boolean } = {}): Promise<T> {
  const auth = getStoredAuth();
  const headers: Record<string, string> = { ...(opts.headers as Record<string, string> | undefined ?? {}) };
  if (!(opts.body instanceof FormData) && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  if (opts.auth !== false && auth?.accessToken) headers["Authorization"] = `Bearer ${auth.accessToken}`;
  const orgId = auth?.currentOrgId || auth?.memberships?.[0]?.organizationId;
  if (opts.org !== false && orgId) headers["x-org-id"] = orgId;
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
  const text = await res.text();
  let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (res.status === 401 && opts.auth !== false && !opts._retried && path !== "/auth/login" && path !== "/auth/register" && path !== "/auth/refresh") {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException("Aborted", "AbortError");
    const refreshed = await ensureFreshAuth();
    if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException("Aborted", "AbortError");
    if (refreshed?.accessToken) {
      return api<T>(path, { ...opts, _retried: true });
    }
    handleSessionExpired();
    throw Object.assign(new Error("Your session expired. Please sign in again."), { status: 401, data, code: "SESSION_EXPIRED" });
  }

  if (!res.ok) {
    const record = asRecord(data);
    const message = typeof record?.error === "string" ? record.error : typeof record?.message === "string" ? record.message : `Request failed (${res.status})`;
    throw Object.assign(new Error(message), { status: res.status, data });
  }
  return data as T;
}

export function formatMoney(cents?: number | null, currency = "USD") {
  if (cents == null) return "—";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100);
}
export function formatDate(v?: string | null) {
  if (!v) return "—";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? v : d.toLocaleString();
}
