"use client";
import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";

const API_SCOPES = ["campaigns:read","campaigns:write","conversations:read","conversations:write","contacts:read","tracking:write","inventory:read","inventory:manage"];
const providerKeyLinks: Record<string, { label: string; href: string }> = {
  openai: { label: "OpenAI API key", href: "https://platform.openai.com/api-keys" },
  anthropic: { label: "Anthropic API key", href: "https://console.anthropic.com/settings/keys" },
  gemini: { label: "Gemini API key", href: "https://aistudio.google.com/app/apikey" },
};

type SimpleProfile = { about: string; hours: string; policies: string; preset: string };
const PRESETS: Record<string, { label: string; about: string; hours: string; policies: string }> = {
  general: { label: "General business", about: "We help customers with our products and services and aim to respond clearly and quickly.", hours: "Message us here anytime. Tell us what you need and the best way to reach you; we usually reply during business hours.", policies: "We answer honestly and do not guess prices, stock, or availability. For refunds, complaints, or anything sensitive, we connect you with a person." },
  retail: { label: "Shop / retail", about: "We sell products and can help with product questions, availability, pricing, and orders.", hours: "Message us with what you’re looking for (product, size/quantity, and timing). We’ll help as soon as possible.", policies: "We confirm price and availability before promising. Order changes, returns, and refunds are handled by a person." },
  salon: { label: "Salon / appointments", about: "We offer salon/beauty services and can help with services, guidance, and booking requests.", hours: "Share the service you want and your preferred date/time. We’ll confirm availability and next steps.", policies: "Bookings, cancellations, and final pricing are confirmed by our team. We don’t guess availability." },
  services: { label: "Professional services", about: "We provide professional services and can explain options, next steps, and how to get started.", hours: "Tell us what you need and how to contact you. We’ll follow up promptly.", policies: "We provide general guidance (not guarantees). Quotes, contracts, complaints, or sensitive issues are handled by a person." },
};

function splitKnowledge(knowledge: string | null | undefined): SimpleProfile {
  const text = (knowledge || "").trim();
  if (!text) return { about: "", hours: "", policies: "", preset: "general" };
  const get = (label: string) => {
    const re = new RegExp(`${label}\\s*:\\s*([\\s\\S]*?)(?=\\n\\s*[A-Z][^\\n:]{0,40}:\\s*|$)`, "i");
    const m = text.match(re);
    return m ? m[1].trim() : "";
  };
  const about = get("About the business") || get("About") || "";
  const hours = get("Hours & contact") || get("Hours") || get("Contact") || "";
  const policies = get("Key policies") || get("Policies") || "";
  if (about || hours || policies) return { about, hours, policies, preset: "general" };
  return { about: text, hours: "", policies: "", preset: "general" };
}
function composeKnowledge(p: SimpleProfile): string {
  const parts: string[] = [];
  if (p.about.trim()) parts.push(`About the business:\n${p.about.trim()}`);
  if (p.hours.trim()) parts.push(`Hours & contact:\n${p.hours.trim()}`);
  if (p.policies.trim()) parts.push(`Key policies:\n${p.policies.trim()}`);
  return parts.join("\n\n").trim();
}

