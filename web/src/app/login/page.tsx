"use client";
import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { Alert } from "@/components/ui";

function LoginForm() {
  const { login } = useAuth();
  const router = useRouter();
  const search = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  useEffect(() => {
    if (search.get("expired") === "1") setInfo("Your session expired. Please sign in again.");
    const oauthError = search.get("error");
    if (oauthError) setErr(oauthError);
  }, [search]);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!email.trim()) errs.email = "Email is required";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.email = "Enter a valid email address";
    if (!password) errs.password = "Password is required";
    return errs;
  };

  const inputClass = (name: string, extra = "") => {
    const bad = (touched[name] || err) && fieldErrors[name];
    return `input ${bad ? "border-red-500 bg-red-50 focus:ring-red-200" : ""} ${extra}`.trim();
  };

  const continueWithGoogle = async () => {
    setErr(null); setGoogleLoading(true);
    try {
      const { url } = await api<{ url: string }>("/auth/google/start", { auth: false, org: false });
      window.location.href = url;
    } catch (ex: unknown) {
      setErr(ex instanceof Error ? ex.message : "Could not start Google sign-in.");
      setGoogleLoading(false);
    }
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const errs = validate();
    setFieldErrors(errs);
    setTouched({ email: true, password: true });
    if (Object.keys(errs).length) {
      setErr("Please fix the highlighted fields.");
      return;
    }
    setLoading(true);
    try {
      await login(email.trim(), password);
      router.push("/dashboard");
    } catch (ex: unknown) {
      const errObj = ex as { message?: string; data?: { error?: string; details?: Array<{ field?: string; message?: string }> } };
      const data = errObj?.data;
      const details = Array.isArray(data?.details) ? data.details : [];
      if (details.length) {
        const fe: Record<string, string> = {};
        for (const d of details) if (d?.field) fe[d.field] = d.message || "Invalid value";
        setFieldErrors(fe);
        setTouched({ email: true, password: true });
        setErr(data?.error || "Please fix the highlighted fields.");
      } else {
        setErr(errObj?.message || "Unable to sign in. Check your credentials and try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2">
      <div className="hidden lg:flex flex-col justify-between p-12 bg-slate-950 text-white">
        <div>
          <div className="text-2xl font-semibold tracking-tight">NEXUS <span className="text-emerald-300">AI</span></div>
          <p className="mt-4 max-w-md text-slate-300">One platform to run conversations, marketing, approvals, and growth — with AI that asks before important decisions.</p>
        </div>
        <div className="grid grid-cols-2 gap-4 text-sm text-slate-300">
          <div className="rounded-xl border border-white/10 bg-white/5 p-4"><div className="text-white font-medium">Unified Inbox</div><div>WhatsApp & Meta channels with AI assist.</div></div>
          <div className="rounded-xl border border-white/10 bg-white/5 p-4"><div className="text-white font-medium">Approvals</div><div>Autonomous where safe, approval-gated where it matters.</div></div>
          <div className="rounded-xl border border-white/10 bg-white/5 p-4"><div className="text-white font-medium">Campaigns & ROI</div><div>Broadcasts, tracking, orders, and attribution.</div></div>
          <div className="rounded-xl border border-white/10 bg-white/5 p-4"><div className="text-white font-medium">Content & Ads</div><div>Plan, schedule, and manage with control.</div></div>
        </div>
      </div>
      <div className="flex items-center justify-center p-6 sm:p-10">
        <div className="w-full max-w-md card p-8">
          <div className="mb-6"><h1 className="text-2xl font-semibold">Sign in</h1><p className="text-sm text-slate-500 mt-1">Access your NEXUS AI workspace</p></div>
          <button type="button" className="btn-secondary w-full mb-4" onClick={continueWithGoogle} disabled={loading || googleLoading}>{googleLoading ? "Redirecting…" : "Continue with Google"}</button>
          <div className="relative mb-4"><div className="absolute inset-0 flex items-center"><div className="w-full border-t border-slate-200" /></div><div className="relative flex justify-center text-xs uppercase"><span className="bg-white px-2 text-slate-500">Or sign in with email</span></div></div>
          <form className="space-y-4" onSubmit={onSubmit} noValidate>
            <div>
              <label className="label" htmlFor="email">Email</label>
              <input
                id="email"
                className={inputClass("email")}
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => { setEmail(e.target.value); if (fieldErrors.email) setFieldErrors(f => ({ ...f, email: "" })); }}
                onBlur={() => { setTouched(t => ({ ...t, email: true })); setFieldErrors(validate()); }}
                aria-invalid={!!(touched.email && fieldErrors.email)}
                aria-describedby={touched.email && fieldErrors.email ? "email-error" : undefined}
              />
              {touched.email && fieldErrors.email && <p id="email-error" className="mt-1 text-sm text-red-600">{fieldErrors.email}</p>}
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="label mb-0" htmlFor="password">Password</label>
                <Link href="/forgot-password" className="text-sm font-medium text-emerald-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700">Forgot password?</Link>
              </div>
              <div className="relative">
                <input
                  id="password"
                  className={inputClass("password", "pr-20")}
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); if (fieldErrors.password) setFieldErrors(f => ({ ...f, password: "" })); }}
                  onBlur={() => { setTouched(t => ({ ...t, password: true })); setFieldErrors(validate()); }}
                  aria-invalid={!!(touched.password && fieldErrors.password)}
                  aria-describedby={touched.password && fieldErrors.password ? "password-error" : undefined}
                />
                <button
                  type="button"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700"
                  onClick={() => setShowPassword(v => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </div>
              {touched.password && fieldErrors.password && <p id="password-error" className="mt-1 text-sm text-red-600">{fieldErrors.password}</p>}
            </div>
            {info && <Alert variant="warning">{info}</Alert>}
            {err && <Alert variant="error">{err}</Alert>}
            <button className="btn-primary w-full" disabled={loading || googleLoading}>{loading ? "Signing in…" : "Sign in"}</button>
          </form>
          <p className="mt-6 text-sm text-slate-500">New to NEXUS AI? <Link href="/register" className="font-medium text-emerald-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700">Create a workspace</Link></p>
        </div>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex items-center justify-center p-6 text-slate-500">Loading…</div>}>
      <LoginForm />
    </Suspense>
  );
}
