"use client";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api, getStoredAuth, setStoredAuth, type AuthState, type Membership } from "./api";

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

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => { setAuth(getStoredAuth()); setReady(true); }, []);

  const persist = useCallback((a: AuthState | null) => { setAuth(a); setStoredAuth(a); }, []);

  const applyResult = useCallback((res: Partial<AuthState> & Pick<AuthState, "accessToken" | "refreshToken" | "refreshExpiresAt" | "user" | "memberships">) => {
    const a: AuthState = { ...res, currentOrgId: res.memberships?.[0]?.organizationId } as AuthState;
    persist(a);
    return a;
  }, [persist]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await api<Partial<AuthState> & Pick<AuthState, "accessToken" | "refreshToken" | "refreshExpiresAt" | "user" | "memberships">>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }), auth: false, org: false });
    applyResult(res);
  }, [applyResult]);
  const register = useCallback(async (payload: { organizationName: string; fullName: string; email: string; password: string }) => {
    const res = await api<Partial<AuthState> & Pick<AuthState, "accessToken" | "refreshToken" | "refreshExpiresAt" | "user" | "memberships">>("/auth/register", { method: "POST", body: JSON.stringify(payload), auth: false, org: false });
    applyResult(res);
  }, [applyResult]);
  const logout = useCallback(async () => {
    try { if (auth?.refreshToken) await api("/auth/logout", { method: "POST", body: JSON.stringify({ refreshToken: auth.refreshToken }), org: false }); } catch {}
    persist(null);
  }, [auth, persist]);
  const setOrg = useCallback((orgId: string) => { if (!auth) return; persist({ ...auth, currentOrgId: orgId }); }, [auth, persist]);
  const updateUser = useCallback((user: AuthState["user"]) => { if (!auth || auth.user.id !== user.id) return; persist({ ...auth, user }); }, [auth, persist]);
  const clearLocalAuth = useCallback(() => persist(null), [persist]);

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
