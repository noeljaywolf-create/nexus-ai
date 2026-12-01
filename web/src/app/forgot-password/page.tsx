"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { Alert } from "@/components/ui";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [devResetToken, setDevResetToken] = useState("");

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(""); setMessage(""); setDevResetToken(""); setBusy(true);
    try {
      const result = await api<{ ok: true; devResetToken?: string }>("/auth/forgot-password", {
        method: "POST", auth: false, org: false, body: JSON.stringify({ email: email.trim() }),
      });
      setMessage("If that email address is registered, we sent a password reset link. It expires in 15 minutes.");
      if (result.devResetToken) setDevResetToken(result.devResetToken);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not request a password reset. Please try again.");
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-6 bg-slate-50">
      <div className="w-full max-w-md card p-8 space-y-5">
        <div>
          <h1 className="text-2xl font-semibold">Reset your password</h1>
          <p className="text-sm text-slate-500 mt-1">Enter your account email and we’ll send a reset link.</p>
        </div>
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">Email</label>
            <input id="email" className="input" type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} required />
          </div>
          {error && <Alert variant="error">{error}</Alert>}
          {message && <Alert variant="success">{message}</Alert>}
          {devResetToken && <Alert variant="warning">Email sending is in test mode. <Link className="font-medium underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700" href={`/reset-password#token=${encodeURIComponent(devResetToken)}`}>Open reset link</Link>.</Alert>}
          <button className="btn-primary w-full" type="submit" disabled={busy}>{busy ? "Sending…" : "Send reset link"}</button>
        </form>
        <p className="text-sm text-slate-500"><Link href="/login" className="font-medium text-teal-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700">Back to sign in</Link></p>
      </div>
    </div>
  );
}
