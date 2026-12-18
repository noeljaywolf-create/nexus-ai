"use client";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams, useRouter } from "next/navigation";
import { api, formatDate } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { Alert, LoadingState } from "@/components/ui";

type Provider = "ga4" | "google_ads" | "meta_ads" | "search_console" | "bigquery";

type VerificationCheck = { name: string; ok: boolean; detail: string };
type Verification = { ok: boolean; checkedAt: string; message: string; checks: VerificationCheck[] };
type MappingEntry = { sourceEvent: string; destination: string };
type IntegrationConfig = Record<string, unknown> & { mappings?: MappingEntry[] };
type Integration = {
  provider: Provider;
  config: IntegrationConfig;
  hasSecrets: Record<string, boolean>;
  status: "not_configured" | "saved_unverified" | "read_access_verified" | "check_failed" | "configured_scaffold";
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  verification: Verification | null;
  revision: number;
  capabilities?: Record<string, unknown>;
};

type AdsConfigResponse = { integrations?: Integration[]; googleConnectAvailable?: boolean; googleAdsPlatformReady?: boolean; metaConnectAvailable?: boolean };
type GoogleAdAccount = {customerId:string;name:string;currency:string|null;loginCustomerId:string|null};
type GoogleAdAccountsResponse = {accounts:GoogleAdAccount[];truncated:boolean;note:string};
type WaHealthResponse = { accounts?: { verified?: number; active?: number }; notes?: string[] };
type ChannelAccount = { channel?: string };
type ChannelAccountsResponse = { accounts?: ChannelAccount[]; items?: ChannelAccount[] };
type OAuthStartResponse = { url?: string };
type VerifyResponse = { integration: Integration };
type Ga4Property = { propertyId: string; measurementId?: string; displayName?: string; propertyType?: string };
type Ga4Account = { accountId?: string; displayName?: string; properties?: Ga4Property[] };
type Ga4PropertiesResponse = { accounts?: Ga4Account[] };
type ScSite = { siteUrl: string; permissionLevel?: string };
type ScSitesResponse = { sites?: ScSite[] };
type MetaAccount = { adAccountId: string; name: string; currency: string | null };
type MetaAccountsResponse = { accounts: MetaAccount[]; nextCursor: string | null };
type PreviewIssue = string;
type PreviewResponse = { valid: boolean; message: string; issues?: PreviewIssue[]; remainingRequirements?: string[] };

const providerMeta: Record<Provider, { title: string; short: string; outcome: string; icon: string; optional?: boolean; advanced?: boolean }> = {
  ga4: { title: "Website analytics (Google Analytics)", short: "Google Analytics", outcome: "See website visits, traffic sources, and which pages or campaigns bring results. Read access is required for GA4 dashboard metrics.", icon: "GA" },
  google_ads: { title: "Google Ads", short: "Google Ads", outcome: "Sign in with Google, then choose your advertiser account. NEXUS handles the developer setup; connecting never creates an ad or authorizes spend.", icon: "G" },
  meta_ads: { title: "Meta (Facebook & Instagram) Ads", short: "Meta Ads", outcome: "Connect your Meta ad account to see read-only performance reporting in NEXUS. Ad publishing, budget changes, and conversion uploads are not enabled.", icon: "M" },
  search_console: { title: "Google Search (Search Console)", short: "Search Console", outcome: "Optional: see search queries, clicks, impressions, CTR, and position for your site.", icon: "SC", optional: true },
  bigquery: { title: "BigQuery (Advanced / enterprise)", short: "BigQuery", outcome: "Advanced scaffold for raw warehouse analysis. Not enabled for normal users and no live querying in this build.", icon: "BQ", advanced: true },
};

const statusMeta: Record<string, { label: string; tone: string }> = {
  not_configured: { label: "Not connected", tone: "bg-slate-100 text-slate-700 border-slate-200" },
  saved_unverified: { label: "Saved", tone: "bg-amber-50 text-amber-800 border-amber-200" },
  read_access_verified: { label: "Connected & checked", tone: "bg-emerald-50 text-emerald-800 border-emerald-200" },
  check_failed: { label: "Needs attention", tone: "bg-rose-50 text-rose-800 border-rose-200" },
  configured_scaffold: { label: "Setup only · not live", tone: "bg-amber-50 text-amber-800 border-amber-200" },
};

function errorMessage(e: unknown) {
  const err = e as { data?: { details?: Array<{ field?: string; message?: string }> }; name?: string; message?: string } | null;
  const details = err?.data?.details?.map((d) => `${d.field}: ${d.message}`).join("; ");
  if (details) return details;
  if (err?.name === "TimeoutError" || err?.name === "AbortError") return "This is taking too long. Check your internet connection and try again.";
  if (err?.message === "Failed to fetch") return "Can't reach the server right now. Make sure NEXUS is running and try again.";
  return err?.message || "Something went wrong. Please try again.";
}

function cleanText(v: unknown) { return typeof v === "string" ? v.trim() : ""; }

