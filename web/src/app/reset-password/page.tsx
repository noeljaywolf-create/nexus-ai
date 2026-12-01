"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Alert } from "@/components/ui";

export default function ResetPasswordPage() {
  const { logout } = useAuth();
  const [token, setToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    // Strict Mode reruns effects in development. The second pass sees the
    // fragment already removed; do not erase the token captured by the first.
    if (!value) return;
    setToken(value);
    window.history.replaceState(null, "", "/reset-password");
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(""); setMessage("");
    if (!token) { setError("No reset link was found. Request a new password reset link."); return; }
    if (newPassword !== confirm) { setError("Passwords do not match."); return; }
    setBusy(true);
    try {
      await api("/auth/reset-password", {
        method: "POST", auth: false, org: false, body: JSON.stringify({ resetToken: token, newPassword }),
      });
      // Reset revokes sessions server-side; also expire this browser's cookie.
      await logout();
      setToken(""); setNewPassword(""); setConfirm("");
      setMessage("Your password has been reset. Sign in with your new password.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reset password. Request a new link.");
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50">
      <div className="w-full max-w-md card p-8 space-y-5">
        <div>
          <h1 className="text-2xl font-semibold">Set a new password</h1>
          <p className="text-sm text-slate-500 mt-1">Choose a new password for your account. This link can be used once.</p>
        </div>
        {!token && !message && <Alert variant="warning">No reset link was found. Request a new one from the sign-in page.</Alert>}
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="new-password">New password</label>
            <div className="relative">
              <input id="new-password" className="input pr-20" type={showPassword ? "text" : "password"} autoComplete="new-password" minLength={10} maxLength={200} value={newPassword} onChange={e => setNewPassword(e.target.value)} required aria-describedby="new-password-hint" />
              <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 rounded-lg px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700" onClick={() => setShowPassword(v => !v)} aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? "Hide" : "Show"}</button>
            </div>
            <p id="new-password-hint" className="mt-1 text-xs text-slate-500">Use at least 10 characters.</p>
          </div>
          <div>
            <label className="label" htmlFor="confirm-password">Confirm new password</label>
            <input id="confirm-password" className="input" type={showPassword ? "text" : "password"} autoComplete="new-password" minLength={10} maxLength={200} value={confirm} onChange={e => setConfirm(e.target.value)} required />
          </div>
          {error && <Alert variant="error">{error}</Alert>}
          {message && <Alert variant="success">{message}</Alert>}
          <button className="btn-primary w-full" type="submit" disabled={busy || (!token && !message)}>{busy ? "Resetting…" : "Reset password"}</button>
        </form>
        <p className="text-sm text-slate-500"><Link href="/login" className="font-medium text-teal-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">Back to sign in</Link></p>
      </div>
    </div>
  );
}