export default function SettingsPage() {
  const [policy, setPolicy] = useState<any>(null);
  const [ai, setAi] = useState<any>(null);
  const [channels, setChannels] = useState<any[]>([]);
  const [waAccounts, setWaAccounts] = useState<any[]>([]);
  const [apiKeys, setApiKeys] = useState<any[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [aiMsg, setAiMsg] = useState<string | null>(null);
  const [aiErr, setAiErr] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [testText, setTestText] = useState("Hi, I need help with your services.");
  const [testResult, setTestResult] = useState<any>(null);
  const [testing, setTesting] = useState(false);
  const [savingAi, setSavingAi] = useState(false);
  const [capEdits, setCapEdits] = useState<Record<string, any>>({});
  const [capMsg, setCapMsg] = useState<string | null>(null);
  const [capErr, setCapErr] = useState<string | null>(null);
  const [savingCaps, setSavingCaps] = useState(false);
  const [showCapKeys, setShowCapKeys] = useState<Record<string, boolean>>({});
  const [chMsg, setChMsg] = useState<string | null>(null);
  const [chErr, setChErr] = useState<string | null>(null);
  const [waMsg, setWaMsg] = useState<string | null>(null);
  const [waErr, setWaErr] = useState<string | null>(null);
  const [keyMsg, setKeyMsg] = useState<string | null>(null);
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [newCh, setNewCh] = useState({ channel: "whatsapp", name: "", externalId: "", status: "active" });
  const [newWa, setNewWa] = useState({ phoneNumberId: "", wabaId: "", displayPhone: "", accessToken: "" });
  const [waSetup, setWaSetup] = useState<any>(null);
  const [waSetupError, setWaSetupError] = useState<string | null>(null);
  const [waSetupLoading, setWaSetupLoading] = useState(true);
  const [waEsConfig, setWaEsConfig] = useState<any>(null);
  const [waEsBusy, setWaEsBusy] = useState(false);
  const [waControls, setWaControls] = useState<{sendMode: 'log' | 'live'; receiveEnabled: boolean} | null>(null);
  const [waControlsBusy, setWaControlsBusy] = useState(false);
  const [waControlsFeedback, setWaControlsFeedback] = useState('');
  const [waAppId, setWaAppId] = useState("");
  const [waAppSecret, setWaAppSecret] = useState("");
  const [waSetupBusy, setWaSetupBusy] = useState(false);
  const [waSetupSaveResult, setWaSetupSaveResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [waVerifyBusy, setWaVerifyBusy] = useState<string | null>(null);
  const [waVerifyResults, setWaVerifyResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [waTraceBusy, setWaTraceBusy] = useState<string | null>(null);
  const [waTraces, setWaTraces] = useState<Record<string, any>>({});
  const [showWaToken, setShowWaToken] = useState(false);
  const [newKey, setNewKey] = useState({ name: "", scopes: ["campaigns:read", "conversations:read"] as string[] });
  // Simple setup (non-technical)
  const [profile, setProfile] = useState<SimpleProfile>({ about: "", hours: "", policies: "", preset: "general" });
  const [simpleMsg, setSimpleMsg] = useState<string | null>(null);
  const [simpleErr, setSimpleErr] = useState<string | null>(null);
  const [savingSimple, setSavingSimple] = useState(false);
  const [localAi, setLocalAi] = useState<any>(null);
  const [checkingLocal, setCheckingLocal] = useState(false);
  const [showAdvancedAi, setShowAdvancedAi] = useState(false);
  const [showAdvancedOps, setShowAdvancedOps] = useState(false);
  const [waHealth, setWaHealth] = useState<any>(null);
  const [waTemplates, setWaTemplates] = useState<any[]>([]);
  const [waTplMsg, setWaTplMsg] = useState<string | null>(null);
  const [waTplErr, setWaTplErr] = useState<string | null>(null);
  const [newTpl, setNewTpl] = useState({ name: "", languageCode: "en_US", status: "unknown", category: "", bodyPreview: "", notes: "" });
  const [savingTpl, setSavingTpl] = useState(false);

  const loadWaSetup = async () => {
    setWaSetupLoading(true); setWaSetupError(null);
    try {
      const r = await api("/whatsapp/setup", { signal: AbortSignal.timeout(15_000) });
      setWaSetup(r.setup); setWaAppId(r.setup?.appId || "");
    } catch (e: any) {
      setWaSetup(null);
      setWaSetupError(e?.message || "Could not load Meta app setup. Check your API connection and workspace permissions.");
    } finally { setWaSetupLoading(false); }
  };

  const loadWaControls = async () => {
    try { const r = await api('/whatsapp/controls'); setWaControls(r.controls); }
    catch (e: any) { setWaControlsFeedback(e.message || 'Could not load sending/receiving controls'); }
  };
  useEffect(() => { void loadWaControls(); }, []);
  const changeWaControls = async (next: {sendMode: 'log' | 'live'; receiveEnabled: boolean}) => {
    if (next.sendMode === 'live' && waControls?.sendMode !== 'live' && !window.confirm('Enable real WhatsApp sending for this workspace? New manual replies and enabled AI auto-replies will be sent to Meta. Meta limits and charges may apply. Old simulated replies will not be replayed.')) return;
    setWaControlsBusy(true); setWaControlsFeedback('');
    try {
      const r = await api('/whatsapp/controls', {method:'PUT', body:JSON.stringify(next), signal:AbortSignal.timeout(15000)});
      setWaControls(r.controls); setWaControlsFeedback('WhatsApp controls saved.'); setWaTraces({});
    } catch (e: any) { setWaControlsFeedback(e.message || 'Could not save controls'); }
    finally { setWaControlsBusy(false); }
  };

  const load = async () => {
    try { const r = await api("/automation/policy"); setPolicy(r.policy || r); } catch (e: any) { setErr(e.message); }
    try {
      const r = await api("/ai/config"); const cfg = r.config || r; setAi(cfg);
      setProfile((p) => ({ ...splitKnowledge(cfg.knowledge), preset: p.preset || "general" }));
      const edits: Record<string, any> = {};
      for (const c of (cfg.capabilities || [])) edits[c.capability] = { provider: c.provider || "", model: c.model || "", baseUrl: c.baseUrl || "", enabled: c.enabled !== false, apiKey: "", clearApiKey: false, hasApiKey: !!c.hasApiKey, source: c.source };
      setCapEdits(edits);
    } catch (e: any) { setAiErr(e.message || "Could not load AI config (check permissions)."); }
    try { const r = await api("/channels/accounts"); setChannels(r.accounts || r.items || r || []); } catch { setChannels([]); }
    try { const r = await api("/whatsapp/accounts"); setWaAccounts(r.accounts || []); } catch { setWaAccounts([]); }
    try { const r = await api("/whatsapp/health"); setWaHealth(r); } catch { setWaHealth(null); }
    try { const r = await api("/whatsapp/templates?limit=100"); setWaTemplates(r.items || []); } catch { setWaTemplates([]); }
    try { const r = await api("/api-keys"); setApiKeys(r.apiKeys || r.keys || []); } catch { setApiKeys([]); }
  };
  useEffect(() => { load(); }, []);
  const loadWaEsConfig = async () => { try { setWaEsConfig(await api("/whatsapp/embedded-signup/config", { signal: AbortSignal.timeout(15_000) })); } catch { setWaEsConfig(null); } };
  useEffect(() => { void loadWaSetup(); void loadWaEsConfig(); }, []);

  const hasExternalOrLocalModel = useMemo(() => !!(ai?.provider && ai.provider !== "fallback") || (ai?.capabilities || []).some((c: any) => c.source === "configured" && c.provider && c.provider !== "fallback"), [ai]);

  const save = async () => {
    setErr(null); setMsg(null);
    try { const r = await api("/automation/policy", { method: "PUT", body: JSON.stringify(policy) }); setPolicy(r.policy || r); setMsg("Automation policy saved"); }
    catch (e: any) { setErr(e.message); }
  };

  const saveAi = async () => {
    if (!ai) return;
    setSavingAi(true); setAiErr(null); setAiMsg(null);
    try {
      const payload: any = { ...ai };
      const body: any = {
        enabled: !!payload.enabled, autoReply: !!payload.autoReply, provider: payload.provider || "fallback",
        model: payload.model ?? null, baseUrl: payload.baseUrl ?? null, systemPrompt: payload.systemPrompt ?? null,
        knowledge: payload.knowledge ?? null, temperature: payload.temperature ?? 0.7, handoffThreshold: payload.handoffThreshold ?? 40,
        followupEnabled: !!payload.followupEnabled,
      };
      if (apiKeyInput.trim()) body.apiKey = apiKeyInput.trim();
      if (clearApiKey) body.clearApiKey = true;
      const r = await api("/ai/config", { method: "PUT", body: JSON.stringify(body) });
      setAi(r.config || r); setApiKeyInput(""); setClearApiKey(false);
      setAiMsg("AI agent configuration saved.");
    } catch (e: any) { setAiErr(e.message || "Failed to save AI config"); }
    finally { setSavingAi(false); }
  };

  const runTest = async () => {
    setTesting(true); setAiErr(null); setSimpleErr(null); setTestResult(null);
    try { const r = await api("/ai/test", { method: "POST", body: JSON.stringify({ message: testText }) }); setTestResult(r.decision || r); }
    catch (e: any) { const m = e.message || "Test failed"; setAiErr(m); setSimpleErr(m); }
    finally { setTesting(false); }
  };

  const setCap = (cap: string, patch: any) => setCapEdits((prev) => ({ ...prev, [cap]: { ...(prev[cap] || {}), ...patch } }));
  const saveCapabilities = async () => {
    setSavingCaps(true); setCapErr(null); setCapMsg(null);
    try {
      const capabilities: Record<string, any> = {};
      for (const [cap, v] of Object.entries(capEdits)) {
        const c: any = { provider: v.provider || undefined, model: v.model?.trim() ? v.model.trim() : null, baseUrl: v.baseUrl?.trim() ? v.baseUrl.trim() : null, enabled: !!v.enabled };
        if (v.apiKey && v.apiKey.trim()) c.apiKey = v.apiKey.trim();
        if (v.clearApiKey) c.clearApiKey = true;
        capabilities[cap] = c;
      }
      const r = await api("/ai/config", { method: "PUT", body: JSON.stringify({ capabilities }) });
      const cfg = r.config || r; setAi(cfg);
      const edits: Record<string, any> = {};
      for (const c of (cfg.capabilities || [])) edits[c.capability] = { provider: c.provider || "", model: c.model || "", baseUrl: c.baseUrl || "", enabled: c.enabled !== false, apiKey: "", clearApiKey: false, hasApiKey: !!c.hasApiKey, source: c.source };
      setCapEdits(edits);
      setCapMsg("AI provider routing saved.");
    } catch (e: any) { setCapErr(e.message || "Failed to save capabilities"); }
    finally { setSavingCaps(false); }
  };

  const detectLocal = async () => {
    setCheckingLocal(true);
    try { const r = await api("/ai/local-availability"); setLocalAi(r); }
    catch { setLocalAi({ ollama: { available: false, baseUrl: null, models: [] } }); }
    finally { setCheckingLocal(false); }
  };

  const useOllama = async () => {
    if (!localAi?.ollama?.available) return;
    setSimpleErr(null); setSimpleMsg(null); setSavingSimple(true);
    try {
      const model = localAi.ollama.models?.[0] || "llama3.1";
      const r = await api("/ai/config", { method: "PUT", body: JSON.stringify({ provider: "ollama", model, baseUrl: localAi.ollama.baseUrl, enabled: true, autoReply: ai?.autoReply ?? true }) });
      setAi(r.config || r);
      setSimpleMsg(`Local AI (Ollama) turned on with model "${model}". No external AI keys needed.`);
    } catch (e: any) { setSimpleErr(e.message || "Could not enable local AI"); }
    finally { setSavingSimple(false); }
  };

  const applyPreset = (key: string) => {
    const p = PRESETS[key] || PRESETS.general;
    setProfile({ preset: key, about: p.about, hours: p.hours, policies: p.policies });
  };

  const saveSimple = async () => {
    setSimpleErr(null); setSimpleMsg(null); setSavingSimple(true);
    try {
      const knowledge = composeKnowledge(profile);
      const systemPrompt = "You are a helpful, polite customer service assistant for this business. Use the business information provided. Never invent prices, stock, availability, policies, or commitments. If you are unsure, or the customer asks for a person, a refund, makes a complaint, or raises anything sensitive, respond with care and help connect them with a human.";
      const payload: any = { enabled: ai?.enabled ?? true, autoReply: ai?.autoReply ?? true, knowledge: knowledge || null, systemPrompt };
      const r = await api("/ai/config", { method: "PUT", body: JSON.stringify(payload) });
      setAi(r.config || r);
      setSimpleMsg("Saved. Your built-in agent can greet customers, answer basics using this info, collect details, and hand off to a person when needed — no external AI required.");
    } catch (e: any) { setSimpleErr(e.message || "Could not save setup"); }
    finally { setSavingSimple(false); }
  };

  const addChannel = async () => {
    setChErr(null); setChMsg(null);
    if (!newCh.externalId.trim()) { setChErr("External/account ID is required."); return; }
    try {
      await api("/channels/accounts", { method: "POST", body: JSON.stringify({ channel: newCh.channel, name: newCh.name || undefined, externalId: newCh.externalId.trim(), status: newCh.status }) });
      setChMsg("Channel/account saved.");
      setNewCh({ channel: "whatsapp", name: "", externalId: "", status: "active" });
      const r = await api("/channels/accounts"); setChannels(r.accounts || r.items || r || []);
    } catch (e: any) { setChErr(e.message || "Failed to connect channel/account"); }
  };

  const refreshWaMeta = async () => {
    try { const h = await api("/whatsapp/health"); setWaHealth(h); } catch { /* ignore */ }
    try { const t = await api("/whatsapp/templates?limit=100"); setWaTemplates(t.items || []); } catch { /* ignore */ }
  };

  const connectWhatsapp = async () => {
    setWaErr(null); setWaMsg(null);
    if (!newWa.phoneNumberId.trim() || !newWa.accessToken.trim()) { setWaErr("Phone Number ID and Access Token are required."); return; }
    try {
      const body: any = { phoneNumberId: newWa.phoneNumberId.trim(), accessToken: newWa.accessToken.trim() };
      if (newWa.wabaId.trim()) body.wabaId = newWa.wabaId.trim();
      if (newWa.displayPhone.trim()) body.displayPhone = newWa.displayPhone.trim();
      const r = await api("/whatsapp/accounts", { method: "POST", body: JSON.stringify(body) });
      setWaMsg(`WhatsApp account connected${r?.account?.verified ? " and verified" : ""}.`);
      setNewWa({ phoneNumberId: "", wabaId: "", displayPhone: "", accessToken: "" });
      const w = await api("/whatsapp/accounts"); setWaAccounts(w.accounts || []);
      await refreshWaMeta();
    } catch (e: any) { setWaErr(e?.data?.error || e?.message || "Could not connect WhatsApp account. Check the Phone Number ID and access token."); }
  };

  const connectWhatsAppMeta = async () => {
    setWaEsBusy(true); setWaErr(null); setWaMsg(null);
    try {
      const cfg = waEsConfig || await api("/whatsapp/embedded-signup/config", { signal: AbortSignal.timeout(15_000) });
      setWaEsConfig(cfg);
      if (!cfg?.available || !cfg?.appId || !cfg?.configId) {
        setWaErr("Meta connect is not set up on this server yet. A one-time platform setup is required (Meta app + Embedded Signup config). You can still use manual setup below.");
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const w = window as any;
        if (w.FB) return resolve();
        const id = "facebook-jssdk";
        if (document.getElementById(id)) { const t = setInterval(() => { if (w.FB) { clearInterval(t); resolve(); } }, 100); setTimeout(() => { clearInterval(t); reject(new Error("Facebook SDK did not load.")); }, 10000); return; }
        w.fbAsyncInit = function () { w.FB.init({ appId: cfg.appId, cookie: false, xfbml: false, version: cfg.graphApiVersion || "v22.0" }); resolve(); };
        const js = document.createElement("script"); js.id = id; js.async = true; js.defer = true; js.src = "https://connect.facebook.net/en_US/sdk.js";
        js.onerror = () => reject(new Error("Could not load Facebook SDK."));
        document.body.appendChild(js);
      });
      const w = window as any;
      let sessionInfo: any = null;
      const onMessage = (event: MessageEvent) => {
        if (!["https://www.facebook.com", "https://web.facebook.com"].includes(event.origin)) return;
        try {
          const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
          if (data?.type === "WA_EMBEDDED_SIGNUP" && (data?.event === "FINISH" || data?.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING")) {
            sessionInfo = data.data || {};
          }
        } catch {}
      };
      window.addEventListener("message", onMessage);
      await new Promise<void>((resolve, reject) => {
        w.FB.login((response: any) => {
          (async () => {
            try {
              const code = response?.authResponse?.code;
              if (!code) { reject(new Error(response?.status === "unknown" ? "Meta sign-in was cancelled." : "Meta sign-in did not return a code. Please try again.")); return; }
              // Wait briefly for WA_EMBEDDED_SIGNUP message event.
              for (let i = 0; i < 20 && !sessionInfo?.phone_number_id; i++) await new Promise(r => setTimeout(r, 200));
              const wabaId = sessionInfo?.waba_id;
              const phoneNumberId = sessionInfo?.phone_number_id;
              if (!wabaId || !phoneNumberId) { reject(new Error("Meta connected, but WhatsApp account details were not received. Please try again and complete the WhatsApp setup in the Meta window.")); return; }
              const r = await api("/whatsapp/embedded-signup/complete", { method: "POST", signal: AbortSignal.timeout(30_000), body: JSON.stringify({ code, wabaId: String(wabaId), phoneNumberId: String(phoneNumberId) }) });
              setWaMsg(`WhatsApp connected${r?.account?.display_phone ? ` (${r.account.display_phone})` : ""}. ${r?.subscribed ? "Webhook subscription requested." : ""} ${r?.subscribeError ? `Subscription note: ${r.subscribeError}` : ""} ${r?.registerError || ""}`.trim());
              await refreshWaMeta();
              await loadWaSetup();
              resolve();
            } catch (e) { reject(e); }
          })();
        }, {
          config_id: cfg.configId,
          response_type: "code",
          override_default_response_type: true,
          extras: { setup: {}, featureType: "", sessionInfoVersion: "3" },
        });
      }).finally(() => window.removeEventListener("message", onMessage));
    } catch (e: any) {
      setWaErr(e?.message || "Could not connect WhatsApp with Meta. Please try again.");
    } finally {
      setWaEsBusy(false);
    }
  };

  const saveWaSetup = async () => {
    setWaSetupBusy(true); setWaErr(null); setWaMsg(null); setWaSetupSaveResult(null);
    try {
      const r = await api("/whatsapp/setup", { method: "PUT", signal: AbortSignal.timeout(15_000), body: JSON.stringify({ appId: waAppId.trim(), ...(waAppSecret.trim() ? { appSecret: waAppSecret.trim() } : {}) }) });
      setWaSetup(r.setup); setWaAppSecret("");
      setWaSetupError(null); setWaVerifyResults({});
      setWaSetupSaveResult({ ok: true, message: "App settings saved. Click Verify connection beside your number below." });
      setWaMsg("Meta app settings saved securely. Click Verify connection next to your saved number. This does not send messages or enable live sending.");
      const w = await api("/whatsapp/accounts"); setWaAccounts(w.accounts || []);
      await refreshWaMeta();
    } catch (e: any) {
      const message = e?.name === "TimeoutError" ? "Saving timed out. Check the API connection and try again." : e.message || "Could not save Meta app settings";
      setWaErr(message); setWaSetupSaveResult({ ok: false, message });
    }
    finally { setWaSetupBusy(false); }
  };

  const verifyWhatsapp = async (id: string) => {
    setWaVerifyBusy(id); setWaErr(null); setWaMsg(null);
    setWaVerifyResults(previous => { const next = { ...previous }; delete next[id]; return next; });
    try {
      const result = await api(`/whatsapp/accounts/${id}/verify`, { method: "POST", body: "{}", signal: AbortSignal.timeout(45_000) });
      if (!result?.account?.verified) throw new Error("The server did not confirm verification. Check Meta app setup and try again.");
      setWaAccounts(previous => previous.map(a => a.id === id ? result.account : a));
      setWaVerifyResults(previous => ({ ...previous, [id]: { ok: true, message: "Verified by Meta. No message was sent; sending mode is unchanged." } }));
      void refreshWaMeta();
    } catch (e: any) {
      const message = ["TimeoutError", "AbortError"].includes(e?.name)
        ? "Verification timed out. Check the API connection and try again. No message was sent."
        : e?.message === "Failed to fetch" ? "Cannot reach the NEXUS API. Check that the backend is running, then try again."
        : e?.message || "Verification failed. Check your App ID, App Secret, Phone Number ID and token.";
      setWaVerifyResults(previous => ({ ...previous, [id]: { ok: false, message } }));
    }
    finally { setWaVerifyBusy(null); }
  };

  const traceWhatsapp = async (id: string) => {
    setWaTraceBusy(id);
    try {
      const result = await api(`/whatsapp/accounts/${id}/trace`, { signal: AbortSignal.timeout(60_000) });
      setWaTraces(previous => ({ ...previous, [id]: result.trace }));
    } catch (e: any) {
      const message = ["TimeoutError", "AbortError"].includes(e?.name)
        ? "Trace timed out. The API or Meta checks may be slow/unreachable; try again."
        : e?.message === "Failed to fetch" ? "Cannot reach the NEXUS API. Check that the backend is running."
        : e?.message || "Trace failed.";
      setWaTraces(previous => ({ ...previous, [id]: { error: message } }));
    }
    finally { setWaTraceBusy(null); }
  };

  const removeWhatsapp = async (id: string) => {
    setWaErr(null); setWaMsg(null);
    try { await api(`/whatsapp/accounts/${id}`, { method: "DELETE" }); setWaMsg("WhatsApp account removed."); const w = await api("/whatsapp/accounts"); setWaAccounts(w.accounts || []); await refreshWaMeta(); }
    catch (e: any) { setWaErr(e.message || "Failed to remove account"); }
  };

  const saveWaTemplate = async () => {
    setWaTplErr(null); setWaTplMsg(null);
    if (!newTpl.name.trim()) { setWaTplErr("Template name is required (lowercase, numbers, underscores)."); return; }
    setSavingTpl(true);
    try {
      await api("/whatsapp/templates", { method: "POST", body: JSON.stringify({ name: newTpl.name.trim(), languageCode: newTpl.languageCode.trim() || "en_US", status: newTpl.status, category: newTpl.category.trim() || null, bodyPreview: newTpl.bodyPreview.trim() || null, notes: newTpl.notes.trim() || null, components: [] }) });
      setWaTplMsg("Template saved. You can select it when sending from the Inbox.");
      setNewTpl({ name: "", languageCode: "en_US", status: "unknown", category: "", bodyPreview: "", notes: "" });
      const t = await api("/whatsapp/templates?limit=100"); setWaTemplates(t.items || []);
    } catch (e: any) { setWaTplErr(e?.data?.error || e.message || "Failed to save template"); }
    finally { setSavingTpl(false); }
  };

  const deleteWaTemplate = async (id: string) => {
    setWaTplErr(null); setWaTplMsg(null);
    try { await api(`/whatsapp/templates/${id}`, { method: "DELETE" }); setWaTplMsg("Template removed."); const t = await api("/whatsapp/templates?limit=100"); setWaTemplates(t.items || []); }
    catch (e: any) { setWaTplErr(e?.data?.error || e.message || "Failed to delete template"); }
  };

  const toggleScope = (s: string) => setNewKey(k => ({ ...k, scopes: k.scopes.includes(s) ? k.scopes.filter(x => x !== s) : [...k.scopes, s] }));
  const createApiKey = async () => {
    setKeyErr(null); setKeyMsg(null); setCreatedSecret(null);
    if (!newKey.name.trim()) { setKeyErr("API key name is required."); return; }
    if (newKey.scopes.length === 0) { setKeyErr("Select at least one scope."); return; }
    try {
      const r = await api("/api-keys", { method: "POST", body: JSON.stringify({ name: newKey.name.trim(), scopes: newKey.scopes }) });
      const secret = r.secret || r.apiKey?.secret || r.token || r.plaintextKey || null;
      setCreatedSecret(secret);
      setKeyMsg("API key created. Copy the secret now — it will not be shown again.");
      setNewKey({ name: "", scopes: ["campaigns:read", "conversations:read"] });
      const k = await api("/api-keys"); setApiKeys(k.apiKeys || k.keys || []);
    } catch (e: any) { setKeyErr(e?.data?.error || e?.message || "Failed to create API key"); }
  };
  const revokeApiKey = async (id: string) => {
    setKeyErr(null); setKeyMsg(null);
    try { await api(`/api-keys/${id}`, { method: "DELETE" }); setKeyMsg("API key revoked."); const k = await api("/api-keys"); setApiKeys(k.apiKeys || k.keys || []); }
    catch (e: any) { setKeyErr(e.message || "Failed to revoke key"); }
  };

  if (!policy && !ai) return <div className="card p-6 text-slate-500">Loading settings…</div>;

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">Get your customer service agent ready in plain language. The built-in agent works out of the box — external AI is optional.</p>
      </div>
      {msg && <div className="card p-3 bg-emerald-50 text-emerald-800 text-sm border-emerald-200">{msg}</div>}
      {err && <div className="card p-3 bg-rose-50 text-rose-800 text-sm border-rose-200">{err}</div>}

      {/* Simple, zero-config setup */}
      <section id="setup" className="card p-5 space-y-4 border-teal-200 bg-gradient-to-br from-teal-50/60 to-white">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">Customer service agent - simple setup</h2>
            <p className="text-sm text-slate-600 mt-1">Ready in a safe default mode with <b>no AI keys and no external AI subscription</b>. It can greet customers, answer using the business details and catalog context you provide, collect details, and hand off to a person when needed or uncertain. Add clear information below so it can help accurately.</p>
            <div className="mt-2 text-xs text-slate-600"><span className="font-medium text-slate-800">Active mode:</span> {ai?.provider && ai.provider !== "fallback" ? <span>AI provider connected ({ai.provider}{ai?.model ? ` · ${ai.model}` : ""}). Replies are generated by the configured provider API.</span> : <span>Built-in assistant (no external AI). Replies are grounded in your saved business info and may ask for details or hand off when information is missing - it does not guess.</span>}</div>
          </div>
          <span className="badge bg-teal-100 text-teal-800 border border-teal-200">Safe default mode</span>
        </div>
        {simpleMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{simpleMsg}</div>}
        {simpleErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{simpleErr}</div>}
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="flex items-center gap-3 p-3 border rounded-xl bg-white"><input type="checkbox" checked={ai ? !!ai.enabled : true} onChange={e => setAi({ ...(ai || {}), enabled: e.target.checked })} /><div><div className="font-medium">Agent on</div><div className="text-xs text-slate-500">Let NEXUS help with customer messages.</div></div></label>
          <label className="flex items-center gap-3 p-3 border rounded-xl bg-white"><input type="checkbox" checked={ai ? !!ai.autoReply : true} onChange={e => setAi({ ...(ai || {}), autoReply: e.target.checked })} /><div><div className="font-medium">Reply automatically (safe)</div><div className="text-xs text-slate-500">Send helpful replies when safe; hand off when unsure or for sensitive issues.</div></div></label>
        </div>
        <div className="grid sm:grid-cols-3 gap-3 items-end">
          <div className="sm:col-span-2">
            <label className="label">Business type (quick preset)</label>
            <select className="input" value={profile.preset} onChange={e => applyPreset(e.target.value)}>
              {Object.entries(PRESETS).map(([k,v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
            <p className="text-xs text-slate-500 mt-1">Pick a preset to fill examples, then edit in your own words.</p>
          </div>
        </div>
        <div className="grid gap-3">
          <div><label className="label">What do you do? (products/services)</label><textarea className="input min-h-[90px] bg-white" value={profile.about} onChange={e => setProfile({ ...profile, about: e.target.value })} placeholder="Example: We offer products and services and can help with information, availability, and next steps." /></div>
          <div><label className="label">Hours & how to reach you</label><textarea className="input min-h-[80px] bg-white" value={profile.hours} onChange={e => setProfile({ ...profile, hours: e.target.value })} placeholder="Example: Open Mon-Sat, 9:00-18:00 (local time). Message us here or share the best contact method." /></div>
          <div><label className="label">Key policies (pricing, refunds, bookings, delivery, etc.)</label><textarea className="input min-h-[80px] bg-white" value={profile.policies} onChange={e => setProfile({ ...profile, policies: e.target.value })} placeholder="Example: We confirm availability and final pricing before committing. Refunds, complaints, and sensitive issues are handled by our team." /></div>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <button className="btn-primary" onClick={saveSimple} disabled={savingSimple}>{savingSimple ? "Saving…" : "Save setup"}</button>
          <span className="text-xs text-slate-500">This helps the built-in agent answer accurately and know when to involve you. External AI is optional.</span>
        </div>

        <div className="border-t pt-4 space-y-3">
          <h3 className="font-medium">Optional: use an Ollama model (self-hosted, no external API key)</h3>
          <p className="text-sm text-slate-600">If an <b>Ollama</b> server is reachable from this NEXUS deployment, NEXUS can use it for more natural replies. This check detects Ollama running on the <b>same server/environment as NEXUS</b>. For cloud-hosted NEXUS, Ollama on your personal device is not reachable unless you run a self-hosted Ollama endpoint that this server can access (configure its URL in Advanced AI options). Consumer chat subscriptions (ChatGPT Plus/Claude Pro/etc.) are not API connections.</p>
          <div className="flex flex-wrap gap-2 items-center">
            <button className="btn-secondary" onClick={detectLocal} disabled={checkingLocal}>{checkingLocal ? "Checking..." : "Check for Ollama on this server"}</button>
            {localAi?.ollama?.available && <button className="btn-primary" onClick={useOllama} disabled={savingSimple}>Use detected Ollama</button>}
            {localAi && !localAi.ollama?.available && <span className="text-sm text-slate-500">No Ollama detected on this NEXUS server. You can keep using the built-in assistant, connect a provider API, or point to a reachable self-hosted Ollama endpoint in Advanced AI options.</span>}
            {localAi?.ollama?.available && <span className="text-sm text-emerald-700">Ollama detected on this server{localAi.ollama.models?.[0] ? ` (e.g. ${localAi.ollama.models[0]})` : ""} at {localAi.ollama.baseUrl}.</span>}
          </div>
        </div>

        <div className="border-t pt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">Test before enabling auto-reply</h3>
            <span className="badge bg-slate-100 text-slate-700">{ai?.provider && ai.provider !== "fallback" ? `Active: ${ai.provider} API` : "Active: built-in assistant"}</span>
          </div>
          <p className="text-sm text-slate-500">Try a sample customer message to see how the assistant responds using your current setup, business info, and catalog context. Review the reply and handoff behavior before turning on auto-reply.</p>
          <div className="flex flex-wrap gap-2">
            {["What are your hours?", "How much does it cost?", "Do you have this in stock?", "I need to speak to a person"].map((s) => (
              <button key={s} type="button" className="text-xs px-2.5 py-1 rounded-full border bg-white hover:bg-slate-50 text-slate-700" onClick={() => setTestText(s)}>{s}</button>
            ))}
          </div>
          <div className="flex gap-2"><input className="input" value={testText} onChange={e => setTestText(e.target.value)} placeholder="Type a sample customer question..." /><button className="btn-secondary" onClick={runTest} disabled={testing || !testText.trim()}>{testing ? "Testing..." : "Run test"}</button></div>
          {testResult && (
            <div className="mt-1 rounded-xl border bg-white p-4 space-y-3 text-sm">
              <div className="flex flex-wrap gap-2">
                {testResult.intent && <span className="badge bg-teal-50 text-teal-700 border border-teal-200">Intent: {testResult.intent}</span>}
                {typeof testResult.handoff === "boolean" && <span className={`badge ${testResult.handoff ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>{testResult.handoff ? "Will hand off to a person" : "Can handle"}</span>}
                {testResult.sentiment && <span className="badge bg-slate-100 text-slate-700">Sentiment: {String(testResult.sentiment)}</span>}
              </div>
              {testResult.reply && <div><div className="text-xs font-medium text-slate-500 mb-1">Reply (as the assistant would send)</div><div className="whitespace-pre-wrap rounded-lg bg-slate-50 border p-3 text-slate-800">{String(testResult.reply)}</div></div>}
              {Array.isArray(testResult.infoUsed) && testResult.infoUsed.length > 0 && (
                <div className="text-xs text-slate-700">
                  <b>Information used (from your setup):</b>
                  <ul className="mt-1 list-disc pl-5 space-y-0.5 text-slate-600">{testResult.infoUsed.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {Array.isArray(testResult.infoMissing) && testResult.infoMissing.length > 0 && (
                <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2">
                  <b>Information missing / not confirmed:</b>
                  <ul className="mt-1 list-disc pl-5 space-y-0.5">{testResult.infoMissing.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {testResult.reasoning && <div className="text-xs text-slate-600"><b>How it decided:</b> {String(testResult.reasoning)}</div>}
              {testResult.handoffReason && <div className="text-xs text-slate-600"><b>Handoff reason:</b> {String(testResult.handoffReason)}</div>}
              {Array.isArray(testResult.nextActions) && testResult.nextActions.length > 0 && <div className="text-xs text-slate-600"><b>Suggested next steps:</b> {testResult.nextActions.join(" · ")}</div>}
              <div className="text-xs text-slate-500">Tip: If details are missing, add or update your business info, FAQs/policies/hours, and inventory/catalog (or add approved knowledge entries) so the assistant can answer accurately. For anything sensitive or uncertain, keep auto-reply off and handle it personally.</div>
            </div>
          )}
        </div>
      </section>

      {/* Channels first - key to actually serving customers */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h2 className="font-semibold">Connect WhatsApp (main channel)</h2>
            <p className="text-sm text-slate-500 mt-1">Connect a WhatsApp Business Platform (Cloud API) number so you can receive and reply to customer messages in the Inbox (any supported country/region). The assistant follows your business info, consent/opt-out rules, 24-hour service window, and template requirements.</p>
          </div>
          <a href="/inbox" className="btn-secondary text-sm shrink-0">Open Inbox</a>
        </div>
        {waMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{waMsg}</div>}
        {waErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{waErr}</div>}
        <div className="border rounded-xl p-4 space-y-3">
          <h3 className="font-medium">WhatsApp sending & receiving</h3>
          {waControls ? <>
            <p className="text-sm">Sending: <b>{waControls.sendMode === 'live' ? 'Real sending enabled' : 'Simulation only—not delivered'}</b> · Receiving: <b>{waControls.receiveEnabled ? 'Enabled' : 'Paused'}</b></p>
            <div className="flex flex-wrap gap-3">
              <button className="btn-secondary" disabled={waControlsBusy} onClick={() => changeWaControls({...waControls, sendMode:waControls.sendMode === 'live' ? 'log' : 'live'})}>{waControls.sendMode === 'live' ? 'Use simulated sending' : 'Enable real sending'}</button>
              <button className="btn-secondary" disabled={waControlsBusy} onClick={() => { if (waControls.receiveEnabled && !window.confirm('Pause receiving? Meta retries only for a limited time; messages may be missed during a long pause. Already captured messages can still be processed.')) return; void changeWaControls({...waControls,receiveEnabled:!waControls.receiveEnabled}); }}>{waControls.receiveEnabled ? 'Pause receiving' : 'Enable receiving'}</button>
            </div>
            <p className="text-xs text-slate-600">Controls apply only to this workspace, without editing .env or restarting. Receiving requires a running public HTTPS webhook and Meta subscriptions. Real sending includes enabled AI auto-replies; Meta rules still apply. Simulated replies are never replayed.</p>
          </> : <button className="btn-secondary" onClick={loadWaControls}>Load sending & receiving controls</button>}
          {waControlsFeedback && <p role="status" className="text-sm">{waControlsFeedback}</p>}
        </div>
        <div className="border rounded-xl p-4 bg-blue-50/40 border-blue-200 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div>
              <h3 className="font-medium">Connect with Meta (recommended)</h3>
              <p className="text-sm text-slate-600 mt-1">Connect your WhatsApp Business account the easy way. You’ll sign in with Meta, choose your WhatsApp account/number, and NEXUS will save the connection securely.</p>
            </div>
            <button className="btn-primary shrink-0" onClick={connectWhatsAppMeta} disabled={waEsBusy}>{waEsBusy ? "Connecting…" : "Connect with Meta"}</button>
          </div>
          {waEsConfig && !waEsConfig.available && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">One-click Meta connect is not set up on this server yet. A one-time platform setup is needed (Meta app, Embedded Signup config, redirect/webhook settings). You can use manual setup below.</p>}
          <p className="text-xs text-slate-500">After connecting, NEXUS can receive messages (when webhooks are reachable), help in Inbox, and use AI auto-replies/follow-ups based on your workspace settings and Meta rules.</p>
        </div>
        <div id="whatsapp-meta-setup" className="scroll-mt-28 border rounded-xl p-4 bg-slate-50 space-y-3">
          <h3 className="font-medium">Meta app setup (owners and admins) — manual/advanced</h3>
          {waSetupLoading && <p role="status" className="text-sm text-slate-600">Loading Meta app settings...</p>}
          {waSetupError && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900"><p>Meta app setup could not load: {waSetupError}</p><button className="btn-secondary mt-2" onClick={loadWaSetup}>Retry loading setup</button></div>}
          {waSetup && <>
          <p className="text-sm text-slate-600">Enter these once from Meta → App settings → Basic. Secrets are encrypted and never shown again. No .env edits or server restart needed for these credentials.</p>
          {(!waSetup.appId || !waSetup.hasAppSecret) && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Verification is blocked: {!waSetup.appId ? "Meta App ID is missing. " : ""}{!waSetup.hasAppSecret ? "Meta App Secret is missing. " : ""}Enter and save the matching App ID and App Secret below before verifying your number.</p>}
          <div className="grid grid-cols-1 gap-4">
            <div><label className="label" htmlFor="wa-app-id">Meta App ID</label><input id="wa-app-id" className="input w-full min-w-0 h-12 font-mono" inputMode="numeric" value={waAppId} onChange={e => setWaAppId(e.target.value)} autoComplete="off" placeholder="Numeric App ID from Meta → App settings → Basic" /></div>
            <div><label className="label" htmlFor="wa-app-secret">Meta App Secret</label><input id="wa-app-secret" className="input w-full min-w-0 h-12 font-mono" type="password" value={waAppSecret} onChange={e => setWaAppSecret(e.target.value)} autoComplete="new-password" placeholder={waSetup.source === "workspace" && waSetup.hasAppSecret ? "Saved securely — leave blank to keep your existing workspace secret" : "Paste the matching App Secret from Meta → App settings → Basic"} /></div>
          </div>
          <button className="btn-secondary" onClick={saveWaSetup} disabled={waSetupBusy || !waAppId.trim()}>{waSetupBusy ? "Saving..." : "Save Meta app settings"}</button>
          {waSetupSaveResult && <div role={waSetupSaveResult.ok ? "status" : "alert"} className={`rounded-lg border p-3 text-sm ${waSetupSaveResult.ok ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-rose-200 bg-rose-50 text-rose-900"}`}>{waSetupSaveResult.message}</div>}
          {waSetup.verifyToken && <div className="text-sm space-y-2">
            <div><b>Webhook path:</b> <code className="break-all">{waSetup.webhookPath}</code></div>
            <div><label className="label" htmlFor="wa-verify-token">Webhook verify token (copy into Meta)</label><input id="wa-verify-token" className="input font-mono" readOnly value={waSetup.verifyToken} onFocus={e => e.target.select()} /></div>
            <p className="text-xs text-slate-500">Use your public HTTPS API address followed by this path as Meta&apos;s callback URL. localhost is not reachable by Meta. The verify token is not your access token or App Secret.</p>
          </div>}
          <p className="text-xs text-slate-500">Verification works in log mode and makes read-only Meta API checks. It does not send messages, enable auto-replies, or change the server&apos;s sending mode.</p>
          </>}
        </div>
        <div className="grid xl:grid-cols-3 gap-6">
          <div className="space-y-3 xl:col-span-2 min-w-0">
            <div className="grid grid-cols-1 gap-4">
              <div><label className="label" htmlFor="wa-phone-id">Phone Number ID <span className="text-red-500">*</span></label><input id="wa-phone-id" className="input w-full min-w-0 h-12 font-mono" inputMode="numeric" value={newWa.phoneNumberId} onChange={e => setNewWa({ ...newWa, phoneNumberId: e.target.value })} placeholder="From Meta WhatsApp settings" /></div>
              <div><label className="label" htmlFor="wa-waba-id">WABA ID (optional)</label><input id="wa-waba-id" className="input w-full min-w-0 h-12 font-mono" inputMode="numeric" value={newWa.wabaId} onChange={e => setNewWa({ ...newWa, wabaId: e.target.value })} placeholder="Numeric WhatsApp Business Account ID, or leave blank" /></div>
              <div><label className="label" htmlFor="wa-display-phone">Display phone (optional)</label><input id="wa-display-phone" className="input w-full min-w-0 h-12" value={newWa.displayPhone} onChange={e => setNewWa({ ...newWa, displayPhone: e.target.value })} placeholder="e.g. +1 555 0100" /></div>
              <div><label className="label" htmlFor="wa-access-token">Access token <span className="text-red-500">*</span></label><div className="flex gap-2"><input id="wa-access-token" className="input w-full min-w-0 flex-1 h-12 font-mono" type={showWaToken ? "text" : "password"} value={newWa.accessToken} onChange={e => setNewWa({ ...newWa, accessToken: e.target.value })} placeholder="Paste the full Meta access token" /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowWaToken(v => !v)}>{showWaToken ? "Hide" : "Show"}</button></div></div>
            </div>
            <p className="text-xs text-slate-500">Find these in Meta Business Suite / WhatsApp Manager. Access tokens are stored securely. Live inbound/outbound messaging requires a verified webhook and correct backend credentials/environment configuration.</p>
            <button className="btn-primary" onClick={connectWhatsapp}>Connect WhatsApp</button>
          </div>
          <div className="border rounded-xl p-4 bg-slate-50/60 space-y-2">
            <div className="font-medium text-sm">Setup checklist (for live WhatsApp)</div>
            <ol className="text-sm text-slate-700 space-y-1 list-decimal pl-5">
              <li><b>Connect and verify:</b> save Meta app settings above, add Phone Number ID and access token, then click Verify connection below. WABA is optional.</li>
              <li><b>Configure webhook:</b> point Meta webhooks to this server&apos;s WhatsApp webhook endpoint and verify it with the configured token.</li>
              <li><b>Test inbound:</b> send a message from a customer WhatsApp number and confirm it appears in <a href="/inbox" className="text-teal-700 underline">Inbox</a>.</li>
              <li><b>Reply safely:</b> within 24 hours you can reply freely (subject to consent/rules); outside the window use an <b>approved template</b>.</li>
              <li><b>Check delivery:</b> message states (queued/sent/delivered/read/failed) are shown in the Inbox thread.</li>
            </ol>
            <div className="text-xs text-slate-500">If messages don&apos;t arrive or fail to send, verify credentials, webhook subscription/verification, account status, template approval, and that the backend is running in live mode with required Meta app settings.</div>
          </div>
        </div>
        <div className="overflow-auto border rounded-xl bg-white">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Phone / ID</th><th>WABA</th><th>Status</th><th>Verified</th><th></th></tr></thead><tbody>
            {waAccounts.map((a: any) => (
              <tr key={a.id} className="border-t">
                <td className="p-3"><div className="font-medium">{a.displayPhone || "-"}</div><div className="text-xs font-mono text-slate-500">{a.phoneNumberId}</div></td>
                <td className="font-mono text-xs">{a.wabaId || "-"}</td>
                <td><span className={`badge ${a.status === 'active' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-700'}`}>{a.status || "unknown"}</span></td>
                <td><span className={`badge ${a.verified ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{a.verified ? "Verified by Meta" : "Not verified yet"}</span><div className="text-[11px] text-slate-500 mt-1">{a.verified ? "Credentials checked. Live delivery still needs a public webhook and enabled sending." : "Use Verify connection to check credentials without sending a message."}</div></td>
                <td className="space-y-2 p-2 min-w-[260px] max-w-md">
                  <div className="flex flex-wrap gap-2">
                    <button className="btn-secondary text-xs" disabled={waVerifyBusy !== null} onClick={() => verifyWhatsapp(a.id)}>{waVerifyBusy === a.id ? "Verifying..." : "Verify connection"}</button>
                    <button className="btn-secondary text-xs" disabled={waTraceBusy !== null} onClick={() => traceWhatsapp(a.id)}>{waTraceBusy === a.id ? "Tracing..." : "Trace delivery & capture"}</button>
                  </div>
                  {waVerifyBusy === a.id && <p role="status" className="text-xs text-slate-600">Checking credentials with Meta. No message will be sent.</p>}
                  {waTraceBusy === a.id && <p role="status" className="text-xs text-slate-600">Running read-only checks (webhook events, NEXUS capture, Meta subscriptions). No messages are sent.</p>}
                  {waVerifyResults[a.id] && <div role={waVerifyResults[a.id].ok ? "status" : "alert"} className={`rounded-lg border p-2 text-xs whitespace-normal break-words ${waVerifyResults[a.id].ok ? "bg-emerald-50 border-emerald-200 text-emerald-900" : "bg-rose-50 border-rose-200 text-rose-900"}`}>
                    <b>{waVerifyResults[a.id].ok ? "Verification successful" : "Verification failed"}</b>
                    <p className="mt-1">{waVerifyResults[a.id].message}</p>
                    {!waVerifyResults[a.id].ok && <button className="mt-2 font-medium underline" onClick={() => { document.getElementById("whatsapp-meta-setup")?.scrollIntoView({ behavior: "smooth", block: "center" }); document.getElementById("wa-app-id")?.focus({ preventScroll: true }); }}>Open Meta app setup</button>}
                  </div>}
                  {waTraces[a.id]?.error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-2 text-xs text-rose-900"><b>Trace failed</b><p className="mt-1">{waTraces[a.id].error}</p></div>}
                  {waTraces[a.id] && !waTraces[a.id].error && <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs space-y-2 whitespace-normal break-words">
                    <div className="font-medium">Delivery & capture trace</div>
                    <div className="text-slate-700">Mode: <b>{waTraces[a.id].sendMode}</b> • Webhook events (this number): <b>{waTraces[a.id].webhook?.eventsForPhoneNumber?.total ?? 0}</b> • Inbound captured: <b>{waTraces[a.id].capture?.inboundMessages?.total ?? 0}</b> • Outbound recorded: <b>{waTraces[a.id].capture?.outboundMessages?.total ?? 0}</b></div>
                    <div className="space-y-1">
                      {(waTraces[a.id].findings || []).map((f: any, i: number) => (
                        <div key={i} className={`rounded border p-2 ${f.level === 'error' ? 'bg-rose-50 border-rose-200 text-rose-900' : f.level === 'warn' ? 'bg-amber-50 border-amber-200 text-amber-900' : f.level === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-white border-slate-200 text-slate-800'}`}>
                          <div className="font-medium">{f.title}</div>
                          <div className="mt-0.5">{f.detail}</div>
                        </div>
                      ))}
                    </div>
                    <details className="text-slate-600">
                      <summary className="cursor-pointer font-medium">Technical details</summary>
                      <div className="mt-1 space-y-1">
                        <div>Expected webhook path: <code className="break-all">{waTraces[a.id].webhook?.expectedPath}</code></div>
                        <div>Latest webhook: {waTraces[a.id].webhook?.eventsForPhoneNumber?.latestReceivedAt || "none"}</div>
                        <div>Latest inbound: {waTraces[a.id].capture?.inboundMessages?.latestAt || "none"}</div>
                        <div>Latest outbound: {waTraces[a.id].capture?.outboundMessages?.latestAt || "none"}</div>
                      </div>
                    </details>
                  </div>}
                  <button className="block text-xs text-red-600 hover:underline" onClick={() => removeWhatsapp(a.id)}>Remove</button>
                </td>
              </tr>
            ))}
            {waAccounts.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-500">No WhatsApp accounts connected yet. Add one above to see inbound conversations in the Inbox.</td></tr>}
          </tbody></table>
        </div>

        <div className="grid lg:grid-cols-2 gap-4 pt-2">
          <div className="border rounded-xl p-4 bg-white space-y-3">
            <div className="flex items-center justify-between gap-2"><h3 className="font-medium">Health & troubleshooting</h3><button className="text-sm text-teal-700 hover:underline" onClick={refreshWaMeta}>Refresh</button></div>
            <p className="text-xs text-slate-500">Non-sensitive diagnostics to help verify your WhatsApp setup (no tokens/secrets shown).</p>
            {waHealth ? (
              <div className="text-sm space-y-2">
                <div className="flex flex-wrap gap-2">
                  <span className={`badge ${waHealth.sendMode === 'live' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>Mode: {waHealth.sendMode}</span>
                  <span className="badge bg-slate-100 text-slate-700">Accounts: {waHealth.accounts?.total ?? 0} (active {waHealth.accounts?.active ?? 0}, verified {waHealth.accounts?.verified ?? 0})</span>
                  <span className="badge bg-slate-100 text-slate-700">Window: {waHealth.serviceWindowHours ?? 24}h</span>
                </div>
                <div className="text-xs text-slate-700"><b>Webhook config (server):</b> verify token {waHealth.webhook?.verifyTokenConfigured ? 'configured' : 'not configured'}, app secret {waHealth.webhook?.appSecretConfigured ? 'configured' : 'not configured'}, app ID {waHealth.webhook?.appIdConfigured ? 'configured' : 'not configured'} · expected path <code className="bg-slate-100 px-1 rounded">{waHealth.webhook?.expectedPath || '/webhooks/whatsapp'}</code></div>
                <ul className="text-xs text-slate-600 list-disc pl-5 space-y-1">{(waHealth.notes || []).map((n: string, i: number) => <li key={i}>{n}</li>)}</ul>
              </div>
            ) : <div className="text-sm text-slate-500">Health info unavailable. Ensure you have permission to manage WhatsApp and the API is reachable.</div>}
          </div>

          <div className="border rounded-xl p-4 bg-white space-y-3">
            <h3 className="font-medium">Saved templates (for Inbox)</h3>
            <p className="text-xs text-slate-500">Save approved WhatsApp template names/languages so operators can select them quickly in the Inbox. Template approval and delivery are managed in Meta/WhatsApp; this list is a managed reference.</p>
            {waTplMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-xs px-3 py-2 border border-emerald-200">{waTplMsg}</div>}
            {waTplErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-xs px-3 py-2 border border-rose-200">{waTplErr}</div>}
            <div className="grid sm:grid-cols-2 gap-2">
              <input className="input" placeholder="Template name (e.g. order_update)" value={newTpl.name} onChange={e => setNewTpl({ ...newTpl, name: e.target.value })} />
              <input className="input" placeholder="Language (e.g. en_US)" value={newTpl.languageCode} onChange={e => setNewTpl({ ...newTpl, languageCode: e.target.value })} />
              <select className="input" value={newTpl.status} onChange={e => setNewTpl({ ...newTpl, status: e.target.value })}><option value="unknown">Status: unknown</option><option value="approved">Approved</option><option value="pending">Pending</option><option value="rejected">Rejected</option></select>
              <input className="input" placeholder="Category (optional)" value={newTpl.category} onChange={e => setNewTpl({ ...newTpl, category: e.target.value })} />
              <input className="input sm:col-span-2" placeholder="Body preview / description (optional)" value={newTpl.bodyPreview} onChange={e => setNewTpl({ ...newTpl, bodyPreview: e.target.value })} />
              <input className="input sm:col-span-2" placeholder="Notes (optional, e.g. variables/components)" value={newTpl.notes} onChange={e => setNewTpl({ ...newTpl, notes: e.target.value })} />
            </div>
            <button className="btn-secondary" onClick={saveWaTemplate} disabled={savingTpl}>{savingTpl ? "Saving..." : "Save template"}</button>
            <div className="max-h-56 overflow-auto border rounded-lg">
              <table className="w-full text-xs"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Name</th><th>Lang</th><th>Status</th><th></th></tr></thead><tbody>
                {waTemplates.map((t: any) => (<tr key={t.id} className="border-t"><td className="p-2 font-medium">{t.name}<div className="text-slate-500 font-normal">{t.bodyPreview || t.notes || ""}</div></td><td>{t.languageCode}</td><td><span className={`badge ${t.status === 'approved' ? 'bg-emerald-100 text-emerald-700' : t.status === 'rejected' ? 'bg-rose-100 text-rose-700' : t.status === 'pending' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-700'}`}>{t.status}</span></td><td><button className="text-red-600 hover:underline" onClick={() => deleteWaTemplate(t.id)}>Remove</button></td></tr>))}
                {waTemplates.length === 0 && <tr><td colSpan={4} className="p-3 text-slate-500">No saved templates yet. Add approved template names to make sending from Inbox easier.</td></tr>}
              </tbody></table>
            </div>
          </div>
        </div>
      </section>

      {/* Advanced options - progressive disclosure */}
      <section className="card p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Advanced AI options (optional)</h2>
            <p className="text-sm text-slate-500 mt-1">For external or specialized AI models (OpenAI, Anthropic, Gemini, Ollama, Runway), per-task routing, and fine-tuning. Not required — the built-in agent works without this.</p>
          </div>
          <button className="btn-secondary shrink-0" onClick={() => setShowAdvancedAi(v => !v)}>{showAdvancedAi ? "Hide advanced" : "Show advanced"}</button>
        </div>
        {showAdvancedAi && (
          <div className="space-y-6 pt-2">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3"><div><h3 className="font-medium">AI agent & model API</h3><p className="text-sm text-slate-500 mt-1">Connect provider APIs for replies/assist. These are provider API credentials (usage-billed), not ChatGPT/Claude subscription sign-ins.</p></div><span className={`badge ${ai?.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-700'}`}>{ai?.enabled ? 'Enabled' : 'Disabled'}</span></div>
              {aiMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{aiMsg}</div>}
              {aiErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{aiErr}</div>}
              {ai && (<>
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="flex items-center gap-3 p-3 border rounded-xl"><input type="checkbox" checked={!!ai.enabled} onChange={e => setAi({ ...ai, enabled: e.target.checked })} /><div><div className="font-medium">Enable AI agent</div><div className="text-xs text-slate-500">Allow the agent to assist/respond.</div></div></label>
                  <label className="flex items-center gap-3 p-3 border rounded-xl"><input type="checkbox" checked={!!ai.autoReply} onChange={e => setAi({ ...ai, autoReply: e.target.checked })} /><div><div className="font-medium">Auto-reply</div><div className="text-xs text-slate-500">Automatically reply when safe/confident.</div></div></label>
                  <div><label className="label">Provider</label><select className="input" value={ai.provider || "fallback"} onChange={e => setAi({ ...ai, provider: e.target.value })}><option value="fallback">Fallback (built-in, no external AI)</option><option value="openai">OpenAI API</option><option value="anthropic">Anthropic API</option><option value="gemini">Gemini API</option><option value="ollama">Ollama (self-hosted / server-reachable)</option></select></div>
                  <div><label className="label">Model</label><input className="input" value={ai.model || ""} onChange={e => setAi({ ...ai, model: e.target.value })} placeholder="e.g. gpt-4o-mini, claude-sonnet, gemini-1.5-flash, llama3.1" /></div>
                  <div className="sm:col-span-2"><label className="label">Base URL (optional)</label><input className="input" value={ai.baseUrl || ""} onChange={e => setAi({ ...ai, baseUrl: e.target.value })} placeholder="Custom endpoint (e.g. http://localhost:11434 for Ollama)" /></div>
                  <div className="sm:col-span-2"><label className="label">API key (write-only, encrypted)</label>
                    <div className="flex gap-2"><input className="input" type={showKey ? "text" : "password"} value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} placeholder={ai.hasApiKey ? "Key saved — enter a new key to replace" : "Enter provider API key (not needed for fallback/Ollama)"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowKey(v => !v)}>{showKey ? "Hide" : "Show"}</button></div>
                    <div className="flex items-center gap-3 mt-2 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={clearApiKey} onChange={e => setClearApiKey(e.target.checked)} /> Clear saved key</label><span className="text-xs text-slate-500">{ai.hasApiKey ? "A key is currently saved." : "No key saved."}</span></div>
                    {providerKeyLinks[ai.provider] && <a className="inline-block mt-2 text-sm font-medium text-teal-700 hover:underline" href={providerKeyLinks[ai.provider].href} target="_blank" rel="noreferrer">Get {providerKeyLinks[ai.provider].label} ↗</a>}
                  </div>
                  <div><label className="label">Temperature</label><input className="input" type="number" step="0.1" min="0" max="2" value={ai.temperature ?? 0.7} onChange={e => setAi({ ...ai, temperature: Number(e.target.value) })} /></div>
                  <div><label className="label">Handoff threshold</label><input className="input" type="number" min="0" max="100" value={ai.handoffThreshold ?? 40} onChange={e => setAi({ ...ai, handoffThreshold: Number(e.target.value) })} /></div>
                  <div className="sm:col-span-2"><label className="label">System prompt (advanced)</label><textarea className="input min-h-[90px]" value={ai.systemPrompt || ""} onChange={e => setAi({ ...ai, systemPrompt: e.target.value })} placeholder="Instructions for how the AI agent should behave…" /></div>
                  <div className="sm:col-span-2"><label className="label">Business knowledge (advanced)</label><textarea className="input min-h-[90px]" value={ai.knowledge || ""} onChange={e => setAi({ ...ai, knowledge: e.target.value })} placeholder="Products, services, policies, FAQs the agent can use…" /></div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1"><button className="btn-primary" onClick={saveAi} disabled={savingAi}>{savingAi ? "Saving…" : "Save advanced AI config"}</button></div>
              </>)}
            </div>

            <div className="space-y-4 border-t pt-4">
              <div><h3 className="font-medium">Provider routing per capability (optional)</h3><p className="text-sm text-slate-500 mt-1">Use different providers/models for chat, copy, images, and video. Only needed if you want to mix models.</p></div>
              {capMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{capMsg}</div>}
              {capErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{capErr}</div>}
              <div className="grid lg:grid-cols-2 gap-4">
                {([
                  { key: "chat", label: "Chat, inbox agent & assist", desc: "Replies, qualification, handoff decisions, and inbox copilot.", providers: [["fallback","Fallback (built-in)"],["ollama","Ollama (local)"],["openai","OpenAI API"],["anthropic","Anthropic API"],["gemini","Gemini API"]] },
                  { key: "content_text", label: "Content & ad copy", desc: "Campaign copy, hooks, CTAs, and text variants.", providers: [["fallback","Fallback (templates)"],["ollama","Ollama (local)"],["openai","OpenAI API"],["anthropic","Anthropic API"],["gemini","Gemini API"]] },
                  { key: "image", label: "Image generation", desc: "Ad creatives and visuals.", providers: [["openai_compatible","OpenAI / OpenAI-compatible"],["runway","Runway"]] },
                  { key: "video", label: "Video generation", desc: "Short ad videos/reels.", providers: [["runway","Runway"],["openai_compatible","OpenAI-compatible video endpoint"]] },
                ] as const).map((cap) => {
                  const v = capEdits[cap.key] || { provider: "", model: "", baseUrl: "", enabled: false, apiKey: "", clearApiKey: false, hasApiKey: false };
                  const keyLink = providerKeyLinks[v.provider];
                  return (
                    <div key={cap.key} className="border rounded-xl p-4 space-y-3 bg-white">
                      <div className="flex items-start justify-between gap-2"><div><div className="font-medium">{cap.label}</div><div className="text-xs text-slate-500 mt-0.5">{cap.desc}</div></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!v.enabled} onChange={e => setCap(cap.key, { enabled: e.target.checked })} /> Enabled</label></div>
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div><label className="label">Provider</label><select className="input" value={v.provider || ""} onChange={e => setCap(cap.key, { provider: e.target.value })}>{cap.providers.map(p => <option key={p[0]} value={p[0]}>{p[1]}</option>)}</select></div>
                        <div><label className="label">Model</label><input className="input" value={v.model || ""} onChange={e => setCap(cap.key, { model: e.target.value })} placeholder={cap.key==="video"?"e.g. gen4_turbo":cap.key==="image"?"e.g. gpt-image-1":"e.g. gpt-4o-mini, llama3.1"} /></div>
                        <div className="sm:col-span-2"><label className="label">Base URL (optional)</label><input className="input" value={v.baseUrl || ""} onChange={e => setCap(cap.key, { baseUrl: e.target.value })} placeholder={cap.key==="chat"||cap.key==="content_text"?"http://localhost:11434 or provider API base":"Provider endpoint"} /></div>
                        <div className="sm:col-span-2"><label className="label">API key (write-only, encrypted)</label>
                          <div className="flex gap-2"><input className="input" type={showCapKeys[cap.key] ? "text" : "password"} value={v.apiKey || ""} onChange={e => setCap(cap.key, { apiKey: e.target.value })} placeholder={v.hasApiKey ? "Key saved — enter new key to replace" : "Enter API key / token (if required)"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowCapKeys(s => ({ ...s, [cap.key]: !s[cap.key] }))}>{showCapKeys[cap.key] ? "Hide" : "Show"}</button></div>
                          <div className="flex items-center gap-3 mt-2 text-xs"><label className="flex items-center gap-2"><input type="checkbox" checked={!!v.clearApiKey} onChange={e => setCap(cap.key, { clearApiKey: e.target.checked })} /> Clear saved key</label><span className="text-slate-500">{v.hasApiKey ? "Key configured." : "No key saved."}{v.source ? ` · source: ${v.source}` : ""}</span></div>
                          {keyLink && <a className="inline-block mt-1 text-sm font-medium text-teal-700 hover:underline" href={keyLink.href} target="_blank" rel="noreferrer">Get {keyLink.label} ↗</a>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-2 items-center"><button className="btn-primary" onClick={saveCapabilities} disabled={savingCaps}>{savingCaps ? "Saving…" : "Save provider routing"}</button></div>
            </div>
          </div>
        )}
      </section>

      <section className="card p-5 space-y-4">
        <div><h2 className="font-semibold">Other channels (optional)</h2><p className="text-sm text-slate-500 mt-1">Register other channel/account IDs (Messenger, Instagram, Facebook, etc.). Live messaging requires provider credentials/webhooks configured on the backend.</p></div>
        {chMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{chMsg}</div>}
        {chErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{chErr}</div>}
        <div className="grid sm:grid-cols-4 gap-3 items-end">
          <div><label className="label">Channel</label><select className="input" value={newCh.channel} onChange={e => setNewCh({ ...newCh, channel: e.target.value })}><option value="messenger">Messenger</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="whatsapp">WhatsApp (generic)</option><option value="email">Email</option><option value="sms">SMS</option><option value="webchat">Webchat</option></select></div>
          <div><label className="label">Name (optional)</label><input className="input" value={newCh.name} onChange={e => setNewCh({ ...newCh, name: e.target.value })} placeholder="e.g. Main Page" /></div>
          <div><label className="label">External/account ID</label><input className="input" value={newCh.externalId} onChange={e => setNewCh({ ...newCh, externalId: e.target.value })} placeholder="Page ID / handle" /></div>
          <button className="btn-primary" onClick={addChannel}>Save account</button>
        </div>
        <div className="overflow-auto border rounded-xl bg-white">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Channel</th><th>Name</th><th>External ID</th><th>Status</th></tr></thead><tbody>
            {channels.map((c: any) => (<tr key={c.id} className="border-t"><td className="p-3 font-medium">{c.channel}</td><td>{c.name || "—"}</td><td className="font-mono text-xs">{c.externalId || c.external_id || "—"}</td><td><span className="badge bg-slate-100 text-slate-700">{c.status}</span></td></tr>))}
            {channels.length === 0 && <tr><td colSpan={4} className="p-4 text-slate-500">No channel accounts saved yet.</td></tr>}
          </tbody></table>
        </div>
      </section>

      <section className="card p-5 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div><h2 className="font-semibold">Advanced controls & integrations (optional)</h2><p className="text-sm text-slate-500 mt-1">Autonomy policy, mandates, and developer API keys. Safe defaults are already in place.</p></div>
          <button className="btn-secondary shrink-0" onClick={() => setShowAdvancedOps(v => !v)}>{showAdvancedOps ? "Hide" : "Show"}</button>
        </div>
        {showAdvancedOps && (
          <div className="space-y-6 pt-2">
            <div className="space-y-4">
              <h3 className="font-medium">Autonomy controls & mandates</h3>
              {policy ? (<>
                <label className="flex items-center justify-between gap-4 p-3 border rounded-xl"><div><div className="font-medium">Auto-publish/schedule content</div><div className="text-sm text-slate-500">Allow publishing/scheduling without approval (otherwise approval required).</div></div><input type="checkbox" checked={!!policy.autoPublishContent} onChange={e => setPolicy({ ...policy, autoPublishContent: e.target.checked })} /></label>
                <label className="flex items-center justify-between gap-4 p-3 border rounded-xl"><div><div className="font-medium">Auto-send broadcasts</div><div className="text-sm text-slate-500">Allow bulk/broadcast campaigns without approval (high impact).</div></div><input type="checkbox" checked={!!policy.autoSendBroadcasts} onChange={e => setPolicy({ ...policy, autoSendBroadcasts: e.target.checked })} /></label>
                <label className="flex items-center justify-between gap-4 p-3 border rounded-xl"><div><div className="font-medium">Auto-manage ads (within threshold)</div><div className="text-sm text-slate-500">Allow ad actions within spend threshold.</div></div><input type="checkbox" checked={!!policy.autoManageAds} onChange={e => setPolicy({ ...policy, autoManageAds: e.target.checked })} /></label>
                <div><label className="label">Approval spend threshold (cents)</label><input className="input max-w-xs" type="number" value={policy.approvalSpendThresholdCents ?? 0} onChange={e => setPolicy({ ...policy, approvalSpendThresholdCents: Number(e.target.value) })} /></div>
                <div className="pt-1"><button className="btn-primary" onClick={save}>Save policy</button></div>
              </>) : <div className="text-sm text-slate-500">Policy unavailable.</div>}
            </div>
            <div className="space-y-4 border-t pt-4">
              <div><h3 className="font-medium">API keys & integrations (developers)</h3><p className="text-sm text-slate-500 mt-1">Create scoped API keys for external systems. MCP is available at <code>/mcp</code>.</p></div>
              {keyMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{keyMsg}</div>}
              {keyErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{keyErr}</div>}
              {createdSecret && <div className="rounded-lg bg-amber-50 border border-amber-200 p-3"><div className="text-sm font-medium text-amber-900">New API key secret (copy now)</div><code className="block mt-1 text-xs break-all bg-white border rounded p-2">{createdSecret}</code></div>}
              <div className="grid sm:grid-cols-2 gap-3">
                <div><label className="label">Key name</label><input className="input" value={newKey.name} onChange={e => setNewKey({ ...newKey, name: e.target.value })} placeholder="e.g. Integration" /></div>
                <div><label className="label">Scopes</label><div className="flex flex-wrap gap-2">{API_SCOPES.map(s => <label key={s} className={`text-xs px-2 py-1 rounded-lg border cursor-pointer ${newKey.scopes.includes(s) ? "bg-teal-50 border-teal-300 text-teal-800" : "bg-white"}`}><input type="checkbox" className="mr-1" checked={newKey.scopes.includes(s)} onChange={() => toggleScope(s)} />{s}</label>)}</div></div>
              </div>
              <button className="btn-primary" onClick={createApiKey}>Create API key</button>
              <div className="overflow-auto border rounded-xl bg-white">
                <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Name</th><th>Prefix/ID</th><th>Scopes</th><th>Status</th><th></th></tr></thead><tbody>
                  {apiKeys.map((k: any) => (<tr key={k.id} className="border-t"><td className="p-3 font-medium">{k.name}</td><td className="font-mono text-xs">{k.keyPrefix || k.prefix || k.id?.slice(0,8)}</td><td className="text-xs text-slate-600">{Array.isArray(k.scopes) ? k.scopes.join(", ") : "—"}</td><td><span className={`badge ${k.revokedAt ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"}`}>{k.revokedAt ? "Revoked" : "Active"}</span></td><td>{!k.revokedAt && <button className="text-xs text-red-600 hover:underline" onClick={() => revokeApiKey(k.id)}>Revoke</button>}</td></tr>))}
                  {apiKeys.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-500">No API keys yet.</td></tr>}
                </tbody></table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
