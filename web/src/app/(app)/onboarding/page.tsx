"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { currentOrg, useAuth } from "@/lib/auth";
import { api } from "@/lib/api";
import { Alert, EmptyState, LoadingState, PageHeader } from "@/components/ui";

type ProfileId = "retail" | "service" | "general";
type Profile = { id: ProfileId; name: string; description: string; steps: string[]; limits: string };
type Readiness = {
  profile: Profile;
  checklist: { id: string; title: string; status: "configured" | "action_needed" | "review_required"; responsibility: string; detail: string; href: string }[];
  configurationComplete: boolean;
  activation: { sendMode: string; receiveEnabled: boolean; autoReply: boolean; detail: string };
};
type Simulation = { mode: "static_sample"; disclaimer: string; steps: string[] };

const LOAD_TIMEOUT_MS = 15000;
const SIMULATE_TIMEOUT_MS = 15000;

function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === "AbortError";
}

function asProfiles(value: unknown): Profile[] | null {
  if (!value || typeof value !== "object") return null;
  const profiles = (value as { profiles?: unknown }).profiles;
  return Array.isArray(profiles) ? (profiles as Profile[]) : null;
}

function asReadiness(value: unknown): Readiness | null {
  if (!value || typeof value !== "object") return null;
  const readiness = (value as { readiness?: unknown }).readiness;
  if (!readiness || typeof readiness !== "object") return null;
  const record = readiness as { checklist?: unknown; activation?: unknown; profile?: unknown };
  if (!Array.isArray(record.checklist) || !record.activation || !record.profile) return null;
  return readiness as Readiness;
}

function asSimulation(value: unknown): Simulation | null {
  if (!value || typeof value !== "object") return null;
  const simulation = (value as { simulation?: unknown }).simulation;
  if (!simulation || typeof simulation !== "object") return null;
  const record = simulation as { steps?: unknown; mode?: unknown };
  if (record.mode !== "static_sample" || !Array.isArray(record.steps)) return null;
  return simulation as Simulation;
}

