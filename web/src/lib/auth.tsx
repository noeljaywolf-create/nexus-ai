"use client";
import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { api, getStoredAuth, setStoredAuth, type AuthState, type Membership } from "./api";

type AuthCtx = {
  auth: AuthState | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (payload: { organizationName: string; fullName: string; email: string; password: string }) => Promise<void>;
  logout: () => Promise<void>;
  setOrg: (orgId: string) => void;
};

const Ctx = createContext<AuthCtx | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => { setAuth(getStoredAuth()); setReady(true); }, []);

  const persist = (a: AuthState | null) => { setAuth(a); setStoredAuth(a); };

  const applyResult = (res: any) => {
    const a: AuthState = { ...res, currentOrgId: res.memberships?.[0]?.organizationId };
    persist(a); return a;
  };

  const login = async (email: string, password: string) => {
    const res = await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }), auth: false, org: false });
    applyResult(res);
  };
  const register = async (payload: { organizationName: string; fullName: string; email: string; password: string }) => {
    const res = await api("/auth/register", { method: "POST", body: JSON.stringify(payload), auth: false, org: false });
    applyResult(res);
  };
  const logout = async () => {
    try { if (auth?.refreshToken) await api("/auth/logout", { method: "POST", body: JSON.stringify({ refreshToken: auth.refreshToken }), org: false }); } catch {}
    persist(null);
  };
  const setOrg = (orgId: string) => { if (!auth) return; persist({ ...auth, currentOrgId: orgId }); };

  const value = useMemo(() => ({ auth, ready, login, register, logout, setOrg }), [auth, ready]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx); if (!v) throw new Error("useAuth must be used within AuthProvider"); return v;
}

export function currentOrg(auth: AuthState | null): Membership | null {
  if (!auth?.memberships?.length) return null;
  return auth.memberships.find(m => m.organizationId === auth.currentOrgId) || auth.memberships[0];
}