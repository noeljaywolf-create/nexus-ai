// The browser only talks to the same-origin API proxy; cookies never cross a JS-visible boundary.
export const API_BASE = "/api/v1";

export type Membership = { organizationId: string; organizationName: string; role: string };
export type AuthState = {
  user: { id: string; fullName: string; email: string };
  memberships: Membership[];
  currentOrgId?: string;
};
export type AuthResult = Pick<AuthState, "user" | "memberships">;

const ORG_KEY = "nexus_org_id";
let currentAuth: AuthState | null = null;
let refreshPromise: Promise<boolean> | null = null;
const listeners = new Set<(auth: AuthState | null) => void>();

export function clearLegacyAuth() {
  if (typeof window !== "undefined") {
    try { localStorage.removeItem("nexus_auth"); } catch { /* Storage may be disabled. */ }
  }
}
export function getStoredAuth(): AuthState | null { return currentAuth; }
export function subscribeAuth(listener: (auth: AuthState | null) => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export function setStoredAuth(auth: AuthState | null) {
  currentAuth = auth;
  if (typeof window !== "undefined") {
    try {
      // Purge credentials left behind by older browser versions.
      clearLegacyAuth();
      if (auth?.currentOrgId) localStorage.setItem(ORG_KEY, auth.currentOrgId);
      else localStorage.removeItem(ORG_KEY);
    } catch { /* In-memory state still works when storage is disabled. */ }
  }
  listeners.forEach(listener => listener(auth));
}
export function applyAuthResult(result: AuthResult): AuthState {
  let preferred: string | null = null;
  if (typeof window !== "undefined") {
    try {
      clearLegacyAuth();
      preferred = localStorage.getItem(ORG_KEY);
    } catch { /* Storage may be disabled. */ }
  }
  const currentOrgId = result.memberships.find(m => m.organizationId === preferred)?.organizationId
    ?? result.memberships[0]?.organizationId;
  const next = { user: result.user, memberships: result.memberships, currentOrgId };
  setStoredAuth(next);
  return next;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

async function refreshSession(): Promise<boolean> {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      try {
        const res = await fetch(`${API_BASE}/auth/browser/refresh`, { method: "POST", credentials: "include" });
        if (!res.ok) return false;
        // The browser refresh contract returns user and memberships, not tokens.
        const result = await res.json() as AuthResult;
        if (!result?.user || !Array.isArray(result.memberships)) return false;
        applyAuthResult(result);
        return true;
      } catch { return false; }
    })().finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
}

function handleSessionExpired() {
  setStoredAuth(null);
  if (typeof window !== "undefined" && !["/login", "/register"].some(path => window.location.pathname.startsWith(path))) {
    window.location.href = "/login?expired=1";
  }
}

export async function api<T = unknown>(path: string, opts: RequestInit & { auth?: boolean; org?: boolean; _retried?: boolean } = {}): Promise<T> {
  const { auth: needsAuth = true, org = true, _retried, ...request } = opts;
  const headers = new Headers(request.headers);
  if (!(request.body instanceof FormData) && request.body != null && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const orgId = currentAuth?.currentOrgId ?? currentAuth?.memberships[0]?.organizationId;
  if (org && orgId) headers.set("x-org-id", orgId);
  const res = await fetch(`${API_BASE}${path}`, { ...request, credentials: "include", headers });
  const text = await res.text();
  let data: unknown = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }

  if (res.status === 401 && needsAuth && !_retried && !path.startsWith("/auth/browser/")) {
    if (request.signal?.aborted) throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    const refreshed = await refreshSession();
    if (request.signal?.aborted) throw request.signal.reason ?? new DOMException("Aborted", "AbortError");
    if (refreshed) {
      const activeOrg = currentAuth?.currentOrgId ?? currentAuth?.memberships[0]?.organizationId;
      if (org && orgId !== activeOrg) throw new DOMException("Workspace changed", "AbortError");
      return api<T>(path, { ...opts, _retried: true });
    }
    // /me is also used to discover whether an anonymous browser has a session.
    if (path !== "/auth/me") handleSessionExpired();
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