function MarketingConfigurationContent() {
  const { auth } = useAuth();
  const orgId = auth?.currentOrgId || auth?.memberships?.[0]?.organizationId || "";
  const [records, setRecords] = useState<Integration[]>([]);
  const [selected, setSelected] = useState<Provider | null>(null);
  const [googleConnectAvailable, setGoogleConnectAvailable] = useState<boolean | null>(null);
  const [googleAdsPlatformReady,setGoogleAdsPlatformReady]=useState<boolean|null>(null);
  const [metaConnectAvailable, setMetaConnectAvailable] = useState<boolean | null>(null);
  const [waHealth, setWaHealth] = useState<WaHealthResponse | null>(null);
  const [channelAccounts, setChannelAccounts] = useState<ChannelAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [noticeVariant, setNoticeVariant] = useState<"success" | "warning" | "info">("success");
  const [waLoadFailed, setWaLoadFailed] = useState(false);
  const [channelsLoadFailed, setChannelsLoadFailed] = useState(false);
  const [adsLoadFailed, setAdsLoadFailed] = useState(false);
  const [oauthReturn, setOauthReturn] = useState<{ provider: Provider | null; kind: "google" | "meta" } | null>(null);
  const searchParams = useSearchParams();
  const router = useRouter();
  const loadSeq = useRef(0);
  const loadAbort = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const prevOrgRef = useRef(orgId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadAbort.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    const safety = setTimeout(() => controller.abort("timeout"), 15000);
    if (mountedRef.current) { setLoading(true); setError(""); }
    try {
      const [r, wa, ch] = await Promise.allSettled([
        api<AdsConfigResponse>("/ads/configuration", { signal: controller.signal }),
        api<WaHealthResponse>("/whatsapp/health", { signal: controller.signal }),
        api<ChannelAccountsResponse>("/channels/accounts", { signal: controller.signal }),
      ]);
      if (seq !== loadSeq.current || !mountedRef.current) return;
      if (wa.status === "fulfilled") { setWaHealth(wa.value); setWaLoadFailed(false); } else { setWaHealth(null); setWaLoadFailed(true); }
      if (ch.status === "fulfilled") { setChannelAccounts(ch.value.accounts ?? ch.value.items ?? []); setChannelsLoadFailed(false); } else { setChannelAccounts([]); setChannelsLoadFailed(true); }
      if (r.status === "fulfilled") {
        setAdsLoadFailed(false);
        setRecords(r.value.integrations ?? []);
        setGoogleConnectAvailable(!!r.value.googleConnectAvailable);
        setGoogleAdsPlatformReady(!!r.value.googleAdsPlatformReady);
        setMetaConnectAvailable(!!r.value.metaConnectAvailable);
      } else {
        setAdsLoadFailed(true);
        const reason = r.reason as { name?: string; message?: string } | null;
        const timedOut = controller.signal.aborted || reason?.name === "AbortError" || reason?.name === "TimeoutError";
        setError(timedOut ? "Loading is taking too long. Please check your connection and try again." : errorMessage(r.reason));
      }
    } catch (e) {
      if (seq !== loadSeq.current || !mountedRef.current) return;
      const err = e as { name?: string } | null;
      const timedOut = controller.signal.aborted || err?.name === "AbortError" || err?.name === "TimeoutError";
      setError(timedOut ? "Loading is taking too long. Please check your connection and try again." : errorMessage(e));
    } finally {
      clearTimeout(safety);
      if (seq === loadSeq.current && loadAbort.current === controller) loadAbort.current = null;
      if (seq === loadSeq.current && mountedRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (prevOrgRef.current !== orgId) {
      prevOrgRef.current = orgId;
      setSelected(null);
      setNotice("");
      setError("");
      setLoading(true);
      setRecords([]);
      setWaHealth(null);
      setChannelAccounts([]);
      setGoogleConnectAvailable(null);
      setGoogleAdsPlatformReady(null);
      setMetaConnectAvailable(null);
      setWaLoadFailed(false);
      setChannelsLoadFailed(false);
      setAdsLoadFailed(false);
      setOauthReturn(null);
      setNoticeVariant("success");
    }
  }, [orgId]);

  useEffect(() => { void load(); }, [load, orgId]);

  useEffect(() => {
    const provider = searchParams.get("provider") as Provider | null;
    const google = searchParams.get("google");
    const meta = searchParams.get("meta");
    const reason = searchParams.get("reason");
    if (provider && ["ga4", "google_ads", "meta_ads", "search_console", "bigquery"].includes(provider)) setSelected(provider);
    if (google === "connected") {
      // Do not assert "connected" from the URL param alone — revalidate against loaded records below.
      setOauthReturn({ provider: (provider as Provider | null) ?? null, kind: "google" });
      setNotice(""); setNoticeVariant("success");
    }
    if (google === "error") { setError(reason || "Google sign-in could not be completed. Please try again."); setNotice(""); }
    if (meta === "connected") {
      setOauthReturn({ provider: "meta_ads", kind: "meta" });
      setNotice(""); setNoticeVariant("success");
    }
    if (meta === "publishing") {setNoticeVariant("info"); setNotice("Returned from Meta publishing sign-in. Return to Ads to check workspace readiness and request approval for a PAUSED ad; no ad was created or activated.");setError("");}
    if (meta === "error") { setError(reason || "Meta sign-in could not be completed. Please try again."); setNotice(""); }
    if (provider || google || meta) router.replace("/ads/configuration", { scroll: false });
  }, [router, searchParams]);

  useEffect(() => {
    if (!oauthReturn || loading) return;
    if (adsLoadFailed) { setOauthReturn(null); return; }
    const target: Provider = oauthReturn.kind === "meta" ? "meta_ads" : (oauthReturn.provider && ["ga4", "google_ads", "meta_ads", "search_console", "bigquery"].includes(oauthReturn.provider) ? oauthReturn.provider : "ga4");
    const rec = records.find((r) => r.provider === target);
    const label = providerMeta[target].short;
    const guidance = target === "google_ads" ? "Choose an ad account if needed. No ad was created and no spend was authorized." : target === "search_console" ? "Pick your site if needed, then run \"Check read access\"." : target === "meta_ads" ? "Add/select your ad account if needed, then run \"Check read access\" to confirm reporting." : "Pick/save your property details if needed, then run \"Check read access\".";
    if (rec?.status === "read_access_verified") {
      setNoticeVariant("success");
      setNotice(oauthReturn.kind === "meta" ? `Meta account connected and checked. Read-only access is verified in the loaded record below. ${guidance}` : `Google account connected and checked for ${label}. ${guidance}`);
      setError("");
    } else if (rec && (rec.revision || Object.values(rec.hasSecrets || {}).some(Boolean))) {
      setNoticeVariant("warning");
      setNotice(oauthReturn.kind === "meta" ? `Returned from Meta sign-in and access details were saved in the loaded record, but read access is not yet verified. ${guidance}` : `Returned from Google sign-in and access details for ${label} were saved in the loaded record, but read access is not yet verified. ${guidance}`);
      setError("");
    } else {
      setError(oauthReturn.kind === "meta" ? "Returned from Meta sign-in, but no saved Meta Ads access was found in the loaded records. Please try connecting again." : `Returned from Google sign-in, but no saved ${label} access was found in the loaded records. Please try connecting again.`);
      setNotice("");
    }
    setOauthReturn(null);
  }, [oauthReturn, loading, records, adsLoadFailed]);

  const byProvider = useMemo(() => {
    const map = {} as Record<Provider, Integration | undefined>;
    for (const r of records) map[r.provider] = r;
    return map;
  }, [records]);

  const current = selected ? byProvider[selected] : undefined;

  const connectMetaDirect = async () => {
    setError(""); setNotice("");
    try {
      const r = await api<OAuthStartResponse>(`/ads/oauth/meta/start?returnTo=${encodeURIComponent("/ads/configuration")}`);
      if (!mountedRef.current) return;
      if (r?.url) { window.location.href = r.url; return; }
      setError("Could not start Meta sign-in. Please try again.");
    } catch (e) {
      if (mountedRef.current) setError(errorMessage(e));
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <header className="space-y-2">
        <Link href="/ads" className="text-sm text-emerald-700 hover:underline">← Back to Ads</Link>
        <h1 className="text-2xl font-semibold">Connect analytics & ad accounts</h1>
        <p className="text-slate-600 max-w-3xl">Connect your accounts in a few simple steps. NEXUS saves your details securely and can help you track results. <b>Nothing here spends money, changes your ads, or sends customer data automatically.</b></p>
      </header>

      {error && <Alert variant="error" title="Could not load connections" action={<button className="btn-secondary text-xs" onClick={load}>Try again</button>}>{error}</Alert>}
      {notice && <Alert variant={noticeVariant} dismissible onDismiss={() => setNotice("")}>{notice}</Alert>}
      {loading && <LoadingState label="Loading connections…" />}

      {!loading && !selected && (
        <>
          <MetaHub
            metaAds={byProvider.meta_ads}
            metaConnectAvailable={metaConnectAvailable}
            waHealth={waHealth}
            channelAccounts={channelAccounts}
            waLoadFailed={waLoadFailed}
            channelsLoadFailed={channelsLoadFailed}
            metaAdsLoadFailed={adsLoadFailed}
            onConnectAds={() => setSelected("meta_ads")}
            onConnectMetaDirect={connectMetaDirect}
          />
          {(!error || records.length > 0) && <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {(Object.keys(providerMeta) as Provider[]).map((p) => {
            const rec = byProvider[p];
            const status = rec?.status ?? "not_configured";
            const sm = statusMeta[status];
            const meta = providerMeta[p];
            return (
              <section key={p} className={`card p-5 space-y-4 flex flex-col ${meta.advanced ? "bg-slate-50/60 border-slate-200" : ""}`}>
                <div className="flex items-start justify-between gap-3">
                  <div className="h-10 w-10 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-100 flex items-center justify-center font-semibold text-xs" aria-hidden>{meta.icon}</div>
                  <div className="flex gap-2 items-center flex-wrap justify-end">
                    {meta.optional && <span className="badge border bg-teal-50 text-teal-800 border-teal-200">Optional</span>}
                    {meta.advanced && <span className="badge border bg-slate-100 text-slate-700 border-slate-200">Advanced</span>}
                    <span className={`badge border ${sm.tone}`}>{sm.label}</span>
                  </div>
                </div>
                <div className="space-y-1">
                  <h2 className="font-semibold text-lg leading-snug">{meta.title}</h2>
                  <p className="text-sm text-slate-600">{meta.outcome}</p>
                </div>
                <div className="text-xs text-slate-500 min-h-[1.25rem]">
                  {rec?.lastCheckedAt ? `Last checked ${formatDate(rec.lastCheckedAt)}` : rec?.revision ? "Details saved" : meta.advanced ? "For advanced/enterprise use" : "Takes a few minutes"}
                </div>
                <div className="mt-auto pt-2">
                  <button className={meta.advanced ? "btn-secondary w-full" : "btn-primary w-full"} onClick={() => setSelected(p)}>
                    {status === "not_configured" ? (meta.advanced ? "View advanced setup" : "Set up") : status === "read_access_verified" ? "Manage connection" : "Continue setup"}
                  </button>
                </div>
              </section>
            );
          })}
        </div>}
        </>
      )}

      {!loading && selected && (
        <ProviderWizard
          provider={selected}
          record={current}
          googleConnectAvailable={googleConnectAvailable}
          googleAdsPlatformReady={googleAdsPlatformReady}
          metaConnectAvailable={metaConnectAvailable}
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
          <li>GA4 read access is required for GA4 dashboard metrics. Search Console is optional and read-only. Google Ads/Meta live reporting and BigQuery live querying are <b>not</b> enabled in this build.</li>
          <li>If you’re not sure about a step, you can save what you have and ask a marketing or website helper to finish the rest.</li>
        </ul>
      </section>
    </div>
  );
}

function MetaHub({ metaAds, metaConnectAvailable, waHealth, channelAccounts, waLoadFailed = false, channelsLoadFailed = false, metaAdsLoadFailed = false, onConnectAds, onConnectMetaDirect }: { metaAds?: Integration; metaConnectAvailable: boolean | null; waHealth: WaHealthResponse | null; channelAccounts: ChannelAccount[]; waLoadFailed?: boolean; channelsLoadFailed?: boolean; metaAdsLoadFailed?: boolean; onConnectAds: () => void; onConnectMetaDirect: () => void }) {
  const adsStatus = metaAds?.status ?? "not_configured";
  const adsOk = !metaAdsLoadFailed && adsStatus === "read_access_verified";
  const waVerifiedCount = waHealth?.accounts?.verified ?? 0;
  const waOk = !waLoadFailed && waVerifiedCount > 0;
  const waActiveUnverified = !waLoadFailed && !waOk && ((waHealth?.accounts?.active ?? 0) > 0);
  const waBlocked = (waHealth?.notes ?? []).some((n) => /131031|locked/i.test(n));
  const messenger = channelAccounts.find((c) => c.channel === "messenger" || c.channel === "facebook");
  const instagram = channelAccounts.find((c) => c.channel === "instagram");
  const capiReady = !metaAdsLoadFailed && !!(metaAds?.config?.datasetId && metaAds?.hasSecrets?.conversionsToken);
  const rows = [
    { name: "Meta Ads reporting", status: metaAdsLoadFailed ? "Unavailable — could not load" : adsOk ? "Connected (read-only)" : adsStatus === "not_configured" ? "Not connected" : "Saved / needs check", tone: adsOk ? "text-emerald-700 bg-emerald-50 border-emerald-200" : metaAdsLoadFailed ? "text-amber-800 bg-amber-50 border-amber-200" : "text-slate-700 bg-slate-50 border-slate-200", detail: metaAdsLoadFailed ? "Could not load Meta Ads connection status. Reload connections before relying on this status." : adsOk ? "Read-only spend, clicks, impressions, campaigns visible in Analysis." : "Connect Meta to see ad performance in NEXUS. No ad publishing/budget changes." , action: !adsOk && metaConnectAvailable && !metaAdsLoadFailed ? <button className="btn-secondary text-xs" onClick={onConnectMetaDirect}>Connect</button> : <button className="btn-secondary text-xs" onClick={onConnectAds}>{adsOk ? "Manage" : "Set up"}</button> },
    { name: "WhatsApp", status: waLoadFailed ? "Unavailable — could not load" : waOk ? (waBlocked ? "Connected, but Meta blocked" : "Connected") : waActiveUnverified ? "Active account saved — not verified" : "Not connected", tone: waOk && !waBlocked ? "text-emerald-700 bg-emerald-50 border-emerald-200" : waBlocked || waLoadFailed || waActiveUnverified ? "text-amber-800 bg-amber-50 border-amber-200" : "text-slate-700 bg-slate-50 border-slate-200", detail: waLoadFailed ? "Could not load WhatsApp health/status. Reload connections before relying on this status." : waBlocked ? "Meta account lock (131031) must be resolved in Meta Business Support/Home. NEXUS cannot unlock it." : waActiveUnverified ? "A WhatsApp account is active/saved but Meta verification has not been confirmed in loaded health data (verified count is 0). Open WhatsApp setup to verify." : "Connect your WhatsApp Business account for inbox, templates, and messaging controls.", action: <Link href="/settings" className="btn-secondary text-xs inline-flex items-center justify-center">Open WhatsApp setup</Link> },
    { name: "Conversions API (CAPI)", status: metaAdsLoadFailed ? "Unavailable — could not load" : capiReady ? "Saved details — not verified live" : "Not configured", tone: capiReady ? "text-amber-800 bg-amber-50 border-amber-200" : metaAdsLoadFailed ? "text-amber-800 bg-amber-50 border-amber-200" : "text-slate-700 bg-slate-50 border-slate-200", detail: metaAdsLoadFailed ? "Could not load Meta Ads/CAPI configuration status. Reload connections before relying on this status." : "Safe by default. CAPI sends only when explicitly triggered with consent; dry-run is default. No automatic live uploads. Saved dataset/token details alone do not verify live CAPI sending.", action: <button className="btn-secondary text-xs" onClick={onConnectAds}>Configure</button> },
    { name: "Messenger", status: channelsLoadFailed ? "Unavailable — could not load" : messenger ? "Account saved (scaffold)" : "Not connected", tone: channelsLoadFailed ? "text-amber-800 bg-amber-50 border-amber-200" : messenger ? "text-amber-800 bg-amber-50 border-amber-200" : "text-slate-700 bg-slate-50 border-slate-200", detail: channelsLoadFailed ? "Could not load channel accounts. Reload connections before relying on this status." : "Live Messenger sending requires Meta permissions, Page token/webhook setup, and app review where needed. Currently scaffolded.", action: <Link href="/settings" className="btn-secondary text-xs inline-flex items-center justify-center">Open channels</Link> },
    { name: "Instagram", status: channelsLoadFailed ? "Unavailable — could not load" : instagram ? "Account saved (scaffold)" : "Not connected", tone: channelsLoadFailed ? "text-amber-800 bg-amber-50 border-amber-200" : instagram ? "text-amber-800 bg-amber-50 border-amber-200" : "text-slate-700 bg-slate-50 border-slate-200", detail: channelsLoadFailed ? "Could not load channel accounts. Reload connections before relying on this status." : "Live Instagram messaging requires Meta permissions, IG/Page setup, webhook subscription, and app review where needed. Currently scaffolded.", action: <Link href="/settings" className="btn-secondary text-xs inline-flex items-center justify-center">Open channels</Link> },
  ];
  return (
    <section className="card p-5 space-y-4 border-emerald-100 bg-emerald-50/20">
      <div className="flex flex-col md:flex-row md:items-start md:justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2"><span className="h-8 w-8 rounded-lg bg-emerald-600 text-white flex items-center justify-center text-xs font-semibold">M</span><h2 className="text-lg font-semibold">Meta connections</h2></div>
          <p className="text-sm text-slate-600 max-w-3xl">One place to manage Meta. Connect once, then see your progress for Ads, WhatsApp, CAPI, Messenger, and Instagram. NEXUS only uses read-only/reporting access unless you explicitly enable a safe action.</p>
        </div>
        <div className="flex gap-2 flex-wrap">
          {metaConnectAvailable && !adsOk ? <button className="btn-primary" onClick={onConnectMetaDirect}>Connect Meta</button> : null}
          <button className={metaConnectAvailable && !adsOk ? "btn-secondary" : "btn-primary"} onClick={onConnectAds}>{adsOk ? "Manage Meta Ads" : "Open Meta setup"}</button>
        </div>
      </div>
      {!metaConnectAvailable && !adsOk && !metaAdsLoadFailed && <Alert variant="warning">One-click Meta Connect needs a one-time server setup by your platform administrator (Meta app credentials and redirect URI). You can still save details manually in Meta Ads setup.</Alert>}
      {(metaAdsLoadFailed || waLoadFailed || channelsLoadFailed) && <Alert variant="warning">Some Meta connection statuses could not be loaded and are shown as unavailable above — reload connections before relying on them.</Alert>}
      <div className="grid gap-3 md:grid-cols-2">
        {rows.map((r) => (
          <div key={r.name} className="rounded-xl border bg-white p-4 flex flex-col gap-2">
            <div className="flex items-start justify-between gap-3"><div className="font-medium">{r.name}</div><span className={`text-xs px-2 py-1 rounded-full border ${r.tone}`}>{r.status}</span></div>
            <p className="text-sm text-slate-600">{r.detail}</p>
            <div className="pt-1">{r.action}</div>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500">Live ad publishing, budget changes, automatic conversion uploads, and live Messenger/Instagram sending are not enabled by default. WhatsApp sending remains subject to Meta account status, templates, window, and consent rules.</p>
    </section>
  );
}

function ProviderWizard({ provider, record, googleConnectAvailable, googleAdsPlatformReady, metaConnectAvailable, onBack, onSaved }: { provider: Provider; record?: Integration; googleConnectAvailable: boolean | null; googleAdsPlatformReady:boolean|null; metaConnectAvailable: boolean | null; onBack: () => void; onSaved: (r: Integration) => void }) {
  const meta = providerMeta[provider];
  const status = record?.status ?? "not_configured";
  const sm = statusMeta[status];
  const [config, setConfig] = useState<Record<string, string>>(() => {
    const source = (record?.config ?? {}) as IntegrationConfig;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(source)) {
      if (k === "mappings") continue;
      if (typeof v === "string") out[k] = v;
    }
    return out;
  });
  const [mapping, setMapping] = useState<Record<string, string>>(() => {
    const defaults: Record<Provider, Record<string, string>> = {
      ga4: { lead_created: "generate_lead", qualified: "qualify_lead", purchase: "purchase" },
      google_ads: { lead_created: "", qualified: "", purchase: "" },
      meta_ads: { lead_created: "Lead", qualified: "", purchase: "Purchase" },
      search_console: {},
      bigquery: {},
    };
    const mappings = record?.config?.mappings;
    if (record?.revision && Array.isArray(mappings)) return Object.fromEntries(mappings.map((m) => [m.sourceEvent, m.destination]));
    return defaults[provider];
  });
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [clearSecrets, setClearSecrets] = useState<string[]>([]);
  const [showHelper, setShowHelper] = useState(false);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [event, setEvent] = useState({ sourceEvent: "lead_created", eventId: "test_event_001", value: "", currency: "", consentGranted: false });
  const [ga4Props, setGa4Props] = useState<Ga4PropertiesResponse | null>(null);
  const [scSites, setScSites] = useState<ScSitesResponse | null>(null);
  const [metaAccounts, setMetaAccounts] = useState<MetaAccountsResponse | null>(null);
  const [googleAdAccounts,setGoogleAdAccounts]=useState<GoogleAdAccountsResponse|null>(null);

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
      const r = await api<VerifyResponse>(`/ads/configuration/${provider}`, { method: "PUT", signal: AbortSignal.timeout(20000), body: JSON.stringify(payload) });
      onSaved(r.integration);
      setSecrets({}); setClearSecrets([]); setDirty(false); setPreview(null);
      setMsg("Saved securely. You can run a connection check now, or come back later.");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const verify = async () => {
    setBusy("verify"); setError(""); setMsg("");
    try {
      const r = await api<VerifyResponse>(`/ads/configuration/${provider}/verify`, { method: "POST", body: "{}", signal: AbortSignal.timeout(90000) });
      onSaved(r.integration);
      const v = r.integration?.verification;
      if (v?.ok) setMsg("Connection checked successfully.");
      else setError(friendlyVerifyMessage(provider, v?.message || "Connection check could not be completed.", r.integration));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const connectGoogle = async (p: "ga4" | "search_console" | "google_ads" = "ga4") => {
    setBusy("connect"); setError(""); setMsg("");
    try {
      const r = await api<OAuthStartResponse>(`/ads/oauth/google/start?provider=${p}&returnTo=${encodeURIComponent("/ads/configuration")}`);
      if (r?.url) { window.location.href = r.url; return; }
      setError("Could not start Google sign-in. Please try again.");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const loadGoogleAdsAccounts=useCallback(async()=>{
    setBusy('googleAdAccounts');setError('');
    try {const r=await api<GoogleAdAccountsResponse>('/ads/google/ads/accounts',{signal:AbortSignal.timeout(90000)});setGoogleAdAccounts(r);if(!r.accounts.length)setError('No advertiser accounts found for this Google login. Check account access or ask your manager-account administrator.');}
    catch(e){setError(errorMessage(e));}finally{setBusy('');}
  },[]);
  const selectGoogleAdsAccount=async(account:GoogleAdAccount)=>{
    setBusy('selectGoogleAds');setError('');setMsg('');
    try {
      const r=await api<{message:string}>('/ads/google/ads/select',{method:'POST',body:JSON.stringify({customerId:account.customerId,loginCustomerId:account.loginCustomerId})});
      const cfg=await api<AdsConfigResponse>('/ads/configuration');const rec=cfg.integrations?.find(i=>i.provider==='google_ads');
      if(rec)onSaved(rec);setConfig(c=>({...c,customerId:account.customerId,...(account.loginCustomerId?{loginCustomerId:account.loginCustomerId}:{})}));setDirty(false);
      setMsg(`${r.message} Run Check connection for a fresh read-only confirmation.`);
    }catch(e){setError(errorMessage(e));}finally{setBusy('');}
  };

  useEffect(()=>{if(provider==='google_ads' && googleAdsPlatformReady && record?.hasSecrets?.refreshToken)void loadGoogleAdsAccounts();},[provider,googleAdsPlatformReady,record?.hasSecrets?.refreshToken,loadGoogleAdsAccounts]);

  const connectMeta = async () => {
    setBusy("connectMeta"); setError(""); setMsg("");
    try {
      const r = await api<OAuthStartResponse>(`/ads/oauth/meta/start?returnTo=${encodeURIComponent("/ads/configuration")}`);
      if (r?.url) { window.location.href = r.url; return; }
      setError("Could not start Meta sign-in. Please try again.");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const loadGa4Properties = async () => {
    setBusy("ga4props"); setError("");
    try {
      const r = await api<Ga4PropertiesResponse>("/ads/google/ga4/properties?includeStreams=true");
      setGa4Props(r);
      if (!r?.accounts?.length) setError("No Google Analytics properties were found for this Google account. Check account access or use Advanced/manual setup.");
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const selectGa4Property = async (propertyId: string, measurementId?: string, displayName?: string, accountDisplayName?: string) => {
    setBusy("selectga4"); setError(""); setMsg("");
    try {
      await api("/ads/google/ga4/select", { method: "POST", body: JSON.stringify({ propertyId, measurementId, displayName, accountDisplayName }) });
      setMsg("Google Analytics property saved. Run “Check read access” to confirm and load dashboard metrics.");
      setDirty(false);
      // refresh config from server
      const cfg = await api<AdsConfigResponse>("/ads/configuration");
      const rec = (cfg.integrations ?? []).find((i) => i.provider === "ga4");
      const recPropertyId = typeof rec?.config?.propertyId === "string" ? rec.config.propertyId : propertyId;
      const recMeasurementId = typeof rec?.config?.measurementId === "string" ? rec.config.measurementId : (measurementId || "");
      if (rec) { onSaved(rec); setConfig((c) => ({ ...c, propertyId: recPropertyId, measurementId: recMeasurementId })); }
      else { setConfig((c) => ({ ...c, propertyId, measurementId: measurementId || c.measurementId || "" })); }
      setGa4Props(null);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const loadScSites = useCallback(async () => {
    setBusy("scsites"); setError("");
    try { const r = await api<ScSitesResponse>("/ads/google/search-console/sites"); setScSites(r); if (!r?.sites?.length) setError("No Search Console sites were found for this Google account."); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  }, []);

  const selectScSite = async (siteUrl: string) => {
    setBusy("selectsc"); setError(""); setMsg("");
    try {
      await api("/ads/google/search-console/select", { method: "POST", body: JSON.stringify({ siteUrl }) });
      setMsg("Search Console site saved. Run “Check read access” to confirm.");
      setDirty(false);
      const cfg = await api<AdsConfigResponse>("/ads/configuration");
      const rec = (cfg.integrations ?? []).find((i) => i.provider === "search_console");
      const recSiteUrl = typeof rec?.config?.siteUrl === "string" ? rec.config.siteUrl : siteUrl;
      if (rec) { onSaved(rec); setConfig((c) => ({ ...c, siteUrl: recSiteUrl })); }
      setScSites(null);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const test = async () => {
    setBusy("preview"); setError(""); setPreview(null);
    try {
      const body: { sourceEvent: string; eventId: string; occurredAt: string; consentGranted: boolean; value?: number; currency?: string } = { sourceEvent: event.sourceEvent, eventId: event.eventId, occurredAt: new Date().toISOString(), consentGranted: event.consentGranted };
      if (event.value !== "") body.value = Number(event.value);
      if (cleanText(event.currency)) body.currency = cleanText(event.currency).toUpperCase();
      const r = await api<PreviewResponse>(`/ads/configuration/${provider}/conversions/preview`, { method: "POST", body: JSON.stringify(body) });
      setPreview(r);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  const loadMetaAccounts = useCallback(async (after?: string) => {
    setBusy("metaAccounts"); setError("");
    try {
      const r = await api<MetaAccountsResponse>(`/ads/meta/accounts${after ? `?after=${encodeURIComponent(after)}` : ""}`);
      setMetaAccounts(previous => ({ accounts: after ? [...(previous?.accounts ?? []), ...r.accounts].filter((a, i, all) => all.findIndex(b => b.adAccountId === a.adAccountId) === i) : r.accounts, nextCursor: r.nextCursor }));
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(""); }
  }, []);

  const selectMetaAccount = async (adAccountId: string) => {
    setBusy("selectMeta"); setError(""); setMsg("");
    try {
      await api("/ads/meta/select", { method: "POST", body: JSON.stringify({ adAccountId }) });
      const cfg = await api<AdsConfigResponse>("/ads/configuration");
      const rec = (cfg.integrations ?? []).find((i) => i.provider === "meta_ads");
      if (rec) onSaved(rec);
      setConfig(c => ({ ...c, adAccountId })); setDirty(false);
      setMsg("Ad account selected. Checking read access…");
      const result = await api<VerifyResponse>("/ads/configuration/meta_ads/verify", { method: "POST", body: "{}", signal: AbortSignal.timeout(90000) });
      onSaved(result.integration);
      if (result.integration.verification?.ok) setMsg("Connected. Your read-only Meta Ads reporting is ready in Analysis.");
      else setError("Account selected, but read access could not be confirmed. Try Check read access again.");
    } catch (e) { setMsg(""); setError(errorMessage(e)); }
    finally { setBusy(""); }
  };

  useEffect(() => {
    if (provider === "meta_ads" && record?.hasSecrets?.accessToken) void loadMetaAccounts();
    // Discover accessible accounts after OAuth; no account ID copy/paste required.
  }, [provider, record?.hasSecrets?.accessToken, loadMetaAccounts]);

  useEffect(() => {
    if (provider === "search_console" && (record?.hasSecrets?.refreshToken || record?.hasSecrets?.accessToken)) void loadScSites();
    // Discover sites after Google sign-in without requiring manual URL entry.
  }, [provider, record?.hasSecrets?.refreshToken, record?.hasSecrets?.accessToken, loadScSites]);

  const hasSavedAccess = (provider === "ga4" || provider === "search_console" || provider === "meta_ads" || provider === 'google_ads') && (record?.hasSecrets?.refreshToken || record?.hasSecrets?.accessToken);
  const isVerified = record?.status === "read_access_verified";
  const helperNeededHint = provider === "ga4"
    ? (googleConnectAvailable
      ? "To show Google Analytics data in the NEXUS dashboard, read access is required. Connect with Google once (recommended) or add read access details with a technical helper."
      : "To show Google Analytics data in the NEXUS dashboard, read access is required. One-click Google Connect is not set up on this server yet, so a technical helper needs to add read access details below.")
    : provider === "search_console"
    ? (googleConnectAvailable
      ? "Search Console is optional. Connect with Google to read search query performance, or add read access details with a technical helper."
      : "Search Console is optional. One-click Google Connect is not set up on this server yet; a technical helper can add read access details below.")
    : provider === "google_ads"
    ? "NEXUS handles the developer token and OAuth application at the platform level. Sign in with Google and choose your advertiser account; no API tokens or account-number copy/paste needed. Google Ads campaign publishing is not enabled yet."
    : provider === "meta_ads"
    ? (metaConnectAvailable
      ? "Connect with Meta for read-only ad reporting (recommended). If you can't use Connect with Meta, a technical helper can add a read-only access token below."
      : "One-click Meta Connect is not set up on this server yet. A technical helper can add a read-only access token below. Live ad publishing, budget changes, and conversion upload are not enabled.")
    : provider === "bigquery"
    ? "BigQuery is an advanced/enterprise scaffold. Live querying is not enabled in this build."
    : "Automatic checking needs one-time access setup from a technical helper. You can still save your account details now.";

  return (
    <div className="space-y-5">
      <button className="text-sm text-emerald-700 hover:underline" onClick={onBack}>← All connections</button>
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

      {error && <Alert variant="error" dismissible onDismiss={() => setError("")}>{error}</Alert>}
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg("")}>{msg}</Alert>}

      <section className="card p-5 space-y-4">
        <StepHeader n={1} title={provider === "bigquery" ? "Advanced warehouse details (optional scaffold)" : "Add your account details"} subtitle={provider === "bigquery" ? "BigQuery is for advanced/enterprise raw-data analysis. It is not enabled for live querying in this build." : provider === "meta_ads" ? "Add your Meta ad account details — or connect with Meta for read-only reporting." : "Just the basics — or connect and pick from a list where available."} />
        {provider === "ga4" && <Ga4Fields config={config} setCfg={setCfg} busy={!!busy} />}
        {provider === "google_ads" && <div className="space-y-3">
          <p className="text-sm text-slate-700">{config.customerId?`Selected advertiser: ${config.customerId}${config.loginCustomerId?` (via manager ${config.loginCustomerId})`:''}`:'Connect with Google, then pick an advertiser from accounts you can access.'}</p>
          {googleAdAccounts?.truncated && <Alert variant="warning">{googleAdAccounts.note}</Alert>}
          {googleAdAccounts?.accounts.map(a=><div key={`${a.loginCustomerId||'direct'}:${a.customerId}`} className="rounded-lg border bg-white p-3 flex flex-wrap gap-3 justify-between items-center"><div><div className="font-medium">{a.name}</div><div className="text-xs text-slate-600">{a.customerId}{a.currency?` · ${a.currency}`:''}{a.loginCustomerId?` · via manager ${a.loginCustomerId}`:''}</div></div><button className="btn-secondary text-xs" type="button" disabled={!!busy||dirty} onClick={()=>selectGoogleAdsAccount(a)}>{config.customerId===a.customerId?'Select again':'Use this account'}</button></div>)}
          <details><summary className="cursor-pointer text-sm text-slate-600">Advanced account numbers (platform admin)</summary><div className="pt-3"><GoogleAdsFields config={config} setCfg={setCfg} busy={!!busy} /></div></details>
        </div>}
        {provider === "meta_ads" && <div className="space-y-3">
          {!hasSavedAccess ? <p className="text-sm text-slate-600">Connect with Meta below, then choose an ad account from your list.</p> : <>
            <p className="text-sm text-slate-600">Choose the ad account whose performance you want to see. NEXUS will check read access automatically.</p>
            <button type="button" className="btn-secondary" onClick={() => loadMetaAccounts()} disabled={!!busy || dirty}>{busy === "metaAccounts" ? "Loading accounts…" : "Refresh ad accounts"}</button>
            {metaAccounts?.accounts.length === 0 && <Alert variant="warning">No ad accounts were found for this Meta login. Check that this Facebook user has access to an ad account, then refresh or reconnect.</Alert>}
            {metaAccounts?.accounts.map(a => <div key={a.adAccountId} className="rounded-lg border bg-white p-3 flex flex-wrap justify-between items-center gap-3">
              <div><p className="font-medium">{a.name}</p><p className="text-xs text-slate-500">{a.adAccountId}{a.currency ? ` · ${a.currency}` : ""}</p></div>
              <button type="button" className="btn-secondary" disabled={!!busy || dirty} onClick={() => selectMetaAccount(a.adAccountId)}>{config.adAccountId === a.adAccountId ? "Selected — check access" : "Use this account"}</button>
            </div>)}
            {metaAccounts?.nextCursor && <button type="button" className="btn-secondary" disabled={!!busy || dirty} onClick={() => loadMetaAccounts(metaAccounts.nextCursor!)}>Load more accounts</button>}
          </>}
          <details><summary className="cursor-pointer text-sm text-slate-600">Advanced / manual account details</summary><div className="pt-3"><MetaAdsFields config={config} setCfg={setCfg} busy={!!busy} /></div></details>
        </div>}
        {provider === "search_console" && <div className="space-y-3">
          <p className="text-sm text-slate-600">{config.siteUrl ? `Selected site: ${config.siteUrl}` : "Sign in with Google below, then choose a site from your Search Console list. No URL copy/paste needed."}</p>
          <details><summary className="cursor-pointer text-sm text-slate-600">Advanced / manual site details</summary><div className="pt-3"><SearchConsoleFields config={config} setCfg={setCfg} busy={!!busy} /></div></details>
        </div>}
        {provider === "bigquery" && <BigQueryFields config={config} setCfg={setCfg} busy={!!busy} />}
      </section>

      <section className="card p-5 space-y-4">
        <StepHeader n={2} title={provider === "ga4" ? "Connect read access (required for dashboard data)" : provider === "search_console" ? "Connect read access (optional)" : provider === "meta_ads" ? "Connect Meta (read-only reporting)" : provider === "bigquery" ? "Advanced setup status (not live)" : "Check the connection (optional)"} subtitle={provider === "ga4" ? "To display Google Analytics metrics in NEXUS, read access to your GA4 reports is required. Connect Google and pick your property — no token copy/paste needed." : provider === "search_console" ? "Connect Google to read Search Console search performance for your site. Read-only and optional." : provider === "meta_ads" ? "Connect with Meta to grant read-only access to your ad account performance. NEXUS will not publish ads, change budgets, or upload conversions." : provider === "bigquery" ? "BigQuery is a power/enterprise scaffold only. NEXUS does not run live BigQuery queries in this build." : "Save your details first. An automatic check confirms NEXUS can read the right account — it won’t change anything."} />

        {provider === "ga4" && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3">
            <p className="font-medium text-emerald-900">{isVerified ? "Google read access connected & checked" : hasSavedAccess ? "Google read access saved — not yet verified" : "Read access is required"}</p>
            <p className="text-sm text-slate-700">{isVerified ? "NEXUS has verified read-only access. Pick your GA4 property below (recommended) or save property details manually if needed." : hasSavedAccess ? "NEXUS has read-only access details saved, but this is not yet verified. Pick your GA4 property below (recommended) or save property details manually, then run \"Check read access\"." : helperNeededHint}</p>
            <div className="flex flex-wrap gap-3 items-center">
              {googleConnectAvailable ? (
                <button type="button" className="btn-primary" onClick={() => connectGoogle("ga4")} disabled={!!busy || dirty}>{busy === "connect" ? "Opening Google…" : hasSavedAccess ? "Reconnect with Google" : "Connect with Google"}</button>
              ) : (
                <Alert variant="warning">One-click Google Connect is not set up on this server yet. A one-time platform setup is needed. You can use Advanced/manual read access details below.</Alert>
              )}
              {hasSavedAccess && <button type="button" className="btn-secondary" onClick={loadGa4Properties} disabled={!!busy || dirty}>{busy === "ga4props" ? "Loading properties…" : "Pick your GA4 property"}</button>}
              {dirty && <span className="text-sm text-amber-800">Save your changes before connecting.</span>}
            </div>
            {ga4Props?.accounts && (
              <div className="space-y-3 border-t border-emerald-200 pt-3">
                <p className="text-sm font-medium text-slate-900">Select a Google Analytics property</p>
                {ga4Props.accounts.map((a) => (
                  <div key={a.accountId || a.displayName} className="space-y-2">
                    <p className="text-xs uppercase tracking-wide text-slate-500">{a.displayName || "Google Analytics account"}</p>
                    {(a.properties ?? []).map((p) => (
                      <div key={p.propertyId} className="rounded-lg border bg-white p-3 text-sm flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                        <div><div className="font-medium">{p.displayName || `Property ${p.propertyId}`}</div><div className="text-xs text-slate-500">Property {p.propertyId}{p.measurementId ? ` • ${p.measurementId}` : ""}{p.propertyType ? ` • ${p.propertyType}` : ""}</div></div>
                        <button type="button" className="btn-secondary text-xs" disabled={!!busy} onClick={() => selectGa4Property(p.propertyId, p.measurementId || undefined, p.displayName, a.displayName)}>{busy === "selectga4" ? "Saving…" : "Use this property"}</button>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
            <p className="text-xs text-slate-600">Google sign-in gives NEXUS read-only access to your Google Analytics reports. NEXUS does not change your Google account, ads, or website.</p>
          </div>
        )}

        {provider === "search_console" && (
          <div className="rounded-xl border border-teal-200 bg-teal-50/60 p-4 space-y-3">
            <p className="font-medium text-teal-900">{isVerified ? "Google read access connected & checked" : hasSavedAccess ? "Google read access saved — not yet verified" : "Optional: connect Search Console"}</p>
            <p className="text-sm text-slate-700">Search Console shows Google Search queries, clicks, impressions, CTR, and average position. It is read-only, optional, and data may be delayed. It is different from GA4 session data.</p>
            <div className="flex flex-wrap gap-3 items-center">
              {googleConnectAvailable ? (
                <button type="button" className="btn-primary" onClick={() => connectGoogle("search_console")} disabled={!!busy || dirty}>{busy === "connect" ? "Opening Google…" : hasSavedAccess ? "Reconnect with Google" : "Connect Search Console"}</button>
              ) : (
                <Alert variant="warning">One-click Google Connect is not set up on this server yet. A technical helper can add read access details below.</Alert>
              )}
              {hasSavedAccess && <button type="button" className="btn-secondary" onClick={loadScSites} disabled={!!busy || dirty}>{busy === "scsites" ? "Loading sites…" : "Pick your site"}</button>}
              {dirty && <span className="text-sm text-amber-800">Save your changes before connecting.</span>}
            </div>
            {scSites?.sites?.length === 0 && <Alert variant="warning">No accessible Search Console sites were found for this Google account. Add and verify your website in Google Search Console, or sign in with an account that already has site access. GA4 access alone does not grant Search Console access.</Alert>}
            {scSites?.sites && (
              <div className="space-y-2 border-t border-teal-200 pt-3">
                <p className="text-sm font-medium text-slate-900">Select a Search Console site</p>
                {scSites.sites.map((s) => (
                  <div key={s.siteUrl} className="rounded-lg border bg-white p-3 text-sm flex flex-col md:flex-row md:items-center md:justify-between gap-2">
                    <div><div className="font-medium break-all">{s.siteUrl}</div><div className="text-xs text-slate-500">{s.permissionLevel || "Access"}</div></div>
                    <button type="button" className="btn-secondary text-xs" disabled={!!busy} onClick={() => selectScSite(s.siteUrl)}>{busy === "selectsc" ? "Saving…" : "Use this site"}</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {provider === 'google_ads' && <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3">
          <p className="font-medium text-emerald-900">Connect Google Ads in two clicks</p>
          <p className="text-sm text-slate-700">1. Sign in and grant Google Ads access. 2. Choose a discovered advertiser account. NEXUS holds the platform developer token; you never need to paste one. Account access is read-only here, not ad publishing.</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary" type="button" disabled={!!busy || !googleConnectAvailable || !googleAdsPlatformReady} onClick={()=>connectGoogle('google_ads')}>{busy==='connect'?'Opening Google…':hasSavedAccess?'Reconnect Google Ads':'Connect with Google'}</button>
            {hasSavedAccess && <button className="btn-secondary" type="button" disabled={!!busy||!googleAdsPlatformReady} onClick={loadGoogleAdsAccounts}>{busy==='googleAdAccounts'?'Checking…':'Refresh accounts'}</button>}
          </div>
          {!googleConnectAvailable && <Alert variant="warning">Platform setup required: the operator must configure the Google OAuth app. This is not a user credential.</Alert>}
          {!googleAdsPlatformReady && <Alert variant="warning">Platform setup required: the operator must obtain and configure a Google Ads API developer token. No Google Ads connection or publishing can be claimed until it is available.</Alert>}
          {googleAdAccounts?.accounts.length===0 && <Alert variant="warning">No accessible advertiser accounts returned. Try a Google login with access to an enabled Ads account or its manager account.</Alert>}
        </div>}

        {provider === "meta_ads" && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 space-y-3">
            <p className="font-medium text-emerald-900">{isVerified ? "Meta read access connected & checked" : hasSavedAccess ? "Meta read access saved — not yet verified" : "Connect Meta for read-only ad reporting"}</p>
            <p className="text-sm text-slate-700">{isVerified ? "Meta read access is verified. Choose your ad account above if needed to finish connecting reporting." : hasSavedAccess ? "Meta access details are saved, but read access is not yet verified. Choose your ad account above, then run \"Check read access\" to confirm reporting." : "Connect with Meta to let NEXUS read your ad account performance (spend, clicks, impressions, campaigns). NEXUS will not publish ads, change budgets, or send conversions."}</p>
            <div className="flex flex-wrap gap-3 items-center">
              {metaConnectAvailable ? (
                <button type="button" className="btn-primary" onClick={connectMeta} disabled={!!busy || dirty}>{busy === "connectMeta" ? "Opening Meta…" : hasSavedAccess ? "Reconnect with Meta" : "Connect with Meta"}</button>
              ) : (
                <Alert variant="warning">One-click Meta Connect is not set up on this server yet. A one-time platform setup is needed (Meta app credentials and redirect URI). You can use Advanced/manual read access details below.</Alert>
              )}
              {dirty && <span className="text-sm text-amber-800">Save your changes before connecting.</span>}
            </div>
            <p className="text-xs text-slate-600">Read-only access only. Live ad publishing, budget changes, and Conversions API uploads are not enabled by this connection.</p>
          </div>
        )}

        {provider === "bigquery" && (
          <div className="rounded-xl border border-slate-300 bg-slate-50 p-4 space-y-2 text-sm text-slate-700">
            <p className="font-medium text-slate-900">Advanced/enterprise scaffold — not live</p>
            <p>BigQuery can be used for raw/unsampled warehouse analysis when GA4 BigQuery export is configured in your GCP project. <b>NEXUS does not run live BigQuery queries in this build.</b> Normal users should use GA4 and Search Console reporting instead.</p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600"><li>Requires GA4 BigQuery export + GCP billing/permissions.</li><li>Requires secure service-account/warehouse access strategy.</li><li>Should have cost controls and read-only query governance before enabling.</li></ul>
          </div>
        )}

        {provider !== "ga4" && provider !== "search_console" && provider !== "bigquery" && provider !== "meta_ads" && provider !== 'google_ads' && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 space-y-2"><p>{helperNeededHint}</p></div>
        )}

        {provider !== "bigquery" && provider !== 'google_ads' && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 space-y-2">
            <button type="button" className="text-emerald-700 underline font-medium" onClick={() => setShowHelper((v) => !v)}>
              {showHelper ? "Hide technical helper setup" : (provider === "ga4" || provider === "search_console") ? "Advanced: manual read access details (technical helper)" : "I have a technical helper / connection details"}
            </button>
          </div>
        )}
        {showHelper && provider !== "bigquery" && provider !== 'google_ads' && <HelperSection provider={provider} config={config} setCfg={setCfg} secrets={secrets} setSec={setSec} clearSecrets={clearSecrets} toggleClear={toggleClear} hasSecrets={record?.hasSecrets || {}} busy={!!busy} googleConnectAvailable={googleConnectAvailable} />}
        {!dirty && record?.verification && <VerificationResult verification={record.verification} friendly={friendlyVerifyMessage(provider, record.verification.message, record)} />}
      </section>

      {["ga4", "google_ads", "meta_ads"].includes(provider) && (
        <section className="card p-5 space-y-4">
          <StepHeader n={3} title="Choose what to track" subtitle="Tell NEXUS which results matter. We’ve suggested common choices — you can change them anytime." />
          <MappingFields provider={provider as "ga4" | "google_ads" | "meta_ads"} mapping={mapping} setMapping={(next) => { setMapping(next); markDirty(); }} busy={!!busy} />
          <p className="text-xs text-slate-500">This saves your choices only. It does not send events or change your Google/Meta setup.</p>
        </section>
      )}

      <div className="flex flex-wrap gap-3 items-center">
         <button className="btn-primary" onClick={save} disabled={!!busy || (provider==='google_ads' && !config.customerId)}>{busy === "save" ? "Saving…" : "Save details"}</button>
         <button className="btn-secondary" onClick={verify} disabled={!!busy || dirty || !record?.revision || (provider === "meta_ads" && !record?.config?.adAccountId) || (provider === "search_console" && !record?.config?.siteUrl) || (provider==='google_ads' && !record?.config?.customerId)}>{busy === "verify" ? "Checking…" : provider === "ga4" || provider === "search_console" || provider === "meta_ads" || provider==='google_ads' ? "Check read access" : provider === "bigquery" ? "Check scaffold" : "Check connection"}</button>
        {dirty && <span className="text-sm text-amber-800">Save your changes before checking.</span>}
      </div>

      {["ga4", "google_ads", "meta_ads"].includes(provider) && (
        <section className="card p-5 space-y-4">
          <StepHeader n={4} title="Test a result (safe preview)" subtitle="This is a practice check inside NEXUS only — nothing is sent to Google or Meta." />
          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div><label className="label" htmlFor="event-source">Result to test</label><select id="event-source" className="input" value={event.sourceEvent} onChange={(e) => setEvent((v) => ({ ...v, sourceEvent: e.target.value }))}><option value="lead_created">New lead/customer</option><option value="qualified">Qualified lead</option><option value="purchase">Purchase</option></select></div>
            <div><label className="label" htmlFor="event-id">Test reference (no personal data)</label><input id="event-id" className="input" value={event.eventId} onChange={(e) => setEvent((v) => ({ ...v, eventId: e.target.value }))} /></div>
            <div><label className="label" htmlFor="event-value">Value (for purchases)</label><input id="event-value" type="number" min="0" step="any" className="input" value={event.value} onChange={(e) => setEvent((v) => ({ ...v, value: e.target.value }))} placeholder="e.g. 49.99" /></div>
            <div><label className="label" htmlFor="event-currency">Currency</label><input id="event-currency" maxLength={3} className="input" placeholder="e.g. USD, EUR" value={event.currency} onChange={(e) => setEvent((v) => ({ ...v, currency: e.target.value.toUpperCase() }))} /></div>
          </div>
          <label className="flex gap-2 text-sm items-start"><input type="checkbox" className="mt-0.5" checked={event.consentGranted} onChange={(e) => setEvent((v) => ({ ...v, consentGranted: e.target.checked }))} /><span>Customer gave permission for this kind of tracking (required before sending real events)</span></label>
          <button className="btn-secondary" disabled={!!busy || dirty || !record?.revision} onClick={test}>{busy === "preview" ? "Checking…" : "Run safe preview"}</button>
          {preview && (
            <Alert variant={preview.valid ? "success" : "warning"} title={`${preview.valid ? "Preview looks good" : "A few things need attention"} — nothing was sent.`}>
              <p>{preview.message}</p>
              {Array.isArray(preview.issues) && preview.issues.length > 0 && <ul className="mt-2 list-disc pl-5 space-y-1">{preview.issues.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>}
              {Array.isArray(preview.remainingRequirements) && preview.remainingRequirements.length > 0 && (
                <details className="mt-2"><summary className="cursor-pointer font-medium">What’s still needed for real tracking</summary><ul className="list-disc pl-5 mt-2 space-y-1">{preview.remainingRequirements.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul></details>
              )}
            </Alert>
          )}
        </section>
      )}
    </div>
  );
}

function StepHeader({ n, title, subtitle }: { n: number; title: string; subtitle: string }) {
  return (
    <div className="flex gap-3 items-start">
      <div className="h-7 w-7 rounded-full bg-emerald-700 text-white text-sm font-semibold flex items-center justify-center shrink-0" aria-hidden>{n}</div>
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

function Help({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm">
      <summary className="cursor-pointer font-medium text-emerald-800">{title}</summary>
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
          <li>Open <a className="text-emerald-700 underline" href="https://analytics.google.com/" target="_blank" rel="noopener noreferrer">Google Analytics</a> and choose your website property.</li>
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
          <li>Open <a className="text-emerald-700 underline" href="https://ads.google.com/" target="_blank" rel="noopener noreferrer">Google Ads</a>.</li>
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
          <li>Open <a className="text-emerald-700 underline" href="https://adsmanager.facebook.com/" target="_blank" rel="noopener noreferrer">Meta Ads Manager</a> and select the correct ad account. The account ID is shown in the account selector and in the page URL (after <code>act=</code>).</li>
          <li>For a Dataset/Pixel ID, open <a className="text-emerald-700 underline" href="https://business.facebook.com/events_manager2/" target="_blank" rel="noopener noreferrer">Events Manager</a> → your data source → Settings.</li>
        </ol>
        <p>Make sure the ad account is active and in good standing in Meta. NEXUS cannot fix account restrictions.</p>
      </Help>
    </div>
  );
}

function SearchConsoleFields({ config, setCfg, busy }: { config: Record<string, string>; setCfg: (k: string, v: string) => void; busy: boolean }) {
  return (
    <div className="space-y-4">
      <div className="grid md:grid-cols-2 gap-4">
        <Field id="sc-siteUrl" label="Search Console site" hint="Your website URL or domain property (e.g. https://example.com/ or sc-domain:example.com). You can also pick it after connecting Google." value={config.siteUrl || ""} onChange={(v) => setCfg("siteUrl", v)} placeholder="e.g. https://example.com/" busy={busy} />
      </div>
      <Help title="Where do I find this?">
        <ol className="list-decimal pl-5 space-y-1">
          <li>Open <a className="text-emerald-700 underline" href="https://search.google.com/search-console" target="_blank" rel="noopener noreferrer">Google Search Console</a>.</li>
          <li>Select the property for your website. The site URL is shown in the property selector.</li>
        </ol>
        <p>Search Console data is read-only, may be delayed, and shows Google Search performance (queries, clicks, impressions, CTR, position). It is not the same as GA4 sessions.</p>
      </Help>
    </div>
  );
}

function BigQueryFields({ config, setCfg, busy }: { config: Record<string, string>; setCfg: (k: string, v: string) => void; busy: boolean }) {
  return (
    <div className="space-y-4">
      <Alert variant="warning" title="Advanced/enterprise scaffold — not live">BigQuery is for raw/unsampled warehouse analysis. NEXUS does not run live BigQuery queries in this build. Normal users should use GA4 and Search Console.</Alert>
      <div className="grid md:grid-cols-2 gap-4">
        <Field id="bq-projectId" label="GCP project ID (optional)" hint="Only for advanced warehouse planning." value={config.projectId || ""} onChange={(v) => setCfg("projectId", v)} placeholder="e.g. my-gcp-project" busy={busy} />
        <Field id="bq-dataset" label="Dataset (optional)" hint="BigQuery dataset containing GA4 export tables." value={config.dataset || ""} onChange={(v) => setCfg("dataset", v)} placeholder="e.g. analytics_123456" busy={busy} />
      </div>
    </div>
  );
}

function HelperSection({ provider, config, setCfg, secrets, setSec, clearSecrets, toggleClear, hasSecrets, busy, googleConnectAvailable }: { provider: Provider; config: Record<string, string>; setCfg: (k: string, v: string) => void; secrets: Record<string, string>; setSec: (k: string, v: string) => void; clearSecrets: string[]; toggleClear: (k: string, on: boolean) => void; hasSecrets: Record<string, boolean>; busy: boolean; googleConnectAvailable?: boolean | null }) {
  const secretFields: Array<{ key: string; label: string; hint: string }> =
    provider === "ga4" ? [
      { key: "accessToken", label: "Google access token (temporary)", hint: "Temporary read-only access to Google Analytics reports. Expires quickly; for ongoing dashboard data use Connect with Google or add refresh details below." },
      { key: "refreshToken", label: "Google sign-in refresh token (for ongoing access)", hint: "Allows NEXUS to keep read access to GA4 reports so dashboard data stays available. Keep it private." },
      { key: "clientSecret", label: "Google sign-in client secret", hint: "Used with the sign-in setup to maintain read access to GA4 reports." },
      { key: "apiSecret", label: "Measurement secret (optional, for future server events)", hint: "Only needed for advanced server-side tracking later. Not used or checked now." },
    ] : provider === "search_console" ? [
      { key: "accessToken", label: "Google access token (temporary)", hint: "Temporary read-only access to Search Console. Expires quickly." },
      { key: "refreshToken", label: "Google sign-in refresh token (for ongoing access)", hint: "Allows NEXUS to keep read access to Search Console. Keep it private." },
      { key: "clientSecret", label: "Google sign-in client secret", hint: "Used with sign-in setup to maintain read access to Search Console." },
    ] : provider === "google_ads" ? [
      { key: "developerToken", label: "Google Ads developer token", hint: "Provided by the Google Ads/MCC admin (API access)." },
      { key: "clientSecret", label: "Google sign-in client secret", hint: "From the Google Cloud sign-in setup used for this account." },
      { key: "refreshToken", label: "Google sign-in refresh token", hint: "Long-lived permission for read-only checks. Keep it private." },
    ] : [
      { key: "accessToken", label: "Meta access token", hint: "Needs permission to read the selected ad account." },
      { key: "conversionsToken", label: "Conversions access token (optional)", hint: "Only needed to check a dataset/pixel for future conversion setup." },
    ];

  if (provider === "bigquery") return <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">BigQuery is an advanced scaffold. No live connection or secret is required in this build.</div>;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 space-y-4">
      <div className="text-sm text-amber-950 space-y-1">
        <p className="font-medium">{(provider === "ga4" || provider === "search_console") ? "Advanced read access details (technical helper)" : "For a technical helper (one-time, optional)"}</p>
        <p>{(provider === "ga4" || provider === "search_console")
          ? (googleConnectAvailable
            ? "If you can’t use Connect with Google, a technical helper can add read access details here. Details are saved securely and never shown back in full."
            : "A technical helper can provide temporary access (token) or ongoing access (sign-in details). These are saved securely and never shown back in full.")
          : "These details enable automatic connection checks. They are saved securely and never shown back in full. Most users don’t need to fill this in — you can skip it and save your account details above."}</p>
      </div>
      {provider === "ga4" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Field id="ga4-clientId" label="Google sign-in client ID (for ongoing access)" hint="From the Google sign-in setup used to grant read access to Analytics reports." value={config.clientId || ""} onChange={(v) => setCfg("clientId", v)} busy={busy} />
        </div>
      )}
      {provider === "search_console" && (
        <div className="grid md:grid-cols-2 gap-4">
          <Field id="sc-clientId" label="Google sign-in client ID (for ongoing access)" hint="Optional if using platform Google Connect." value={config.clientId || ""} onChange={(v) => setCfg("clientId", v)} busy={busy} />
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

function MappingFields({ provider, mapping, setMapping, busy }: { provider: "ga4" | "google_ads" | "meta_ads"; mapping: Record<string, string>; setMapping: (m: Record<string, string>) => void; busy: boolean }) {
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
    if (provider === "ga4") return "Your details are saved, but read access is required to show Google Analytics data in the NEXUS dashboard. Connect with Google or add read access details below.";
    if (provider === "search_console") return "Your details are saved. To check Search Console access, connect with Google or add read access details below.";
    if (provider === "bigquery") return "BigQuery scaffold saved. Live querying is not enabled in this build.";
    return "Your details are saved. To run an automatic connection check, a technical helper can add connection details in the optional helper section above. This doesn’t stop you from using the saved details.";
  }
  return message;
}

function VerificationResult({ verification, friendly }: { verification: { ok: boolean; checkedAt: string; message: string; checks: Array<{ name: string; ok: boolean; detail: string }> }; friendly?: string }) {
  return (
    <Alert variant={verification.ok ? "success" : "error"} title="Connection check result">
      <p>{friendly || verification.message}</p>
      {verification.checks?.length > 0 && (
        <ul className="mt-2 space-y-2 text-sm">
          {verification.checks.map((c, i) => (
            <li key={i} className="rounded-lg bg-white/70 border border-slate-200 p-3">
              <p className="font-medium">{c.ok ? "✓" : "•"} {c.name}</p>
              <p className="text-slate-600 mt-1">{c.detail}</p>
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

export default function MarketingConfigurationPage() {
  return (
    <Suspense fallback={<div className="p-6 text-slate-500">Loading…</div>}>
      <MarketingConfigurationContent />
    </Suspense>
  );
}
