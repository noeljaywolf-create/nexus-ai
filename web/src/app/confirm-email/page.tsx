"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { useAuth } from "@/lib/auth";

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
  return <main className="mx-auto max-w-lg p-8 space-y-5">
    <h1 className="text-2xl font-semibold">Confirm new email</h1>
    <p className="text-slate-600">Confirm only if you requested this change for your NEXUS account.</p>
    {!token && !message && <p role="alert">No confirmation link was found. Request a new one from Account settings.</p>}
    {error && <p role="alert" className="text-red-700">{error}</p>}
    {message && <p role="status" className="text-teal-700">{message}</p>}
    {token && <button type="button" className="btn-primary" disabled={busy} onClick={confirm}>{busy ? "Confirming…" : "Confirm email change"}</button>}
    <p><Link className="text-teal-700 underline" href="/login">Go to sign in</Link></p>
  </main>;
}
