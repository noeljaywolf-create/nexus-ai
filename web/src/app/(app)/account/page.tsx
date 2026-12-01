"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { api, type AuthState } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Alert, PageHeader } from "@/components/ui";

function message(error: unknown): string {
  if (error instanceof Error && error.message === "Failed to fetch") return "Cannot reach NEXUS right now. Check that the API is running, then try again.";
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

export default function AccountPage() {
  const { auth, updateUser } = useAuth();
  const [name, setName] = useState(auth?.user.fullName ?? "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [busy, setBusy] = useState<"profile" | "password" | "email" | null>(null);
  const [profileResult, setProfileResult] = useState("");
  const [passwordResult, setPasswordResult] = useState("");
  const [profileError, setProfileError] = useState("");
  const [passwordError, setPasswordError] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [emailPassword, setEmailPassword] = useState("");
  const [emailResult, setEmailResult] = useState("");
  const [emailError, setEmailError] = useState("");
  const [devConfirmToken, setDevConfirmToken] = useState("");

  useEffect(() => { setName(auth?.user.fullName ?? ""); }, [auth?.user.fullName]);

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProfileError(""); setProfileResult(""); setBusy("profile");
    try {
      const response = await api<{ user: AuthState["user"] }>("/auth/me", {
        method: "PATCH", org: false, body: JSON.stringify({ fullName: name.trim() }),
      });
      updateUser(response.user);
      setProfileResult("Your name has been updated.");
    } catch (error) { setProfileError(message(error)); }
    finally { setBusy(null); }
  };

  const savePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPasswordError(""); setPasswordResult("");
    if (newPassword !== confirmPassword) { setPasswordError("New passwords do not match."); return; }
    setBusy("password");
    try {
      await api("/auth/change-password", { method: "POST", org: false,
        body: JSON.stringify({ currentPassword, newPassword }) });
      setCurrentPassword(""); setNewPassword(""); setConfirmPassword("");
      setPasswordResult("Password changed. Other devices have been signed out.");
    } catch (error) { setPasswordError(message(error)); }
    finally { setBusy(null); }
  };

  const requestEmail = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setEmailError(""); setEmailResult(""); setDevConfirmToken(""); setBusy("email");
    try {
      const result = await api<{ ok: true; devConfirmToken?: string }>("/auth/email-change/request", {
        method: "POST", org: false, body: JSON.stringify({ newEmail, currentPassword: emailPassword }),
      });
      setEmailPassword("");
      setEmailResult("Check your new email address for a confirmation link. Your current email stays in place until confirmed. The link expires in 15 minutes.");
      if (result.devConfirmToken) setDevConfirmToken(result.devConfirmToken);
    } catch (error) { setEmailError(message(error)); }
    finally { setBusy(null); }
  };

  return <div className="mx-auto max-w-2xl space-y-6">
    <PageHeader title="Your account" description="Manage your personal details and sign-in password." />
    <section className="rounded-2xl border bg-white p-6">
      <h2 className="text-lg font-semibold">Personal details</h2>
      <p className="mt-1 text-sm text-slate-600">Email: {auth?.user.email}</p>
      <form onSubmit={saveProfile} className="mt-4 space-y-3">
        <label className="block text-sm font-medium" htmlFor="account-name">Your name</label>
        <input id="account-name" className="input" value={name} onChange={e => setName(e.target.value)} minLength={2} maxLength={200} required autoComplete="name" />
        {profileError ? <Alert variant="error">{profileError}</Alert> : null}
        {profileResult ? <Alert variant="success">{profileResult}</Alert> : null}
        <button className="btn-primary" type="submit" disabled={busy !== null}>{busy === "profile" ? "Saving..." : "Save name"}</button>
      </form>
    </section>
    <section className="rounded-2xl border bg-white p-6">
      <h2 className="text-lg font-semibold">Change email address</h2>
      <p className="mt-1 text-sm text-slate-600">Confirm your password, then verify the new inbox before the address changes. Confirmation signs out all devices.</p>
      <form onSubmit={requestEmail} className="mt-4 space-y-3">
        <label className="block text-sm font-medium" htmlFor="new-email">New email address</label>
        <input id="new-email" className="input" type="email" autoComplete="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} maxLength={320} required />
        <label className="block text-sm font-medium" htmlFor="email-password">Current password</label>
        <input id="email-password" className="input" type="password" autoComplete="current-password" value={emailPassword} onChange={e => setEmailPassword(e.target.value)} required />
        {emailError ? <Alert variant="error">{emailError}</Alert> : null}
        {emailResult ? <Alert variant="success">{emailResult}</Alert> : null}
        {devConfirmToken ? <Alert variant="warning" title="Email sending is in test mode"><Link className="underline" href={`/confirm-email#token=${encodeURIComponent(devConfirmToken)}`}>Confirm this test change</Link>.</Alert> : null}
        <button className="btn-primary" type="submit" disabled={busy !== null}>{busy === "email" ? "Sending..." : "Send confirmation link"}</button>
      </form>
    </section>
    <section className="rounded-2xl border bg-white p-6">
      <h2 className="text-lg font-semibold">Change password</h2>
      <form onSubmit={savePassword} className="mt-4 space-y-3">
        <label className="block text-sm font-medium" htmlFor="current-password">Current password</label>
        <input id="current-password" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} required />
        <label className="block text-sm font-medium" htmlFor="new-password">New password (at least 10 characters)</label>
        <input id="new-password" className="input" type="password" autoComplete="new-password" minLength={10} maxLength={200} value={newPassword} onChange={e => setNewPassword(e.target.value)} required />
        <label className="block text-sm font-medium" htmlFor="confirm-password">Confirm new password</label>
        <input id="confirm-password" className="input" type="password" autoComplete="new-password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required />
        {passwordError ? <Alert variant="error">{passwordError}</Alert> : null}
        {passwordResult ? <Alert variant="success">{passwordResult}</Alert> : null}
        <button className="btn-primary" type="submit" disabled={busy !== null}>{busy === "password" ? "Changing..." : "Change password"}</button>
      </form>
    </section>
  </div>;
}
