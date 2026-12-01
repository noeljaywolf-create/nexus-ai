"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Alert } from "@/components/ui";

export default function ConfirmEmailPage() {
  const { logout } = useAuth();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (!value) return;
    setToken(value);
    window.history.replaceState(null, "", "/confirm-email");
  }, []);
  const confirm = async () => {
    setError(""); setBusy(true);
    try {
      await api("/auth/email-change/confirm", { method: "POST", auth: false, org: false, body: JSON.stringify({ token }) });
      await logout();
      setToken("");
      setMessage("Your email has changed. All devices were signed out. Sign in with your new email address.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not confirm this link. Request a new one from Account settings."); }
    finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <main className="card w-full max-w-md space-y-5 p-8">
        <div>
          <h1 className="text-2xl font-semibold">Confirm new email</h1>
          <p className="mt-1 text-sm text-slate-500">Confirm only if you requested this change for your NEXUS account.</p>
        </div>
        {!token && !message && <Alert variant="warning">No confirmation link was found. Request a new one from Account settings.</Alert>}
        {error && <Alert variant="error">{error}</Alert>}
        {message && <Alert variant="success">{message}</Alert>}
        {token && <button type="button" className="btn-primary w-full" disabled={busy} onClick={confirm}>{busy ? "Confirming…" : "Confirm email change"}</button>}
        <p className="text-sm text-slate-500"><Link className="font-medium text-teal-700 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700" href="/login">Go to sign in</Link></p>
      </main>
    </div>
  );
}
