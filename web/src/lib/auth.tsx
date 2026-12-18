"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, applyAuthResult, clearLegacyAuth, getStoredAuth, setStoredAuth, subscribeAuth, type AuthResult, type AuthState, type Membership } from "./api";

type AuthCtx = {
  auth: AuthState | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: { organizationName: string; fullName: string; email: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  setOrg: (orgId: string) => void;
  updateUser: (user: AuthState["user"]) => void;
  clearLocalAuth: () => void;
};

const Ctx = createContext<AuthCtx | null>(null);
type MeResult = AuthState["user"] & { memberships: Membership[] };

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useState<AuthState | null>(getStoredAuth);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    clearLegacyAuth();
    // Returning users with a stored session paint immediately instead of
    // waiting on /auth/me; the me-check below still runs and every data call
    // is authenticated server-side, so an invalid stored session surfaces as
    // a normal 401/redirect rather than stale trust.
    if (getStoredAuth()) setReady(true);
    let active = true;
    const unsubscribe = subscribeAuth(next => { if (active) { setAuth(next); if (next) setReady(true); } });
    void api<MeResult>("/auth/me", { org: false }).then(result => {
      if (active && !getStoredAuth()) {
        const { memberships, id, fullName, email } = result;
        applyAuthResult({ user: { id, fullName, email }, memberships });
      }
    }).catch(() => { /* No existing session, or unavailable server. */ }).finally(() => {
      if (active) setReady(true);
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const result = await api<AuthResult>("/auth/browser/login", { method: "POST", body: JSON.stringify({ email, password }), auth: false, org: false });
    applyAuthResult(result);
  }, []);
  const register = useCallback(async (payload: { organizationName: string; fullName: string; email: string; password: string }) => {
    const result = await api<AuthResult>("/auth/browser/register", { method: "POST", body: JSON.stringify(payload), auth: false, org: false });
    applyAuthResult(result);
  }, []);
  const logout = useCallback(async () => {
    try { await api("/auth/browser/logout", { method: "POST", org: false, auth: false }); }
    catch { /* Clear local UI even when the server is unavailable. */ }
    finally { setStoredAuth(null); }
  }, []);
  const setOrg = useCallback((orgId: string) => {
    const current = getStoredAuth();
    if (current?.memberships.some(m => m.organizationId === orgId)) setStoredAuth({ ...current, currentOrgId: orgId });
  }, []);
  const updateUser = useCallback((user: AuthState["user"]) => {
    const current = getStoredAuth();
    if (current?.user.id === user.id) setStoredAuth({ ...current, user });
  }, []);
  const clearLocalAuth = useCallback(() => setStoredAuth(null), []);

  const value = useMemo(() => ({ auth, ready, login, register, logout, setOrg, updateUser, clearLocalAuth }), [auth, ready, login, register, logout, setOrg, updateUser, clearLocalAuth]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx); if (!v) throw new Error("useAuth must be used within AuthProvider"); return v;
}

export function currentOrg(auth: AuthState | null): Membership | null {
  if (!auth?.memberships?.length) return null;
  return auth.memberships.find(m => m.organizationId === auth.currentOrgId) || auth.memberships[0];
}
