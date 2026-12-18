"use client";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { Alert } from "@/components/ui";

type Form = { organizationName: string; fullName: string; email: string; password: string };

export default function RegisterPage() {
  const { register } = useAuth();
  const router = useRouter();
  const [form, setForm] = useState<Form>({ organizationName: "", fullName: "", email: "", password: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof Form, string>>>({});
  const [touched, setTouched] = useState<Partial<Record<keyof Form, boolean>>>({});
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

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

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setForm(f => ({ ...f, [k]: v }));
    if (fieldErrors[k]) setFieldErrors(fe => ({ ...fe, [k]: "" }));
  };

  const validate = (f = form) => {
    const errs: Partial<Record<keyof Form, string>> = {};
    if (!f.organizationName.trim()) errs.organizationName = "Organization name is required";
    else if (f.organizationName.trim().length < 2) errs.organizationName = "Must be at least 2 characters";
    if (!f.fullName.trim()) errs.fullName = "Full name is required";
    else if (f.fullName.trim().length < 2) errs.fullName = "Must be at least 2 characters";
    if (!f.email.trim()) errs.email = "Email is required";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) errs.email = "Enter a valid email address";
    if (!f.password) errs.password = "Password is required";
    else if (f.password.length < 10) errs.password = "Password must be at least 10 characters";
    return errs;
  };

  const inputClass = (name: keyof Form, extra = "") => {
    const bad = (touched[name] || err) && fieldErrors[name];
    return `input ${bad ? "border-red-500 bg-red-50 focus:ring-red-200" : ""} ${extra}`.trim();
  };

  const onBlur = (k: keyof Form) => () => {
    setTouched(t => ({ ...t, [k]: true }));
    setFieldErrors(validate());
  };

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const errs = validate();
    setFieldErrors(errs);
    setTouched({ organizationName: true, fullName: true, email: true, password: true });
    if (Object.keys(errs).length) {
      setErr("Please fix the highlighted fields.");
      return;
    }
    setLoading(true);
    try {
      await register({
        organizationName: form.organizationName.trim(),
        fullName: form.fullName.trim(),
        email: form.email.trim(),
        password: form.password,
      });
      router.push("/dashboard");
    } catch (ex: unknown) {
      const errObj = ex as { message?: string; data?: { error?: string; details?: Array<{ field?: string; message?: string }> } };
      const data = errObj?.data;
      const details = Array.isArray(data?.details) ? data.details : [];
      if (details.length) {
        const fe: Partial<Record<keyof Form, string>> = {};
        for (const d of details) if (d?.field) fe[d.field as keyof Form] = d.message || "Invalid value";
        setFieldErrors(fe);
        setTouched({ organizationName: true, fullName: true, email: true, password: true });
        setErr(data?.error || "Please fix the highlighted fields.");
      } else {
        const msg = errObj?.message || "Registration failed. Please try again.";
        setErr(msg);
        if (/email/i.test(msg)) setFieldErrors(fe => ({ ...fe, email: msg }));
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 sm:p-10">
      <div className="w-full max-w-lg card p-8">
        <div className="mb-6"><div className="text-sm font-medium text-emerald-700 mb-2">NEXUS AI</div><h1 className="text-2xl font-semibold">Create your workspace</h1><p className="text-sm text-slate-500 mt-1">Set up your organization and owner account</p></div>
        <button type="button" className="btn-secondary w-full mb-4" onClick={continueWithGoogle} disabled={loading || googleLoading}>{googleLoading ? "Redirecting…" : "Continue with Google"}</button>
        <div className="relative mb-4"><div className="absolute inset-0 flex items-center"><div className="w-full border-t border-slate-200" /></div><div className="relative flex justify-center text-xs uppercase"><span className="bg-white px-2 text-slate-500">Or create with email</span></div></div>
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={onSubmit} noValidate>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="organizationName">Organization name</label>
            <input id="organizationName" className={inputClass("organizationName")} value={form.organizationName} onChange={set("organizationName")} onBlur={onBlur("organizationName")} autoComplete="organization" aria-invalid={!!(touched.organizationName && fieldErrors.organizationName)} aria-describedby={touched.organizationName && fieldErrors.organizationName ? "organizationName-error" : undefined} />
            {touched.organizationName && fieldErrors.organizationName && <p id="organizationName-error" className="mt-1 text-sm text-red-600">{fieldErrors.organizationName}</p>}
          </div>
          <div>
            <label className="label" htmlFor="fullName">Full name</label>
            <input id="fullName" className={inputClass("fullName")} value={form.fullName} onChange={set("fullName")} onBlur={onBlur("fullName")} autoComplete="name" aria-invalid={!!(touched.fullName && fieldErrors.fullName)} aria-describedby={touched.fullName && fieldErrors.fullName ? "fullName-error" : undefined} />
            {touched.fullName && fieldErrors.fullName && <p id="fullName-error" className="mt-1 text-sm text-red-600">{fieldErrors.fullName}</p>}
          </div>
          <div>
            <label className="label" htmlFor="email">Work email</label>
            <input id="email" className={inputClass("email")} type="email" value={form.email} onChange={set("email")} onBlur={onBlur("email")} autoComplete="email" aria-invalid={!!(touched.email && fieldErrors.email)} aria-describedby={touched.email && fieldErrors.email ? "email-error" : undefined} />
            {touched.email && fieldErrors.email && <p id="email-error" className="mt-1 text-sm text-red-600">{fieldErrors.email}</p>}
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="password">Password</label>
            <div className="relative">
              <input id="password" className={inputClass("password", "pr-20")} type={showPassword ? "text" : "password"} value={form.password} onChange={set("password")} onBlur={onBlur("password")} autoComplete="new-password" aria-invalid={!!(touched.password && fieldErrors.password)} aria-describedby={touched.password && fieldErrors.password ? "password-error" : "password-hint"} />
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? "Hide password" : "Show password"}>
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            {touched.password && fieldErrors.password
              ? <p id="password-error" className="mt-1 text-sm text-red-600">{fieldErrors.password}</p>
              : <p id="password-hint" className="mt-1 text-xs text-slate-500">Use a strong password (at least 10 characters).</p>}
          </div>
          {err && <div className="sm:col-span-2"><Alert variant="error">{err}</Alert></div>}
          <div className="flex items-center gap-3 pt-2 sm:col-span-2"><button className="btn-primary flex-1" disabled={loading || googleLoading}>{loading ? "Creating…" : "Create workspace"}</button><Link href="/login" className="btn-secondary">Sign in</Link></div>
        </form>
      </div>
    </div>
  );
}