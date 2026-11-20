"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { api, API_BASE, formatDate } from "@/lib/api";

type Provider = "ga4" | "google_ads" | "meta_ads";

type Integration = {
  provider: Provider;
  config: Record<string, any>;
  hasSecrets: Record<string, boolean>;
  status: "not_configured" | "saved_unverified" | "read_access_verified" | "check_failed";
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  verification: { ok: boolean; checkedAt: string; message: string; checks: Array<{ name: string; ok: boolean; detail: string }> } | null;
  revision: number;
};

const providerMeta: Record<Provider, { title: string; short: string; outcome: string; icon: string }> = {
  ga4: { title: "Website analytics (Google Analytics)", short: "Google Analytics", outcome: "See website visits and which pages or campaigns bring leads.", icon: "GA" },
  google_ads: { title: "Google Ads", short: "Google Ads", outcome: "Connect your Google ad account so results and conversions can be tracked.", icon: "G" },
  meta_ads: { title: "Meta (Facebook & Instagram) Ads", short: "Meta Ads", outcome: "Connect your Meta ad account so ad results and conversions can be tracked.", icon: "M" },
};

const statusMeta: Record<string, { label: string; tone: string }> = {
  not_configured: { label: "Not connected", tone: "bg-slate-100 text-slate-700 border-slate-200" },
  saved_unverified: { label: "Saved", tone: "bg-amber-50 text-amber-800 border-amber-200" },
  read_access_verified: { label: "Connected & checked", tone: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  check_failed: { label: "Needs attention", tone: "bg-rose-50 text-rose-800 border-rose-200" },
};

function errorMessage(e: any) {
  const details = e?.data?.details?.map((d: any) => `${d.field}: ${d.message}`).join("; ");
  if (details) return details;
  if (e?.name === "TimeoutError" || e?.name === "AbortError") return "This is taking too long. Check your internet connection and try again.";
  if (e?.message === "Failed to fetch") return "Can't reach the server right now. Make sure NEXUS is running and try again.";
  return e?.message || "Something went wrong. Please try again.";
}

function cleanText(v: unknown) { return typeof v === "string" ? v.trim() : ""; }

export default function MarketingConfigurationPage() {
  const [records, setRecords] = useState<Integration[]>([]);
  const [selected, setSelected] = useState<Provider | null>(null);
  const [googleConnectAvailable, setGoogleConnectAvailable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const searchParams = useSearchParams();
  const router = useRouter();

  const load = async () => {
    setLoading(true); setError("");
    try {
      const r = await api("/ads/configuration");
      setRecords((r.integrations ?? []) as Integration[]);
      setGoogleConnectAvailable(!!r.googleConnectAvailable);
    } catch (e) { setError(errorMessage(e)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  useEffect(() => {
    const provider = searchParams.get("provider");
    const google = searchParams.get("google");
    const reason = searchParams.get("reason");
    if (provider === "ga4") setSelected("ga4");
    if (google === "connected") { setNotice("Google account connected. Read access for Google Analytics was saved. Save your property details if needed, then run \"Check read access\"."); setError(""); }
    if (google === "error") { setError(reason || "Google sign-in could not be completed. Please try again."); setNotice(""); }
    if (provider || google) router.replace("/ads/configuration", { scroll: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byProvider = useMemo(() => {
    const map = {} as Record<Provider, Integration | undefined>;
    for (const r of records) map[r.provider] = r;
    return map;
  }, [records]);

  const current = selected ? byProvider[selected] : undefined;

  return (
    <div className="space-y-6 max-w-5xl">
      <header className="space-y-2">
        <Link href="/ads" className="text-sm text-teal-700 hover:underline">← Back to Ads</Link>
        <h1 className="text-2xl font-semibold">Connect analytics & ad accounts</h1>
        <p className="text-slate-600 max-w-3xl">Connect your accounts in a few simple steps. NEXUS saves your details securely and can help you track results. <b>Nothing here spends money, changes your ads, or sends customer data automatically.</b></p>
      </header>

      {error && <div role="alert" className="card p-4 border-rose-200 bg-rose-50 text-rose-800"><p>{error}</p><button className="btn-secondary mt-3" onClick={load}>Try again</button></div>}
      {notice && <div role="status" className="card p-4 border-emerald-200 bg-emerald-50 text-emerald-900"><p>{notice}</p></div>}
      {loading && <p role="status" className="text-slate-600">Loading connections…</p>}

      {!loading && !error && !selected && (
        <div className="grid gap-4 md:grid-cols-3">
          {(Object.keys(providerMeta) as Provider[]).map((p) => {
            const rec = byProvider[p];
            const status = rec?.status ?? "not_configured";
            const sm = statusMeta[status];
            return (
              <section key={p} className="card p-5 space-y-4 flex flex-col">
                <div className="flex items-start justify-between gap-3">
                  <div className="h-10 w-10 rounded-xl bg-teal-50 text-teal-800 border border-teal-100 flex items-center justify-center font-semibold" aria-hidden>{providerMeta[p].icon}</div>
                  <span className={`badge border ${sm.tone}`}>{sm.label}</span>
                </div>
                <div className="space-y-1">
                  <h2 className="font-semibold text-lg leading-snug">{providerMeta[p].title}</h2>
                  <p className="text-sm text-slate-600">{providerMeta[p].outcome}</p>
                </div>
                <div className="text-xs text-slate-500 min-h-[1.25rem]">
                  {rec?.lastCheckedAt ? `Last checked ${formatDate(rec.lastCheckedAt)}` : rec?.revision ? "Details saved" : "Takes a few minutes"}
                </div>
                <div className="mt-auto pt-2">
                  <button className="btn-primary w-full" onClick={() => setSelected(p)}>
                    {status === "not_configured" ? "Set up" : status === "read_access_verified" ? "Manage connection" : "Continue setup"}
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {!loading && selected && (
        <ProviderWizard
          provider={selected}
          record={current}
          googleConnectAvailable={googleConnectAvailable}
          onBack={() => { setSelected(null); void load(); }}
          onSaved={(r) => setRecords((old) => {
            const found = old.some((row) => row.provider === r.provider);
            return found ? old.map((row) => (row.provider === r.provider ? r : row)) : [...old, r];
          })}
        />
      )}

      <section className="card p-5 space-y-2 bg-slate-50">
        <h2 className="font-semibold">Good to know</h2>
        <ul className="text-sm text-slate-700 space-y-1 list-disc pl-5">
          <li>Saving details does <b>not</b> install tracking on your website and does <b>not</b> start sending data.</li>
          <li>Connection checks are read-only. They do not create ads, change budgets, or upload conversions.</li>
          <li>If you’re not sure about a step, you can save what you have and ask a marketing or website helper to finish the rest.</li>
        </ul>
      </section>
    </div>
  );
}

function ProviderWizard({ provider, record, googleConnectAvailable, onBack, onSaved }: { provider: Provider; record?: Integration; googleConnectAvailable: boolean | null; onBack: () => void; onSaved: (r: Integration) => void }) {
  const meta = providerMeta[provider];
  const status = record?.status ?? "not_configured";
  const sm = statusMeta[status];
  const [config, setConfig] = useState<Record<string, string>>(() => {
    const { mappings, ...rest } = (record?.config ?? {}) as any;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rest)) if (typeof v === "string") out[k] = v;
    return out;
  });
  const [mapping, setMapping] = useState<Record<string, string>>(() => {
    const defaults: Record<Provider, Record<string, string>> = {
      ga4: { lead_created: "generate_lead", qualified: "qualify_lead", purchase: "purchase" },
      google_ads: { lead_created: "", qualified: "", purchase: "" },
      meta_ads: { lead_created: "Lead", qualified: "", purchase: "Purchase" },
    };
    if (record?.revision) return Object.fromEntries(((record.config?.mappings ?? []) as any[]).map((m) => [m.sourceEvent, m.destination]));
    return defaults[provider];
  });
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [clearSecrets, setClearSecrets] = useState<string[]>([]);
  const [showHelper, setShowHelper] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<any>(null);
  const [event, setEvent] = useState({ sourceEvent: "lead_created", eventId: "test_event_001", value: "", currency: "", consentGranted: false });

  const markDirty = () => { setDirty(true); setPreview(null); setMsg(""); };
  const setCfg = (k: string, v: string) => { setConfig((c) => ({ ...c, [k]: v })); markDirty(); };
  const setSec = (k: string, v: string) => { setSecrets((s) => ({ ...s, [k]: v })); setClearSecrets((c) => c.filter((x) => x !== k)); markDirty(); };
  const toggleClear = (k: string, on: boolean) => { setClearSecrets((c) => on ? [...c.filter((x) => x !== k), k] : c.filter((x) => x !== k)); if (on) setSecrets((s) => ({ ...s, [k]: "" })); markDirty(); };

  const save = async () => {
    setBusy("save"); setError(""); setMsg("");
    try {
      const cleaned = Object.fromEntries(Object.entries(config).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ""));
      const payload = {
        config: { ...cleaned, mappings: Object.entries(mapping).filter(([, v]) => cleanText(v)).map(([sourceEvent, destination]) => ({ sourceEvent, destination: cleanText(destination) })) },
        secrets: Object.fromEntries(Object.entries(secrets).filter(([, v]) => cleanText(v))),
        clearSecrets,
      };
      const r = await api(`/ads/configuration/${provider}`, { method: "PUT", signal: AbortSignal.timeout(20000), body: JSON.stringify(payload) });
      onSaved(r.integration as Integration);
      setSecrets({}); setClearSecrets([]); setDirty(false); setPreview(null);
      setMsg("Saved securely. You can run a connection check now, or come back later.");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const verify = async () => {
    setBusy("verify"); setError(""); setMsg("");
    try {
      const r = await api(`/ads/configuration/${provider}/verify`, { method: "POST", body: "{}", signal: AbortSignal.timeout(90000) });
      onSaved(r.integration as Integration);
      const v = r.integration?.verification;
      setMsg(v?.ok ? "Connection checked successfully." : friendlyVerifyMessage(provider, v?.message || "Connection check could not be completed.", r.integration));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const connectGoogle = async () => {
    setBusy("connect"); setError(""); setMsg("");
    try {
      const r = await api(`/ads/oauth/google/start?provider=ga4&returnTo=${encodeURIComponent("/ads/configuration")}`);
      if (r?.url) { window.location.href = r.url as string; return; }
      setError("Could not start Google sign-in. Please try again.");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const test = async () => {
    setBusy("preview"); setError(""); setPreview(null);
    try {
      const body: any = { sourceEvent: event.sourceEvent, eventId: event.eventId, occurredAt: new Date().toISOString(), consentGranted: event.consentGranted };
      if (event.value !== "") body.value = Number(event.value);
      if (cleanText(event.currency)) body.currency = cleanText(event.currency).toUpperCase();
      const r = await api(`/ads/configuration/${provider}/conversions/preview`, { method: "POST", body: JSON.stringify(body) });
      setPreview(r);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const hasReadAccess = provider === "ga4" && (record?.hasSecrets?.refreshToken || record?.hasSecrets?.accessToken);
  const helperNeededHint = provider === "ga4"
    ? (googleConnectAvailable
      ? "To show Google Analytics data in the NEXUS dashboard, read access is required. Connect with Google once (recommended) or add read access details with a technical helper."
      : "To show Google Analytics data in the NEXUS dashboard, read access is required. One-click Google Connect is not set up on this server yet, so a technical helper needs to add read access details below.")
    : provider === "google_ads"
    ? "Automatic checking needs one-time technical setup (connection details from your Google Ads/MCC admin). You can still save your account details now."
    : "Automatic checking needs one-time access setup from a technical helper. You can still save your account details now.";

  return (
    <div className="space-y-5">
      <button className="text-sm text-teal-700 hover:underline" onClick={onBack}>← All connections</button>
      <section className="card p-5 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">{meta.title}</h2>
            <p className="text-slate-600 mt-1">{meta.outcome}</p>
          </div>
          <span className={`badge border ${statusMeta[dirty ? "saved_unverified" : status]?.tone || statusMeta.not_configured.tone}`}>
            {dirty ? "Unsaved changes" : sm.label}
          </span>
        </div>
        <p className="text-sm text-slate-500">Last checked: {record?.lastCheckedAt ? formatDate(record.lastCheckedAt) : "Not yet"}. Checking a connection is read-only and safe.</p>
      </section>

      {error && <div role="alert" className="rounded-xl p-4 border border-rose-200 bg-rose-50 text-rose-900 text-sm">{error}</div>}
      {msg && <div role="status" className="rounded-xl p-4 border border-emerald-200 bg-emerald-50 text-emerald-900 text-sm">{msg}</div>}

      <section className="card p-5 space-y-4">
        <StepHeader n={1} title="Add your account details" subtitle="Just the basics — you can find these in your Google or Meta account." />
        {provider === "ga4" && <Ga4Fields config={config} setCfg={setCfg} busy={!!busy} />}
        {provider === "google_ads" && <GoogleAdsFields config={config} setCfg={setCfg} busy={!!busy} />}
        {provider === "meta_ads" && <MetaAdsFields config={config} setCfg={setCfg} busy={!!busy} />}
      </section>

      <section className="card p-5 space-y-4">
        <StepHeader n={2} title={provider === "ga4" ? "Connect read access (required for dashboard data)" : "Check the connection (optional)"} subtitle={provider === "ga4" ? "To display Google Analytics metrics in the NEXUS dashboard, NEXUS must have read access to your GA4 reports. Save your property details, then connect read access." : "Save your details first. An automatic check confirms NEXUS can read the right account — it won’t change anything."} />
        {provider === "ga4" && (
          <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-4 space-y-3">
            {hasReadAccess ? (
              <div className="space-y-1">
                <p className="font-medium text-teal-900">Google read access connected</p>
                <p className="text-sm text-teal-900/90">NEXUS has read access saved for this workspace{record?.hasSecrets?.refreshToken ? " (ongoing access)" : " (temporary access)"}. Save your property details and run “Check read access” to confirm, then GA4 metrics can appear in Dashboard and Analysis.</p>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="font-medium text-slate-900">Read access is required</p>
                <p className="text-sm text-slate-700">{helperNeededHint}</p>
              </div>
            )}
            <div className="flex flex-wrap gap-3 items-center">
              {googleConnectAvailable ? (
                <button type="button" className="btn-primary" onClick={connectGoogle} disabled={!!busy || dirty}>
                  {busy === "connect" ? "Opening Google…" : hasReadAccess ? "Reconnect with Google" : "Connect with Google"}
                </button>
              ) : (
                <div className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  One-click Google Connect is not set up on this server yet. A one-time platform setup is needed to enable it. A technical helper can add read access details below in the meantime.
                </div>
              )}
              {dirty && <span className="text-sm text-amber-800">Save your changes before connecting.</span>}
            </div>
            <p className="text-xs text-slate-600">Google sign-in gives NEXUS read-only access to your Google Analytics reports. NEXUS does not change your Google account, ads, or website.</p>
          </div>
        )}
        {provider !== "ga4" && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 space-y-2">
            <p>{helperNeededHint}</p>
          </div>
        )}
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 space-y-2">
          <button type="button" className="text-teal-700 underline font-medium" onClick={() => setShowHelper((v) => !v)}>
            {showHelper ? "Hide technical helper setup" : provider === "ga4" ? "Advanced: manual read access details (technical helper)" : "I have a technical helper / connection details"}
          </button>
        </div>
        {showHelper && <HelperSection provider={provider} config={config} setCfg={setCfg} secrets={secrets} setSec={setSec} clearSecrets={clearSecrets} toggleClear={toggleClear} hasSecrets={record?.hasSecrets || {}} busy={!!busy} googleConnectAvailable={googleConnectAvailable} />}
        {!dirty && record?.verification && <VerificationResult verification={record.verification} friendly={friendlyVerifyMessage(provider, record.verification.message, record)} />}
      </section>

      <section className="card p-5 space-y-4">
        <StepHeader n={3} title="Choose what to track" subtitle="Tell NEXUS which results matter. We’ve suggested common choices — you can change them anytime." />
        <MappingFields provider={provider} mapping={mapping} setMapping={(next) => { setMapping(next); markDirty(); }} busy={!!busy} />
        <p className="text-xs text-slate-500">This saves your choices only. It does not send events or change your Google/Meta setup.</p>
      </section>

      <div className="flex flex-wrap gap-3 items-center">
        <button className="btn-primary" onClick={save} disabled={!!busy}>{busy === "save" ? "Saving…" : "Save details"}</button>
        <button className="btn-secondary" onClick={verify} disabled={!!busy || dirty || !record?.revision}>{busy === "verify" ? "Checking…" : provider === "ga4" ? "Check read access" : "Check connection"}</button>
        {dirty && <span className="text-sm text-amber-800">Save your changes before checking.</span>}
      </div>

      <section className="card p-5 space-y-4">
        <StepHeader n={4} title="Test a result (safe preview)" subtitle="This is a practice check inside NEXUS only — nothing is sent to Google or Meta." />
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="label" htmlFor="event-source">Result to test</label>
            <select id="event-source" className="input" value={event.sourceEvent} onChange={(e) => setEvent((v) => ({ ...v, sourceEvent: e.target.value }))}>
              <option value="lead_created">New lead/customer</option>
              <option value="qualified">Qualified lead</option>
              <option value="purchase">Purchase</option>
            </select>
          </div>
          <div>
            <label className="label" htmlFor="event-id">Test reference (no personal data)</label>
            <input id="event-id" className="input" value={event.eventId} onChange={(e) => setEvent((v) => ({ ...v, eventId: e.target.value }))} />
          </div>
          <div>
            <label className="label" htmlFor="event-value">Value (for purchases)</label>
            <input id="event-value" type="number" min="0" step="any" className="input" value={event.value} onChange={(e) => setEvent((v) => ({ ...v, value: e.target.value }))} placeholder="e.g. 49.99" />
          </div>
          <div>
            <label className="label" htmlFor="event-currency">Currency</label>
            <input id="event-currency" maxLength={3} className="input" placeholder="e.g. USD, EUR" value={event.currency} onChange={(e) => setEvent((v) => ({ ...v, currency: e.target.value.toUpperCase() }))} />
          </div>
        </div>
        <label className="flex gap-2 text-sm items-start"><input type="checkbox" className="mt-0.5" checked={event.consentGranted} onChange={(e) => setEvent((v) => ({ ...v, consentGranted: e.target.checked }))} /><span>Customer gave permission for this kind of tracking (required before sending real events)</span></label>
        <button className="btn-secondary" disabled={!!busy || dirty || !record?.revision} onClick={test}>{busy === "preview" ? "Checking…" : "Run safe preview"}</button>
        {preview && (
          <div role="status" className="rounded-xl border p-4 bg-slate-50 space-y-3 text-sm">
            <p className="font-medium">{preview.valid ? "Preview looks good" : "A few things need attention"} <span className="font-normal text-slate-600">— nothing was sent.</span></p>
            <p>{preview.message}</p>
            {Array.isArray(preview.issues) && preview.issues.length > 0 && <ul className="list-disc pl-5 text-rose-800 space-y-1">{preview.issues.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>}
            {Array.isArray(preview.remainingRequirements) && preview.remainingRequirements.length > 0 && (
              <details><summary className="cursor-pointer font-medium text-slate-800">What’s still needed for real tracking</summary>
                <ul className="list-disc pl-5 mt-2 space-y-1 text-slate-700">{preview.remainingRequirements.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
              </details>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function StepHeader({ n, title, subtitle }: { n: number; title: string; subtitle: string }) {
  return (
    <div className="flex gap-3 items-start">
      <div className="h-7 w-7 rounded-full bg-teal-700 text-white text-sm font-semibold flex items-center justify-center shrink-0" aria-hidden>{n}</div>
      <div>
        <h3 className="font-semibold">{title}</h3>
        <p className="text-sm text-slate-600 mt-0.5">{subtitle}</p>
      </div>
    </div>
  );
}

function Field({ id, label, hint, value, onChange, placeholder, busy, type = "text" }: { id: string; label: string; hint?: string; value: string; onChange: (v: string) => void; placeholder?: string; busy?: boolean; type?: string }) {
  return (
    <div className="min-w-0">
      <label className="label" htmlFor={id}>{label}</label>
      <input id={id} className="input w-full min-w-0 h-11" type={type} autoComplete="off" spellCheck={false} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} disabled={busy} />
      {hint && <p className="text-xs text-slate-600 mt-1">{hint}</p>}
    </div>
  );
}

function Help({ title, children }: { title: string; children: any }) {
  return (
    <details className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
      <summary className="cursor-pointer font-medium text-teal-800">{title}</summary>
      <div className="mt-3 space-y-2 text-slate-700">{children}</div>
    </details>
  );
}

function Ga4Fields({ config, setCfg, busy }: { config: Record<string, string>; setCfg: (k: string, v: string) => void; busy: boolean }) {
  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Field id="ga4-propertyId" label="Property number" hint="A number from Google Analytics (not the one that starts with G-)." value={config.propertyId || ""} onChange={(v) => setCfg("propertyId", v)} placeholder="e.g. 123456789" busy={busy} />
        <Field id="ga4-measurementId" label="Measurement ID" hint="Starts with G- (found with your website data stream)." value={config.measurementId || ""} onChange={(v) => setCfg("measurementId", v.toUpperCase())} placeholder="e.g. G-ABCDE12345" busy={busy} />
      </div>
      <Help title="Where do I find these?">
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open <a className="text-teal-700 underline" href="https://analytics.google.com/" target="_blank" rel="noopener noreferrer">Google Analytics</a> and choose your website property.</li>
          <li>Click <b>Admin</b> (gear icon) → <b>Property details</b> to copy the <b>Property ID</b> (number).</li>
          <li>In Admin → <b>Data streams</b> → your website stream, copy the <b>Measurement ID</b> (starts with G-).</li>
        </ol>
        <p>Make sure tracking is installed on your website (via your website settings or Google Tag Manager) and that you have the right consent in place. NEXUS does not add tracking code to your site.</p>
      </Help>
    </div>
  );
}

function GoogleAdsFields({ config, setCfg, busy }: { config: Record<string, string>; setCfg: (k: string, v: string) => void; busy: boolean }) {
  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Field id="gads-customerId" label="Ads account number" hint="The number shown in Google Ads (usually 10 digits). Use the account that runs ads, not a manager-only account." value={config.customerId || ""} onChange={(v) => setCfg("customerId", v)} placeholder="e.g. 123-456-7890" busy={busy} />
        <Field id="gads-loginCustomerId" label="Manager account number (if you have one)" hint="Optional. If someone manages your ads through a Manager (MCC) account, add its number here." value={config.loginCustomerId || ""} onChange={(v) => setCfg("loginCustomerId", v)} placeholder="e.g. 987-654-3210" busy={busy} />
      </div>
      <Help title="Where do I find these?">
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open <a className="text-teal-700 underline" href="https://ads.google.com/" target="_blank" rel="noopener noreferrer">Google Ads</a>.</li>
          <li>Your account number appears at the top right (you can click it to copy). Use the advertiser account that owns the campaigns.</li>
          <li>If an agency/manager account is used, its Manager (MCC) number can also be found at the top of Google Ads when viewing that manager account.</li>
        </ol>
        <p>You can save these details now. An automatic connection check may require one-time help from the person who manages your Google Ads access.</p>
      </Help>
    </div>
  );
}

function MetaAdsFields({ config, setCfg, busy }: { config: Record<string, string>; setCfg: (k: string, v: string) => void; busy: boolean }) {
  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Field id="meta-adAccountId" label="Ad account number" hint="The number for your Meta ad account (not your WhatsApp number)." value={config.adAccountId || ""} onChange={(v) => setCfg("adAccountId", v)} placeholder="e.g. 123456789" busy={busy} />
        <Field id="meta-datasetId" label="Dataset or Pixel ID (optional)" hint="Helps with conversion/result tracking setup. You can add this later." value={config.datasetId || ""} onChange={(v) => setCfg("datasetId", v)} placeholder="e.g. 123456789012345" busy={busy} />
      </div>
      <Help title="Where do I find these?">
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open <a className="text-teal-700 underline" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener noreferrer">Meta Ads Manager</a> and select the correct ad account. The account ID is shown in the account selector and in the page URL (after <code>act=</code>).</li>
          <li>For a Dataset/Pixel ID, open <a className="text-teal-700 underline" href="https://business.facebook.com/events_manager2/" target="_blank" rel="noopener noreferrer">Events Manager</a> → your data source → Settings.</li>
        </ol>
        <p>Make sure the ad account is active and in good standing in Meta. NEXUS cannot fix account restrictions.</p>
      </Help>
    </div>
  );
}

function HelperSection({ provider, config, setCfg, secrets, setSec, clearSecrets, toggleClear, hasSecrets, busy, googleConnectAvailable }: { provider: Provider; config: Record<string, string>; setCfg: (k: string, v: string) => void; secrets: Record<string, string>; setSec: (k: string, v: string) => void; clearSecrets: string[]; toggleClear: (k: string, on: boolean) => void; hasSecrets: Record<string, boolean>; busy: boolean; googleConnectAvailable?: boolean | null }) {
  const secretFields: Array<{ key: string; label: string; hint: string }> =
    provider === "ga4" ? [
      { key: "accessToken", label: "Google access token (temporary)", hint: "Temporary read-only access to Google Analytics reports. Expires quickly; for ongoing dashboard data a helper should also add sign-in details below." },
      { key: "refreshToken", label: "Google sign-in refresh token (for ongoing access)", hint: "Allows NEXUS to keep read access to GA4 reports so dashboard data stays available. Keep it private." },
      { key: "clientSecret", label: "Google sign-in client secret", hint: "Used with the sign-in setup to maintain read access to GA4 reports." },
      { key: "apiSecret", label: "Measurement secret (optional, for future server events)", hint: "Only needed for advanced server-side tracking later. Not used or checked now." },
    ] : provider === "google_ads" ? [
      { key: "developerToken", label: "Google Ads developer token", hint: "Provided by the Google Ads/MCC admin (API access)." },
      { key: "clientSecret", label: "Google sign-in client secret", hint: "From the Google Cloud sign-in setup used for this account." },
      { key: "refreshToken", label: "Google sign-in refresh token", hint: "Long-lived permission for read-only checks. Keep it private." },
    ] : [
      { key: "accessToken", label: "Meta access token", hint: "Needs permission to read the selected ad account." },
      { key: "conversionsToken", label: "Conversions access token (optional)", hint: "Only needed to check a dataset/pixel for future conversion setup." },
    ];

  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-4">
      <div className="text-sm text-amber-950 space-y-1">
        <p className="font-medium">{provider === "ga4" ? "Advanced read access details (technical helper)" : "For a technical helper (one-time, optional)"}</p>
        <p>{provider === "ga4"
          ? (googleConnectAvailable
            ? "If you can’t use Connect with Google, a technical helper can add read access details here. Read access to GA4 reports is required for dashboard metrics. Details are saved securely and never shown back in full."
            : "Read access to your Google Analytics reports is required for GA4 metrics to appear in the NEXUS dashboard. A technical helper can provide temporary access (token) or ongoing access (sign-in details). These are saved securely and never shown back in full.")
          : "These details enable automatic connection checks. They are saved securely and never shown back in full. Most users don’t need to fill this in — you can skip it and save your account details above."}</p>
      </div>
      {provider === "ga4" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Field id="ga4-clientId" label="Google sign-in client ID (for ongoing access)" hint="From the Google sign-in setup used to grant read access to Analytics reports." value={config.clientId || ""} onChange={(v) => setCfg("clientId", v)} busy={busy} />
        </div>
      )}
      {provider === "google_ads" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Field id="gads-clientId" label="Google sign-in client ID" hint="From the Google Cloud sign-in setup (optional to save, needed for automatic checks)." value={config.clientId || ""} onChange={(v) => setCfg("clientId", v)} busy={busy} />
          <Field id="gads-conversionCustomerId" label="Conversion owner account number (advanced)" hint="Only if conversion actions live in a different Google Ads account." value={config.conversionCustomerId || ""} onChange={(v) => setCfg("conversionCustomerId", v)} busy={busy} />
        </div>
      )}
      {provider === "meta_ads" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Field id="meta-businessId" label="Business portfolio ID (optional)" hint="Saved for reference only." value={config.businessId || ""} onChange={(v) => setCfg("businessId", v)} busy={busy} />
        </div>
      )}
      <div className="grid md:grid-cols-2 gap-4">
        {secretFields.map((f) => (
          <div key={f.key} className="min-w-0">
            <label className="label" htmlFor={`${provider}-${f.key}`}>{f.label}</label>
            <input id={`${provider}-${f.key}`} className="input w-full min-w-0 h-11" type="password" autoComplete="new-password" spellCheck={false}
              value={secrets[f.key] ?? ""} placeholder={hasSecrets[f.key] ? "Saved securely — leave blank to keep" : ""}
              onChange={(e) => setSec(f.key, e.target.value)} disabled={busy} />
            <p className="text-xs text-slate-600 mt-1">{f.hint}</p>
            {hasSecrets[f.key] && (
              <label className="mt-2 flex gap-2 items-center text-xs text-slate-700">
                <input type="checkbox" checked={clearSecrets.includes(f.key)} disabled={busy} onChange={(e) => toggleClear(f.key, e.target.checked)} />
                Remove saved value on Save
              </label>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function MappingFields({ provider, mapping, setMapping, busy }: { provider: Provider; mapping: Record<string, string>; setMapping: (m: Record<string, string>) => void; busy: boolean }) {
  const rows = [
    { key: "lead_created", label: "When someone becomes a new lead/customer", help: provider === "google_ads" ? "Enter the conversion action number from Google Ads (not AW-...)." : provider === "ga4" ? "Suggested: generate_lead" : "Choose the closest Meta result" },
    { key: "qualified", label: "When a lead becomes qualified", help: provider === "google_ads" ? "Conversion action number (optional)" : provider === "ga4" ? "Suggested: qualify_lead (optional)" : "Optional" },
    { key: "purchase", label: "When a purchase is completed", help: provider === "google_ads" ? "Conversion action number (optional)" : provider === "ga4" ? "Suggested: purchase (optional)" : "Choose Purchase if you track sales" },
  ];
  const metaOptions = ["", "Lead", "Purchase", "Contact", "CompleteRegistration", "SubmitApplication"];
  return (
    <div className="grid md:grid-cols-3 gap-4">
      {rows.map((r) => (
        <div key={r.key}>
          <label className="label" htmlFor={`map-${r.key}`}>{r.label}</label>
          {provider === "meta_ads" ? (
            <select id={`map-${r.key}`} className="input" value={mapping[r.key] ?? ""} disabled={busy} onChange={(e) => setMapping({ ...mapping, [r.key]: e.target.value })}>
              {metaOptions.map((v) => <option key={v} value={v}>{v || "Not tracked yet"}</option>)}
            </select>
          ) : (
            <input id={`map-${r.key}`} className="input" value={mapping[r.key] ?? ""} disabled={busy}
              placeholder={provider === "google_ads" ? "Action number" : "Event name"}
              onChange={(e) => setMapping({ ...mapping, [r.key]: e.target.value })} />
          )}
          <p className="text-xs text-slate-600 mt-1">{r.help}</p>
        </div>
      ))}
    </div>
  );
}

function friendlyVerifyMessage(provider: Provider, message: string, record?: { hasSecrets?: Record<string, boolean> }) {
  const hasAnySecret = record?.hasSecrets && Object.values(record.hasSecrets).some(Boolean);
  if (!hasAnySecret) {
    if (provider === "ga4") return "Your details are saved, but read access is required to show Google Analytics data in the NEXUS dashboard. A technical helper needs to add read access details below.";
    return "Your details are saved. To run an automatic connection check, a technical helper can add connection details in the optional helper section above. This doesn’t stop you from using the saved details.";
  }
  return message;
}

function VerificationResult({ verification, friendly }: { verification: { ok: boolean; checkedAt: string; message: string; checks: Array<{ name: string; ok: boolean; detail: string }> }; friendly?: string }) {
  return (
    <section className={`rounded-xl border p-4 space-y-3 ${verification.ok ? "border-emerald-200 bg-emerald-50/60" : "border-rose-200 bg-rose-50/60"}`}>
      <h4 className="font-semibold">Connection check result</h4>
      <p role="status" className="text-sm">{friendly || verification.message}</p>
      {verification.checks?.length > 0 && (
        <ul className="space-y-2 text-sm">
          {verification.checks.map((c, i) => (
            <li key={i} className="rounded-lg bg-white/70 border border-slate-200 p-3">
              <p className="font-medium">{c.ok ? "✓" : "•"} {c.name}</p>
              <p className="text-slate-600 mt-1">{c.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