function OnboardingWorkspace() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<ProfileId | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [simulation, setSimulation] = useState<Simulation | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [simulating, setSimulating] = useState(false);
  const [revision, setRevision] = useState(0);
  const simulationRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timedOut = false;
    setLoading(true);
    setError("");

    const safety = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
      setLoading(false);
      setError("Loading workflows is taking too long. Check your connection and retry.");
    }, LOAD_TIMEOUT_MS);

    api<unknown>("/onboarding/profiles", { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        const nextProfiles = asProfiles(data);
        if (!nextProfiles) throw new Error("Invalid profiles response");
        setProfiles(nextProfiles);
        setError("");
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (isAbortError(e)) return;
        setError("Unable to load the guide. Owners and admins only; check your connection and retry.");
      })
      .finally(() => {
        clearTimeout(safety);
        if (!controller.signal.aborted || timedOut) setLoading(false);
      });

    return () => {
      clearTimeout(safety);
      controller.abort();
      simulationRequest.current?.abort();
      simulationRequest.current = null;
    };
  }, [revision]);

  useEffect(() => {
    if (!profile) return;
    const controller = new AbortController();
    simulationRequest.current?.abort();
    simulationRequest.current = null;
    setSimulating(false);
    setReadiness(null);
    setSimulation(null);
    setError("");

    let timedOut = false;
    const safety = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
      setError("Reading workspace readiness is taking too long. Nothing was changed. Try refreshing the checks.");
    }, LOAD_TIMEOUT_MS);

    api<unknown>(`/onboarding/readiness?profile=${profile}`, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        const nextReadiness = asReadiness(data);
        if (!nextReadiness) throw new Error("Invalid readiness response");
        setReadiness(nextReadiness);
        setError("");
      })
      .catch((e) => {
        if (controller.signal.aborted) return;
        if (isAbortError(e)) return;
        const status = (e as { status?: unknown } | null)?.status;
        setError(status === 403
          ? "Setup details are for owners and admins only. Nothing was changed."
          : "Could not read workspace readiness. Nothing was changed. Try refreshing the checks.");
      })
      .finally(() => {
        clearTimeout(safety);
        if (timedOut && controller.signal.aborted) return;
      });

    return () => {
      clearTimeout(safety);
      controller.abort();
    };
  }, [profile, revision]);

  async function rehearse() {
    if (!profile) return;
    simulationRequest.current?.abort();
    const controller = new AbortController();
    simulationRequest.current = controller;
    setSimulating(true);
    setError("");

    let timedOut = false;
    const safety = setTimeout(() => {
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort();
      if (simulationRequest.current === controller) {
        simulationRequest.current = null;
        setSimulating(false);
        setError("Loading the sample walkthrough is taking too long. No live action was attempted.");
      }
    }, SIMULATE_TIMEOUT_MS);

    try {
      const data = await api<unknown>("/onboarding/simulate", {
        method: "POST",
        body: JSON.stringify({ profile }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const nextSimulation = asSimulation(data);
      if (!nextSimulation) throw new Error("Invalid simulation response");
      setSimulation(nextSimulation);
      setError("");
    } catch (e) {
      if (controller.signal.aborted && !timedOut) return;
      if (isAbortError(e) && !timedOut) return;
      if (simulationRequest.current === controller) {
        setError("Could not load the sample walkthrough. No live action was attempted.");
      }
    } finally {
      clearTimeout(safety);
      if (simulationRequest.current === controller) {
        simulationRequest.current = null;
        setSimulating(false);
      }
    }
  }

  const selected = profiles.find(p => p.id === profile);
  const configured = readiness?.checklist.filter(c => c.status === "configured").length ?? 0;
  const showProfileLoadState = loading;
  const showProfileEmptyState = !loading && profiles.length === 0;

  return <div className="mx-auto max-w-5xl space-y-6">
    <PageHeader
      title="Start with the way you work"
      description="Choose a workflow, review your workspace checks, then rehearse safely. Choosing a profile does not apply settings or activate anything."
    />
    <p className="text-sm font-medium text-emerald-700 -mt-2">Guided setup · read-only</p>
    {error ? <Alert variant="error" title="Setup check issue" action={<button type="button" className="btn-secondary text-xs" onClick={() => setRevision(r => r + 1)}>Retry checks</button>}>{error}</Alert> : null}
    <section aria-labelledby="profile-heading" className="space-y-3">
      <h2 id="profile-heading" className="text-lg font-semibold">1. Choose a workflow</h2>
      {showProfileLoadState ? <LoadingState label="Loading workflows..." /> : showProfileEmptyState ? <EmptyState title="No workflows available" description="No workflows are available right now. Retry checks to try again." action={<button type="button" className="btn-secondary" onClick={() => setRevision(r => r + 1)}>Retry checks</button>} /> : <div className="grid gap-3 md:grid-cols-3">
        {profiles.map(p => <button type="button" key={p.id} aria-pressed={profile === p.id} onClick={() => {
          if (profile === p.id) return;
          simulationRequest.current?.abort();
          simulationRequest.current = null;
          setSimulating(false);
          setReadiness(null);
          setProfile(p.id);
          setSimulation(null);
          setError("");
        }} className={`cursor-pointer rounded-xl border p-5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700 ${profile === p.id ? "border-emerald-700 bg-emerald-50" : "border-slate-200 bg-white hover:border-emerald-500"}`}>
          <span className="block font-semibold text-slate-950">{p.name}</span><span className="mt-2 block text-sm text-slate-600">{p.description}</span>
        </button>)}
      </div>}
      <p className="text-xs text-slate-600">Selection is for this visit only. Checklist progress is derived from saved workspace settings, not a completion toggle.</p>
    </section>
    {selected && <>
      <section className="rounded-xl border bg-white p-5 space-y-3" aria-labelledby="workflow-heading">
        <h2 id="workflow-heading" className="text-lg font-semibold">Supported workflow</h2>
        <ol className="list-decimal pl-5 space-y-2 text-sm text-slate-700">{selected.steps.map(step => <li key={step}>{step}</li>)}</ol>
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900"><strong>Boundaries:</strong> {selected.limits}</p>
      </section>
      <section aria-labelledby="check-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 id="check-heading" className="text-lg font-semibold">2. Review workspace readiness</h2><button type="button" className="btn-secondary min-h-11" onClick={() => setRevision(r => r + 1)}>Refresh checks</button></div>
        {!readiness ? (error ? <Alert variant="warning" title="Readiness unavailable">Readiness unavailable. Use Retry checks to try again.</Alert> : <LoadingState label="Reading current workspace configuration..." />) : <>
          <p className="text-sm text-slate-600">{configured} of {readiness.checklist.length} checks configured. Live readiness is not verified; provider and human reviews remain separate.</p>
          <ul className="space-y-3">{readiness.checklist.map(check => <li key={check.id} className="rounded-xl border bg-white p-4">
            <div className="flex flex-wrap justify-between gap-2"><h3 className="font-medium">{check.title}</h3><span className={`rounded-full px-3 py-1 text-xs font-medium ${check.status === "configured" ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-900"}`}>{check.status === "configured" ? "Configured · not verified live" : check.status === "action_needed" ? "Setup needed" : "Review required"}</span></div>
            <p className="mt-1 text-xs font-medium uppercase tracking-wide text-slate-600">Responsibility: {check.responsibility}</p>
            <details className="mt-3 text-sm text-slate-700"><summary className="cursor-pointer min-h-8">What to do</summary><p className="mt-2">{check.detail}</p><Link className="inline-flex min-h-11 items-center font-medium text-emerald-800 underline" href={check.href}>Open {check.href.slice(1)}</Link></details>
          </li>)}</ul>
        </>}
      </section>
      <section aria-labelledby="sample-heading" className="rounded-xl border bg-slate-50 p-5 space-y-3">
        <h2 id="sample-heading" className="text-lg font-semibold">3. Rehearse a sample flow</h2>
        <p className="text-sm text-slate-600">Static illustration only—not an AI response or integration test. No provider calls, sends, customer changes, orders or bookings.</p>
        <button type="button" className="btn-primary min-h-11 disabled:opacity-50" disabled={simulating} onClick={() => { void rehearse(); }}>{simulating ? "Loading sample…" : "Show safe sample walkthrough"}</button>
        {simulation && <div role="status" className="rounded-lg border bg-white p-4"><p className="text-sm font-medium">Sample only</p><ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">{simulation.steps.map(step => <li key={step}>{step}</li>)}</ol><p className="mt-3 text-xs text-slate-600">{simulation.disclaimer}</p></div>}
      </section>
      <section aria-labelledby="activation-heading" className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-3">
        <h2 id="activation-heading" className="text-lg font-semibold">4. Activation is a separate decision</h2>
        <p className="text-sm text-amber-950">{readiness?.activation.detail ?? "This guide does not enable or disable existing live controls. Review current settings before connecting real customers."}</p>
        {readiness && <p className="text-sm font-medium text-amber-950">Current controls: sending {readiness.activation.sendMode} · receiving {readiness.activation.receiveEnabled ? "enabled" : "disabled"} · auto-reply {readiness.activation.autoReply ? "enabled" : "disabled"}</p>}
        <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-amber-950 underline" href="/settings">Review controls in Settings (owner/admin)</Link>
      </section>
    </>}
  </div>;
}

export default function OnboardingPage() {
  const { auth } = useAuth();
  const org = auth ? currentOrg(auth) : null;
  if (!org) return null;
  if (!["owner", "admin"].includes(org.role)) return <div className="rounded-xl border bg-white p-6"><h1 className="text-xl font-semibold">Guided setup is for owners and admins</h1><p className="mt-2 text-slate-600">Ask your workspace administrator to review setup. Your existing workspace access is unchanged.</p><Link className="inline-flex min-h-11 items-center text-emerald-800 underline" href="/inbox">Go to Inbox</Link></div>;
  return <OnboardingWorkspace key={org.organizationId} />;
}
