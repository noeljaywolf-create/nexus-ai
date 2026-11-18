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

async function doRefresh(current: AuthState): Promise<AuthState | null> {
  if (!current.refreshToken || isExpired(current.refreshExpiresAt)) return null;
  try {
    const res = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: current.refreshToken }),
    });
    const text = await res.text();
    let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok || !data?.accessToken) return null;
    const next: AuthState = { ...current, ...data, currentOrgId: current.currentOrgId || data.memberships?.[0]?.organizationId };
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

export async function api<T = any>(path: string, opts: RequestInit & { auth?: boolean; org?: boolean; _retried?: boolean } = {}): Promise<T> {
  const auth = getStoredAuth();
  const headers: Record<string, string> = { ...(opts.headers as any || {}) };
  if (!(opts.body instanceof FormData) && !headers["Content-Type"]) headers["Content-Type"] = "application/json";
  if (opts.auth !== false && auth?.accessToken) headers["Authorization"] = `Bearer ${auth.accessToken}`;
  const orgId = auth?.currentOrgId || auth?.memberships?.[0]?.organizationId;
  if (opts.org !== false && orgId) headers["x-org-id"] = orgId;
  const res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
  const text = await res.text();
  let data: any = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (res.status === 401 && opts.auth !== false && !opts._retried && path !== "/auth/login" && path !== "/auth/register" && path !== "/auth/refresh") {
    const refreshed = await ensureFreshAuth();
    if (refreshed?.accessToken) {
      return api<T>(path, { ...opts, _retried: true });
    }
    handleSessionExpired();
    throw Object.assign(new Error("Your session expired. Please sign in again."), { status: 401, data, code: "SESSION_EXPIRED" });
  }

  if (!res.ok) throw Object.assign(new Error(data?.error || data?.message || `Request failed (${res.status})`), { status: res.status, data });
  return data as T;
}

export function formatMoney(cents?: number | null, currency = "USD") {
  if (cents == null) return "—";
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(cents / 100);
}
export function formatDate(v?: string | null) {
  if (!v) return "—"; const d = new Date(v); return isNaN(d.getTime()) ? v : d.toLocaleString();
}