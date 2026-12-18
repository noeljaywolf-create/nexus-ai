"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Alert, LoadingState } from "@/components/ui";

function getErrorMessage(e: unknown, fallback: string): string {
  if (e instanceof TypeError && e.message === "Failed to fetch") return "Cannot reach the NEXUS API. Check the server connection and try again.";
  if (e instanceof Error && e.message) return e.message;
  if (e && typeof e === "object") {
    const rec = e as Record<string, unknown>;
    if (typeof rec.message === "string" && rec.message) return rec.message;
  }
  return fallback;
}

function getApiErrorMessage(e: unknown, fallback: string): string {
  if (e && typeof e === "object") {
    const rec = e as Record<string, unknown>;
    const data = rec.data;
    if (data && typeof data === "object") {
      const d = data as Record<string, unknown>;
      if (typeof d.error === "string" && d.error) return d.error;
    }
  }
  return getErrorMessage(e, fallback);
}

type JsonRecord = Record<string, unknown>;
const asRec = (v: unknown): JsonRecord => (v && typeof v === 'object' && !Array.isArray(v) ? v as JsonRecord : {});
const asArr = (v: unknown): JsonRecord[] => Array.isArray(v) ? v as JsonRecord[] : [];
const asStr = (v: unknown, d = ''): string => typeof v === 'string' ? v : (v == null ? d : String(v));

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
  const [policy, setPolicy] = useState<JsonRecord | null>(null);
  const [ai, setAi] = useState<JsonRecord | null>(null);
  const [channels, setChannels] = useState<JsonRecord[]>([]);
  const [waAccounts, setWaAccounts] = useState<JsonRecord[]>([]);
  const [apiKeys, setApiKeys] = useState<JsonRecord[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [aiMsg, setAiMsg] = useState<string | null>(null);
  const [aiErr, setAiErr] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [clearApiKey, setClearApiKey] = useState(false);
  const [testText, setTestText] = useState("Hi, I need help with your services.");
  const [testResult, setTestResult] = useState<JsonRecord | null>(null);
  const [testing, setTesting] = useState(false);
  const [savingAi, setSavingAi] = useState(false);
  const [capEdits, setCapEdits] = useState<Record<string, JsonRecord>>({});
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
  const [waSetup, setWaSetup] = useState<JsonRecord | null>(null);
  const [waSetupError, setWaSetupError] = useState<string | null>(null);
  const [waSetupLoading, setWaSetupLoading] = useState(true);
  const [waEsConfig, setWaEsConfig] = useState<JsonRecord | null>(null);
  const [waEsBusy, setWaEsBusy] = useState(false);
  const [waControls, setWaControls] = useState<{sendMode: 'log' | 'live'; receiveEnabled: boolean} | null>(null);
  const [waPlatformLiveAvailable, setWaPlatformLiveAvailable] = useState(false);
  const [waControlsBusy, setWaControlsBusy] = useState(false);
  const [waControlsFeedback, setWaControlsFeedback] = useState<{ message: string; variant: "success" | "error" } | null>(null);
  const [waAppId, setWaAppId] = useState("");
  const [waAppSecret, setWaAppSecret] = useState("");
  const [waSetupBusy, setWaSetupBusy] = useState(false);
  const [waSetupSaveResult, setWaSetupSaveResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [waVerifyBusy, setWaVerifyBusy] = useState<string | null>(null);
  const [waVerifyResults, setWaVerifyResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [waTraceBusy, setWaTraceBusy] = useState<string | null>(null);
  const [waTraces, setWaTraces] = useState<Record<string, JsonRecord>>({});
  const [showWaToken, setShowWaToken] = useState(false);
  const [newKey, setNewKey] = useState({ name: "", scopes: ["campaigns:read", "conversations:read"] as string[] });
  // Simple setup (non-technical)
  const [profile, setProfile] = useState<SimpleProfile>({ about: "", hours: "", policies: "", preset: "general" });
  const [businessOpen, setBusinessOpen] = useState(true);
  const [simpleMsg, setSimpleMsg] = useState<string | null>(null);
  const [simpleErr, setSimpleErr] = useState<string | null>(null);
  const [savingSimple, setSavingSimple] = useState(false);
  const [localAi, setLocalAi] = useState<JsonRecord | null>(null);
  const [localModel, setLocalModel] = useState("");
  const [checkingLocal, setCheckingLocal] = useState(false);
  const [showAdvancedAi, setShowAdvancedAi] = useState(false);
  const [showAdvancedOps, setShowAdvancedOps] = useState(false);
  const [waHealth, setWaHealth] = useState<JsonRecord | null>(null);
  const [waTemplates, setWaTemplates] = useState<JsonRecord[]>([]);
  const [waTplMsg, setWaTplMsg] = useState<string | null>(null);
  const [waTplErr, setWaTplErr] = useState<string | null>(null);
  const [newTpl, setNewTpl] = useState({ name: "", languageCode: "en_US", status: "unknown", category: "", bodyPreview: "", notes: "" });
  const [savingTpl, setSavingTpl] = useState(false);
  const [loadWarnings, setLoadWarnings] = useState<string[]>([]);
  const [loadFailures, setLoadFailures] = useState<Record<string, string>>({});
  const [waEsConfigError, setWaEsConfigError] = useState<string | null>(null);
  const [aiLoaded, setAiLoaded] = useState(false);
  const [policyLoaded, setPolicyLoaded] = useState(false);
  const [catalogue, setCatalogue] = useState<JsonRecord[]>([]);
  const [catalogueDefaultId, setCatalogueDefaultId] = useState("");
  const [savedAi, setSavedAi] = useState<JsonRecord | null>(null);
  const [providerTestedOk, setProviderTestedOk] = useState(false);
  const [savingProvider, setSavingProvider] = useState(false);
  const [usageSummary, setUsageSummary] = useState<JsonRecord | null>(null);

  const loadWaSetup = async () => {
    setWaSetupLoading(true); setWaSetupError(null);
    try {
      const r = await api<JsonRecord>("/whatsapp/setup", { signal: AbortSignal.timeout(15_000) });
      const setup = asRec(r.setup); setWaSetup(setup); setWaAppId(asStr(setup.appId));
    } catch (e: unknown) {
      setWaSetup(null);
      setWaSetupError(getErrorMessage(e, "Could not load Meta app setup. Check your API connection and workspace permissions."));
    } finally { setWaSetupLoading(false); }
  };

  const loadWaControls = async () => {
    try { const r = await api<JsonRecord>('/whatsapp/controls'); setWaControls(r.controls as {sendMode:'log'|'live';receiveEnabled:boolean} | null); setWaPlatformLiveAvailable(r.platformLiveAvailable === true); }
    catch (e: unknown) { setWaControlsFeedback({ message: getErrorMessage(e, 'Could not load sending/receiving controls'), variant: "error" }); }
  };
  useEffect(() => { void loadWaControls(); }, []);
  const changeWaControls = async (next: {sendMode: 'log' | 'live'; receiveEnabled: boolean}) => {
    if (next.sendMode === 'live' && waControls?.sendMode !== 'live' && !window.confirm('Enable real WhatsApp sending for this workspace? New manual replies and enabled AI auto-replies will be sent to Meta. Meta limits and charges may apply. Old simulated replies will not be replayed.')) return;
    setWaControlsBusy(true); setWaControlsFeedback(null);
    try {
      const r = await api<JsonRecord>('/whatsapp/controls', {method:'PUT', body:JSON.stringify(next), signal:AbortSignal.timeout(15000)});
      setWaControls(r.controls as {sendMode:'log'|'live';receiveEnabled:boolean} | null); setWaPlatformLiveAvailable(r.platformLiveAvailable === true); setWaControlsFeedback({ message: 'WhatsApp controls saved.', variant: "success" }); setWaTraces({});
    } catch (e: unknown) { setWaControlsFeedback({ message: getErrorMessage(e, 'Could not save controls'), variant: "error" }); }
    finally { setWaControlsBusy(false); }
  };

  const applyAiConfig = (cfg: JsonRecord) => {
    setAi(cfg); setSavedAi(cfg); setProviderTestedOk(false); setApiKeyInput(""); setClearApiKey(false);
  };

  const load = async () => {
    const warnings: string[] = [];
    const failures: Record<string, string> = {};
    const warn = (key: string, label: string, e: unknown) => {
      const message = getErrorMessage(e, `Failed to load ${label}`);
      warnings.push(`${label}: ${message}`);
      failures[key] = message;
    };
    try {
      const r = await api<JsonRecord>("/automation/policy");
      const pol = (asRec(r.policy) && Object.keys(asRec(r.policy)).length ? asRec(r.policy) : r);
      if (!pol || !Object.keys(pol).length) throw new Error("Automation policy returned empty configuration.");
      setPolicy(pol); setPolicyLoaded(true);
    } catch (e: unknown) { warn("policy", "Automation policy", e); setPolicy(null); setPolicyLoaded(false); }
    try {
      const r = await api<JsonRecord>("/ai/config"); const cfg = (asRec(r.config) && Object.keys(asRec(r.config)).length ? asRec(r.config) : r);
      if (!cfg || !Object.keys(cfg).length) throw new Error("AI configuration returned empty configuration.");
      applyAiConfig(cfg); setAiLoaded(true); setAiErr(null);
      setProfile((p) => ({ ...splitKnowledge(asStr(cfg.knowledge)), preset: p.preset || "general" }));
      const edits: Record<string, JsonRecord> = {};
      for (const c of asArr(cfg.capabilities)) edits[asStr(c.capability)] = { provider: asStr(c.provider), model: asStr(c.model), baseUrl: asStr(c.baseUrl), enabled: c.enabled !== false, apiKey: "", clearApiKey: false, hasApiKey: !!c.hasApiKey, source: c.source, keyError: c.keyError === true || (typeof c.keyError === "string" && c.keyError.length > 0) };
      setCapEdits(edits);
    } catch (e: unknown) { warn("ai", "AI configuration", e); setAiErr(getErrorMessage(e, "Could not load AI config (check permissions).")); setAi(null); setSavedAi(null); setAiLoaded(false); setCapEdits({}); }
    try {
      const r = await api<JsonRecord>("/ai/provider-catalogue");
      setCatalogue(asArr(r.providers)); setCatalogueDefaultId(asStr(r.defaultProviderId));
    } catch (e: unknown) { warn("catalogue", "AI provider catalogue", e); setCatalogue([]); setCatalogueDefaultId(""); }
    try { const r = await api<JsonRecord>("/ai/usage"); setUsageSummary(asRec(r.usage)); } catch (e: unknown) { warn("usage", "AI usage summary", e); setUsageSummary(null); }
    try { const r = await api<JsonRecord>("/channels/accounts"); { const a = asArr(r.accounts); const i = asArr(r.items); setChannels(a.length ? a : i); } } catch (e: unknown) { warn("channels", "Channel accounts", e); setChannels([]); }
    try { const r = await api<JsonRecord>("/whatsapp/accounts"); setWaAccounts(asArr(r.accounts)); } catch (e: unknown) { warn("waAccounts", "WhatsApp accounts", e); setWaAccounts([]); }
    try { const r = await api<JsonRecord>("/whatsapp/health"); setWaHealth(r); } catch (e: unknown) { warn("waHealth", "WhatsApp health diagnostics", e); setWaHealth(null); }
    try { const r = await api<JsonRecord>("/whatsapp/templates?limit=100"); setWaTemplates(asArr(r.items)); } catch (e: unknown) { warn("waTemplates", "WhatsApp templates", e); setWaTemplates([]); }
    try { const r = await api<JsonRecord>("/api-keys"); { const a = asArr(r.apiKeys); const k = asArr(r.keys); setApiKeys(a.length ? a : k); } } catch (e: unknown) { warn("apiKeys", "API keys", e); setApiKeys([]); }
    setLoadFailures(failures);
    setLoadWarnings(warnings);
    setLoaded(true);
  };
  useEffect(() => { load(); }, []);
  const loadWaEsConfig = async () => {
    setWaEsConfigError(null);
    try { setWaEsConfig(await api<JsonRecord>("/whatsapp/embedded-signup/config", { signal: AbortSignal.timeout(15_000) })); }
    catch (e: unknown) {
      setWaEsConfig(null);
      setWaEsConfigError(getErrorMessage(e, "Could not load Meta connect configuration."));
    }
  };
  useEffect(() => { void loadWaSetup(); void loadWaEsConfig(); }, []);


  const save = async () => {
    if (!policyLoaded || !policy) { setErr("Automation policy could not be loaded. Saving is disabled so default values cannot overwrite your real policy — retry loading settings."); return; }
    setErr(null); setMsg(null);
    try { const r = await api<JsonRecord>("/automation/policy", { method: "PUT", body: JSON.stringify(policy) }); setPolicy(asRec(r.policy) && Object.keys(asRec(r.policy)).length ? asRec(r.policy) : r); setMsg("Automation policy saved"); }
    catch (e: unknown) { setErr(getErrorMessage(e, "An error occurred")); }
  };

  const saveAi = async () => {
    if (!aiLoaded || !ai) { setAiErr("AI configuration could not be loaded. Saving is disabled so default values cannot overwrite your real configuration — retry loading settings."); return; }
    setSavingAi(true); setAiErr(null); setAiMsg(null);
    try {
      const payload: JsonRecord = { ...(ai || {}) };
      const body: JsonRecord = {
         enabled: !!payload.enabled, provider: payload.provider || "fallback",
        model: payload.model ?? null, baseUrl: payload.baseUrl ?? null, systemPrompt: payload.systemPrompt ?? null,
        temperature: payload.temperature ?? 0.7, handoffThreshold: payload.handoffThreshold ?? 40,
        followupEnabled: !!(payload.followupEnabled ?? asRec(payload.followup).enabled),
      };
      if (apiKeyInput.trim()) body.apiKey = apiKeyInput.trim();
      if (clearApiKey) body.clearApiKey = true;
      const r = await api<JsonRecord>("/ai/config", { method: "PUT", body: JSON.stringify(body) });
      applyAiConfig(asRec(r.config) && Object.keys(asRec(r.config)).length ? asRec(r.config) : r);
       setAiMsg("AI configuration saved. If the provider changed, automatic replies are off until you activate them with a successful provider check.");
    } catch (e: unknown) { setAiErr(getErrorMessage(e, "Failed to save AI config")); }
    finally { setSavingAi(false); }
  };

  const saveProvider = async () => {
    if (!aiLoaded || !ai) { setSimpleErr("AI configuration could not be loaded. Saving a provider is disabled until a successful load — retry loading settings."); return; }
    const provider = asStr(ai.provider) || catalogueDefaultId || "fallback";
    const entry = catalogue.find((p) => asStr(p.id) === provider);
    const isOllama = provider === "ollama";
    if (isOllama) {
      const models = asArr(asRec(asRec(localAi).ollama).models).map((m) => asStr(m)).filter(Boolean);
      if (!asRec(asRec(localAi).ollama).available || !models.includes(asStr(ai.model))) {
        setSimpleErr("Ollama is not reachable with a selected installed model on this server. Use “Find installed Ollama models” in the AI panel above, pick a model, then save. No provider change was saved.");
        return;
      }
    }
    setSavingProvider(true); setSimpleErr(null); setSimpleMsg(null);
    try {
      const body: JsonRecord = {
        enabled: true,
        provider,
        model: asStr(ai.model) || asStr(entry?.defaultModel) || null,
        baseUrl: isOllama ? asStr(asRec(asRec(localAi).ollama).baseUrl) : null,
      };
      if (entry && entry.requiresKey === true) {
        if (clearApiKey) body.clearApiKey = true;
        else if (apiKeyInput.trim()) body.apiKey = apiKeyInput.trim();
      }
      const r = await api<JsonRecord>("/ai/config", { method: "PUT", body: JSON.stringify(body) });
      const cfg = (asRec(r.config) && Object.keys(asRec(r.config)).length ? asRec(r.config) : r) as JsonRecord;
      applyAiConfig(cfg);
      setSimpleMsg(cfg.autoReplyReset ? "AI provider saved. Automatic replies were turned OFF because the provider changed — run the test below, then turn them on again." : "AI provider saved. Now run the test below, then turn on automatic replies.");
    } catch (e: unknown) { setSimpleErr(getErrorMessage(e, "Could not save AI provider")); }
    finally { setSavingProvider(false); }
  };

  const [autoReplyBusy, setAutoReplyBusy] = useState(false);
  const changeAutoReply = async (enabled: boolean) => {
    if (!aiLoaded) { setSimpleErr("AI configuration could not be loaded, so auto-reply cannot be changed — retry loading settings."); return; }
    setAutoReplyBusy(true); setAiErr(null); setSimpleErr(null); setAiMsg(null); setSimpleMsg(null);
    try {
      const result = await api<{ message: string }>("/ai/auto-reply", {method:"POST",body:JSON.stringify({enabled})});
      const fresh = await api<{config:JsonRecord}>("/ai/config");
      applyAiConfig(fresh.config); setSimpleMsg(result.message);
    } catch(e:unknown) {setSimpleErr(getErrorMessage(e,"Could not change auto-reply"));}
    finally {setAutoReplyBusy(false);}
  };

  const runTest = async () => {
    if (!aiLoaded) { setSimpleErr("AI configuration could not be loaded, so the test cannot be run against a confirmed configuration — retry loading settings."); return; }
    setTesting(true); setAiErr(null); setSimpleErr(null); setTestResult(null);
    try { const r = await api<JsonRecord>("/ai/test", { method: "POST", body: JSON.stringify({ message: testText }) }); const decision = (asRec(r.decision) && Object.keys(asRec(r.decision)).length ? asRec(r.decision) : r) as JsonRecord; setTestResult(decision); setProviderTestedOk(asStr(decision.source) === "llm" && !!asStr(decision.reply).trim()); }
    catch (e: unknown) { const m = getErrorMessage(e, "Test failed"); setAiErr(m); setSimpleErr(m); }
    finally { setTesting(false); }
  };

  const setCap = (cap: string, patch: JsonRecord) => setCapEdits((prev) => ({ ...prev, [cap]: { ...(prev[cap] || {}), ...patch } }));
  const saveCapabilities = async () => {
    if (!aiLoaded) { setCapErr("AI configuration could not be loaded. Saving provider routing is disabled until a successful load — retry loading settings."); return; }
    setSavingCaps(true); setCapErr(null); setCapMsg(null);
    try {
      const capabilities: Record<string, JsonRecord> = {};
      for (const [cap, v] of Object.entries(capEdits)) {
        if (cap === "chat") continue;
        const vRec = v as JsonRecord; const c: JsonRecord = { provider: (typeof vRec.provider === "string" && vRec.provider) || undefined, model: typeof vRec.model === "string" && vRec.model.trim() ? vRec.model.trim() : null, baseUrl: typeof vRec.baseUrl === "string" && vRec.baseUrl.trim() ? vRec.baseUrl.trim() : null, enabled: !!vRec.enabled };
        if (typeof vRec.apiKey === "string" && vRec.apiKey.trim()) c.apiKey = vRec.apiKey.trim();
        if (vRec.clearApiKey) c.clearApiKey = true;
        capabilities[cap] = c;
      }
      const r = await api<JsonRecord>("/ai/config", { method: "PUT", body: JSON.stringify({ capabilities }) });
      const cfg = (Object.keys(asRec(r.config)).length ? asRec(r.config) : r) as JsonRecord; applyAiConfig(cfg);
      const edits: Record<string, JsonRecord> = {};
      for (const c of asArr(cfg.capabilities)) edits[asStr(c.capability)] = { provider: asStr(c.provider), model: asStr(c.model), baseUrl: asStr(c.baseUrl), enabled: c.enabled !== false, apiKey: "", clearApiKey: false, hasApiKey: !!c.hasApiKey, source: c.source, keyError: c.keyError === true || (typeof c.keyError === "string" && c.keyError.length > 0) };
      setCapEdits(edits); setAiLoaded(true);
      setCapMsg("AI provider routing saved.");
    } catch (e: unknown) { setCapErr(getErrorMessage(e, "Failed to save capabilities")); }
    finally { setSavingCaps(false); }
  };

  const detectLocal = async () => {
    setCheckingLocal(true);
    setSimpleErr(null);
    try {
      const r = await api<JsonRecord>("/ai/local-availability");
      const models = asArr(asRec(asRec(r).ollama).models).map(model => asStr(model)).filter(Boolean);
      setLocalAi(r);
      setLocalModel(current => models.includes(current) ? current : models[0] || "");
    }
    catch (e: unknown) {
      setLocalAi({ ollama: { available: false, baseUrl: null, models: [] } });
      setSimpleErr(getErrorMessage(e, "Could not check for local Ollama on this server."));
    }
    finally { setCheckingLocal(false); }
  };

  const applyPreset = (key: string) => {
    const p = PRESETS[key] || PRESETS.general;
    setProfile({ preset: key, about: p.about, hours: p.hours, policies: p.policies });
  };

  const saveSimple = async () => {
    if (!aiLoaded || !ai) { setSimpleErr("AI configuration could not be loaded. Saving setup is disabled so defaults cannot overwrite your real configuration — retry loading settings."); return; }
    setSimpleErr(null); setSimpleMsg(null); setSavingSimple(true);
    try {
      const knowledge = composeKnowledge(profile);
      const systemPrompt = "You are a helpful, polite customer service assistant for this business. Use the business information provided. Never invent prices, stock, availability, policies, or commitments. If you are unsure, or the customer asks for a person, a refund, makes a complaint, or raises anything sensitive, respond with care and help connect them with a human.";
       const payload: JsonRecord = { knowledge: knowledge || null };
      // Preserve a custom system prompt set in Advanced; only seed the default on a fresh workspace.
      if (!asStr(savedAi?.systemPrompt)) payload.systemPrompt = systemPrompt;
      const r = await api<JsonRecord>("/ai/config", { method: "PUT", body: JSON.stringify(payload) });
      const cfg = (asRec(r.config) && Object.keys(asRec(r.config)).length ? asRec(r.config) : r) as JsonRecord;
      applyAiConfig(cfg);
       setSimpleMsg("Business information saved for draft suggestions. Automatic replies require a working provider and separate activation above.");
      setProfile((p) => ({ ...splitKnowledge(asStr(cfg.knowledge)), preset: p.preset }));
       setBusinessOpen(false);
    } catch (e: unknown) { setSimpleErr(getErrorMessage(e, "Could not save setup")); }
    finally { setSavingSimple(false); }
  };

  const addChannel = async () => {
    setChErr(null); setChMsg(null);
    if (!newCh.externalId.trim()) { setChErr("External/account ID is required."); return; }
    try {
      await api<JsonRecord>("/channels/accounts", { method: "POST", body: JSON.stringify({ channel: newCh.channel, name: newCh.name || undefined, externalId: newCh.externalId.trim(), status: newCh.status }) });
      setChMsg("Channel/account saved.");
      setNewCh({ channel: "whatsapp", name: "", externalId: "", status: "active" });
      const r = await api<JsonRecord>("/channels/accounts"); { const a = asArr(r.accounts); const i = asArr(r.items); setChannels(a.length ? a : i); }
    } catch (e: unknown) { setChErr(getErrorMessage(e, "Failed to connect channel/account")); }
  };

  const refreshWaMeta = async () => {
    const failures: string[] = [];
    try { const h = await api<JsonRecord>("/whatsapp/health"); setWaHealth(h); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to refresh WhatsApp health")); }
    try { const t = await api<JsonRecord>("/whatsapp/templates?limit=100"); setWaTemplates(asArr(t.items)); }
    catch (e: unknown) { failures.push(getErrorMessage(e, "Failed to load WhatsApp templates")); }
    if (failures.length) setWaErr(failures.join(" "));
  };

  const connectWhatsapp = async () => {
    setWaErr(null); setWaMsg(null);
    if (!newWa.phoneNumberId.trim() || !newWa.accessToken.trim()) { setWaErr("Phone Number ID and Access Token are required."); return; }
    try {
      const body: JsonRecord = { phoneNumberId: newWa.phoneNumberId.trim(), accessToken: newWa.accessToken.trim() };
      if (newWa.wabaId.trim()) body.wabaId = newWa.wabaId.trim();
      if (newWa.displayPhone.trim()) body.displayPhone = newWa.displayPhone.trim();
      const r = await api<JsonRecord>("/whatsapp/accounts", { method: "POST", body: JSON.stringify(body) });
      const acct = asRec(r.account);
      const w = await api<JsonRecord>("/whatsapp/accounts"); const reloaded = asArr(w.accounts); setWaAccounts(reloaded);
      const confirmedAcct = reloaded.find((a) => (asStr(acct.id) && String(asRec(a).id) === String(acct.id)) || String(asRec(a).phoneNumberId) === newWa.phoneNumberId.trim());
      if (!confirmedAcct) { setWaErr("WhatsApp account save was not confirmed after reloading accounts. Check WhatsApp setup below and try again — no success was recorded."); return; }
      setWaMsg(`WhatsApp account connected${confirmedAcct.verified ? " and verified" : ""}.`);
      setNewWa({ phoneNumberId: "", wabaId: "", displayPhone: "", accessToken: "" });
      await refreshWaMeta();
    } catch (e: unknown) { setWaErr(getApiErrorMessage(e, "Could not connect WhatsApp account. Check the Phone Number ID and access token.")); }
  };

  const connectWhatsAppMeta = async () => {
    setWaEsBusy(true); setWaErr(null); setWaMsg(null);
    try {
      const cfg = waEsConfig || await api<JsonRecord>("/whatsapp/embedded-signup/config", { signal: AbortSignal.timeout(15_000) });
      setWaEsConfig(cfg);
      if (!cfg?.available || !cfg?.appId || !cfg?.configId) {
        setWaErr("Meta connect is not set up on this server yet. A one-time platform setup is required (Meta app + Embedded Signup config). You can still use manual setup below.");
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const w = window as unknown as { FB?: { init: (args: Record<string, unknown>) => void; login: (cb: (resp: Record<string, unknown>) => void, opts: Record<string, unknown>) => void } };
        if (w.FB) return resolve();
        const id = "facebook-jssdk";
        if (document.getElementById(id)) { const t = setInterval(() => { if (w.FB) { clearInterval(t); resolve(); } }, 100); setTimeout(() => { clearInterval(t); reject(new Error("Facebook SDK did not load.")); }, 10000); return; }
        (w as unknown as { fbAsyncInit: () => void }).fbAsyncInit = function () { w.FB!.init({ appId: asStr(cfg.appId), cookie: false, xfbml: false, version: asStr(cfg.graphApiVersion, "v22.0") }); resolve(); };
        const js = document.createElement("script"); js.id = id; js.async = true; js.defer = true; js.src = "https://connect.facebook.net/en_US/sdk.js";
        js.onerror = () => reject(new Error("Could not load Facebook SDK."));
        document.body.appendChild(js);
      });
      const w = window as unknown as { FB?: { init: (args: Record<string, unknown>) => void; login: (cb: (resp: Record<string, unknown>) => void, opts: Record<string, unknown>) => void } };
      let sessionInfo: JsonRecord | null = null;
      const onMessage = (event: MessageEvent) => {
        if (!["https://www.facebook.com", "https://web.facebook.com"].includes(event.origin)) return;
        try {
          const data = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
          if (data?.type === "WA_EMBEDDED_SIGNUP" && (data?.event === "FINISH" || data?.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING")) {
            sessionInfo = data.data || {};
          }
        } catch (e: unknown) {
          const raw = typeof event.data === "string" ? event.data : "";
          if (raw.includes("WA_EMBEDDED_SIGNUP")) {
            console.warn("[settings] Could not parse Meta embedded signup message", e);
            setWaErr("Received a Meta signup message but could not read it. Please try connecting again.");
          } else {
            console.warn("[settings] Ignored unparseable postMessage event", e);
          }
        }
      };
      window.addEventListener("message", onMessage);
      await new Promise<void>((resolve, reject) => {
        w.FB!.login((response: Record<string, unknown>) => {
          (async () => {
            try {
              const code = (response?.authResponse as JsonRecord | undefined)?.code;
              if (!code) { reject(new Error(response?.status === "unknown" ? "Meta sign-in was cancelled." : "Meta sign-in did not return a code. Please try again.")); return; }
              // Wait briefly for WA_EMBEDDED_SIGNUP message event.
              for (let i = 0; i < 20 && !(sessionInfo as JsonRecord | null)?.phone_number_id; i++) await new Promise(r => setTimeout(r, 200));
              const wabaId = (sessionInfo as JsonRecord | null)?.waba_id;
              const phoneNumberId = (sessionInfo as JsonRecord | null)?.phone_number_id;
              if (!wabaId || !phoneNumberId) { reject(new Error("Meta connected, but WhatsApp account details were not received. Please try again and complete the WhatsApp setup in the Meta window.")); return; }
              const r = await api<JsonRecord>("/whatsapp/embedded-signup/complete", { method: "POST", signal: AbortSignal.timeout(30_000), body: JSON.stringify({ code, wabaId: String(wabaId), phoneNumberId: String(phoneNumberId) }) });
              const acct = asRec(r.account);
              const subscribeError = asStr(r.subscribeError).trim();
              const registerError = asStr(r.registerError).trim();
              const connectErrors = [
                subscribeError ? `Webhook subscription failed: ${subscribeError}` : "",
                registerError ? `WhatsApp registration failed: ${registerError}` : "",
              ].filter(Boolean).join(" ");
              let reloaded: JsonRecord[] = []; let reloadError = "";
              try { const w = await api<JsonRecord>("/whatsapp/accounts"); reloaded = asArr(w.accounts); setWaAccounts(reloaded); } catch (reloadErr: unknown) { reloadError = getErrorMessage(reloadErr, "Could not reload WhatsApp accounts."); }
              if (connectErrors) throw new Error(`WhatsApp is not fully connected. ${connectErrors} Check Meta/WhatsApp setup below and try connecting again.`);
              if (reloadError) throw new Error(`WhatsApp connection was not confirmed because reloading accounts failed: ${reloadError} Check WhatsApp setup below and try again — no success was recorded.`);
              const acctId = asStr(acct.id);
              const acctDisplayPhone = asStr(acct.display_phone) || asStr(acct.displayPhone);
              const confirmed = reloaded.some((a) => (acctId && String(asRec(a).id) === acctId) || String(asRec(a).phoneNumberId) === String(phoneNumberId) || (acctDisplayPhone && asStr(asRec(a).displayPhone) === acctDisplayPhone));
              if (!confirmed) throw new Error("WhatsApp connection was not confirmed after reloading accounts. Check WhatsApp setup below and try connecting again — no success was recorded.");
              setWaMsg(`WhatsApp connected${acctDisplayPhone ? ` (${acctDisplayPhone})` : ""}. ${r.subscribed ? "Webhook subscription requested." : ""}`.trim());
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
    } catch (e: unknown) {
      setWaErr(getErrorMessage(e, "Could not connect WhatsApp with Meta. Please try again."));
    } finally {
      setWaEsBusy(false);
    }
  };

  const saveWaSetup = async () => {
    setWaSetupBusy(true); setWaErr(null); setWaMsg(null); setWaSetupSaveResult(null);
    try {
      const r = await api<JsonRecord>("/whatsapp/setup", { method: "PUT", signal: AbortSignal.timeout(15_000), body: JSON.stringify({ appId: waAppId.trim(), ...(waAppSecret.trim() ? { appSecret: waAppSecret.trim() } : {}) }) });
      setWaSetup(asRec(r.setup)); setWaAppSecret("");
      setWaSetupError(null); setWaVerifyResults({});
      const w = await api<JsonRecord>("/whatsapp/accounts"); setWaAccounts(asArr(w.accounts));
      const reloadedSetup = await api<JsonRecord>("/whatsapp/setup", { signal: AbortSignal.timeout(15_000) });
      const setupRec = asRec(reloadedSetup.setup); setWaSetup(setupRec);
      if (asStr(setupRec.appId) !== waAppId.trim()) throw new Error("Meta app settings were not confirmed after reloading setup. Check the saved App ID below and try again — no success was recorded.");
      await refreshWaMeta();
      setWaSetupSaveResult({ ok: true, message: "App settings saved. Click Verify connection beside your number below." });
      setWaMsg("Meta app settings saved securely. Click Verify connection next to your saved number. This does not send messages or enable live sending.");
    } catch (e: unknown) {
      const message = (e instanceof Error && e.name === "TimeoutError") ? "Saving timed out. Check the API connection and try again." : getErrorMessage(e, "Could not save Meta app settings");
      setWaMsg(null);
      setWaErr(message); setWaSetupSaveResult({ ok: false, message });
    }
    finally { setWaSetupBusy(false); }
  };

  const verifyWhatsapp = async (id: string) => {
    setWaVerifyBusy(id); setWaErr(null); setWaMsg(null);
    setWaVerifyResults(previous => { const next = { ...previous }; delete next[id]; return next; });
    try {
      const result = await api<JsonRecord>(`/whatsapp/accounts/${id}/verify`, { method: "POST", body: "{}", signal: AbortSignal.timeout(45_000) });
      const verifiedAccount = asRec(result.account);
      if (!verifiedAccount?.verified) throw new Error("The server did not confirm verification. Check Meta app setup and try again.");
      setWaAccounts(previous => previous.map(a => String(a.id) === id ? verifiedAccount : a));
      setWaVerifyResults(previous => ({ ...previous, [id]: { ok: true, message: "Verified by Meta. No message was sent; sending mode is unchanged." } }));
      void refreshWaMeta();
    } catch (e: unknown) {
      const errName = e instanceof Error ? e.name : ""; const errMsg = e instanceof Error ? e.message : ""; const message = ["TimeoutError", "AbortError"].includes(errName) ? "Verification timed out. Check the API connection and try again. No message was sent." : errMsg === "Failed to fetch" ? "Cannot reach the NEXUS API. Check that the backend is running, then try again." : getErrorMessage(e, "Verification failed. Check your App ID, App Secret, Phone Number ID and token.");
      setWaVerifyResults(previous => ({ ...previous, [id]: { ok: false, message } }));
    }
    finally { setWaVerifyBusy(null); }
  };

  const traceWhatsapp = async (id: string) => {
    setWaTraceBusy(id);
    try {
      const result = await api<JsonRecord>(`/whatsapp/accounts/${id}/trace`, { signal: AbortSignal.timeout(60_000) });
      setWaTraces(previous => ({ ...previous, [id]: asRec(result.trace) }));
    } catch (e: unknown) {
      const errName = e instanceof Error ? e.name : ""; const errMsg = e instanceof Error ? e.message : ""; const message = ["TimeoutError", "AbortError"].includes(errName) ? "Trace timed out. The API or Meta checks may be slow/unreachable; try again." : errMsg === "Failed to fetch" ? "Cannot reach the NEXUS API. Check that the backend is running." : getErrorMessage(e, "Trace failed.");
      setWaTraces(previous => ({ ...previous, [id]: { error: message } as JsonRecord }));
    }
    finally { setWaTraceBusy(null); }
  };

  const removeWhatsapp = async (id: string) => {
    setWaErr(null); setWaMsg(null);
    try { await api<JsonRecord>(`/whatsapp/accounts/${id}`, { method: "DELETE" }); setWaMsg("WhatsApp account removed."); const w = await api<JsonRecord>("/whatsapp/accounts"); setWaAccounts(asArr(w.accounts)); await refreshWaMeta(); }
    catch (e: unknown) { setWaErr(getErrorMessage(e, "Failed to remove account")); }
  };

  const saveWaTemplate = async () => {
    setWaTplErr(null); setWaTplMsg(null);
    if (!newTpl.name.trim()) { setWaTplErr("Template name is required (lowercase, numbers, underscores)."); return; }
    setSavingTpl(true);
    try {
      await api<JsonRecord>("/whatsapp/templates", { method: "POST", body: JSON.stringify({ name: newTpl.name.trim(), languageCode: newTpl.languageCode.trim() || "en_US", status: newTpl.status, category: newTpl.category.trim() || null, bodyPreview: newTpl.bodyPreview.trim() || null, notes: newTpl.notes.trim() || null, components: [] }) });
      setWaTplMsg("Template saved. You can select it when sending from the Inbox.");
      setNewTpl({ name: "", languageCode: "en_US", status: "unknown", category: "", bodyPreview: "", notes: "" });
      const t = await api<JsonRecord>("/whatsapp/templates?limit=100"); setWaTemplates(asArr(t.items));
    } catch (e: unknown) { setWaTplErr(getApiErrorMessage(e, "Failed to save template")); }
    finally { setSavingTpl(false); }
  };

  const deleteWaTemplate = async (id: string) => {
    setWaTplErr(null); setWaTplMsg(null);
    try { await api<JsonRecord>(`/whatsapp/templates/${id}`, { method: "DELETE" }); setWaTplMsg("Template removed."); const t = await api<JsonRecord>("/whatsapp/templates?limit=100"); setWaTemplates(asArr(t.items)); }
    catch (e: unknown) { setWaTplErr(getApiErrorMessage(e, "Failed to delete template")); }
  };

  const toggleScope = (s: string) => setNewKey(k => ({ ...k, scopes: k.scopes.includes(s) ? k.scopes.filter(x => x !== s) : [...k.scopes, s] }));
  const createApiKey = async () => {
    setKeyErr(null); setKeyMsg(null); setCreatedSecret(null);
    if (!newKey.name.trim()) { setKeyErr("API key name is required."); return; }
    if (newKey.scopes.length === 0) { setKeyErr("Select at least one scope."); return; }
    try {
      const r = await api<JsonRecord>("/api-keys", { method: "POST", body: JSON.stringify({ name: newKey.name.trim(), scopes: newKey.scopes }) });
      const secret = (asStr(r.secret) || asStr(asRec(r.apiKey).secret) || asStr(r.token) || asStr(r.plaintextKey) || null) as string | null;
      setCreatedSecret(secret);
      const k = await api<JsonRecord>("/api-keys"); { const a = asArr(k.apiKeys); const kk = asArr(k.keys); setApiKeys(a.length ? a : kk); }
      setKeyMsg(secret ? "API key created. Copy the secret now — it will not be shown again." : "API key created, but the server did not return a secret value, so there is no secret to copy here. Ask your administrator or recreate the key if you need the secret value.");
      setNewKey({ name: "", scopes: ["campaigns:read", "conversations:read"] });
    } catch (e: unknown) { setKeyErr(getApiErrorMessage(e, "Failed to create API key")); }
  };
  const revokeApiKey = async (id: string) => {
    setKeyErr(null); setKeyMsg(null);
    try { await api<JsonRecord>(`/api-keys/${id}`, { method: "DELETE" }); setKeyMsg("API key revoked."); const k = await api<JsonRecord>("/api-keys"); { const a = asArr(k.apiKeys); const kk = asArr(k.keys); setApiKeys(a.length ? a : kk); } }
    catch (e: unknown) { setKeyErr(getErrorMessage(e, "Failed to revoke key")); }
  };

  const aiKeyError = ai ? (ai.keyError === true || (typeof ai.keyError === "string" && ai.keyError.length > 0)) : false;
  const waSecretError = waSetup ? (waSetup.secretError === true || (typeof waSetup.secretError === "string" && waSetup.secretError.length > 0)) : false;
  const showSafeDefault = aiLoaded && ai !== null && (!asStr(ai.provider) || asStr(ai.provider) === "fallback") && !ai.autoReply && !aiKeyError;
  const catalogueById = (id: string) => catalogue.find((p) => asStr(p.id) === id);
  const mediaDefaultFor = (entry: JsonRecord | undefined, capKey: string) => asStr(asRec(entry?.mediaDefaults)[capKey]) || asStr(entry?.defaultModel);
  const draftProvider = asStr(ai?.provider) || catalogueDefaultId || "fallback";
  const draftEntry = catalogueById(draftProvider);
  const ollamaModels = asArr(asRec(asRec(localAi).ollama).models).map((m) => asStr(m)).filter(Boolean);
  const ollamaBaseUrl = asStr(asRec(asRec(localAi).ollama).baseUrl);
  const providerDirty = !!(ai && savedAi && (asStr(ai.provider) !== asStr(savedAi.provider) || asStr(ai.model) !== asStr(savedAi.model) || apiKeyInput.trim().length > 0 || clearApiKey));
  const advEntry = catalogueById(asStr(ai?.provider));
  const advModels = asArr(advEntry?.models).map((m) => asStr(m)).filter(Boolean);
  const advCustomBase = !!asStr(ai?.baseUrl) && asStr(ai?.baseUrl) !== asStr(advEntry?.baseUrl);

  if (!loaded) return <div className="card p-6"><LoadingState label="Loading settings…" /></div>;

  return (
    <div className="space-y-6 max-w-5xl">
      <div>
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">Get your customer service agent ready in plain language. The built-in agent works out of the box — external AI is optional.</p>
      </div>
      {msg && <Alert variant="success" dismissible onDismiss={() => setMsg(null)}>{msg}</Alert>}
      {err && <Alert variant="error" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
      {loadWarnings.length > 0 && (
        <Alert variant="warning" title="Some settings data could not be loaded" dismissible onDismiss={() => setLoadWarnings([])}>
          <ul className="list-disc pl-5 space-y-1">{loadWarnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Alert>
      )}
      {(!aiLoaded || !policyLoaded) && (
        <Alert variant="error" title="Configuration unavailable — saving is disabled" action={<button type="button" className="btn-secondary text-xs" onClick={() => void load()}>Retry loading settings</button>}>
          {!aiLoaded ? "AI configuration could not be loaded. " : ""}{!policyLoaded ? "Automation policy could not be loaded. " : ""}These sections show unavailable instead of default values, so saving cannot overwrite your real configuration. Retry loading before editing or saving them.
        </Alert>
      )}

      {/* Simple, zero-config setup */}
      <section id="setup" className="card p-5 space-y-4 border-emerald-200 bg-gradient-to-br from-emerald-50/60 to-white">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">Customer service agent - simple setup</h2>
            <p className="text-sm text-slate-600 mt-1">Configure a working AI provider and business knowledge before enabling live automatic replies. Without a working provider, NEXUS keeps rule-based suggestions as drafts and hands off rather than sending generic replies.</p>
            <div className="mt-2 text-xs text-slate-600"><span className="font-medium text-slate-800">Configured mode:</span> {!aiLoaded ? <span>Unavailable — AI configuration could not be loaded.</span> : asStr(ai?.provider) && asStr(ai?.provider) !== "fallback" ? <span>{asStr(ai?.provider)}{asStr(ai?.model) ? ` · ${asStr(ai?.model)}` : ""}. A saved key is not proof the provider works—run a test below.</span> : <span>Built-in draft suggestions only; no live automatic replies without a working AI provider.</span>}</div>
          </div>
          {showSafeDefault && <span className="badge bg-emerald-100 text-emerald-800 border border-emerald-200">Safe default mode</span>}
        </div>
        {aiKeyError && <Alert variant="warning" title="Saved AI key cannot be read">Saved key cannot be read — reconnect/re-enter your provider API key in Advanced AI options. A saved-key indicator alone does not mean the key is usable.</Alert>}
        {simpleMsg && <Alert variant="success" dismissible onDismiss={() => setSimpleMsg(null)}>{simpleMsg}</Alert>}
        {simpleErr && <Alert variant="error" dismissible onDismiss={() => setSimpleErr(null)}>{simpleErr}</Alert>}
        <div className="rounded-xl border bg-white p-4 space-y-3">
          <div className="font-medium">Connect AI — pick a provider, paste your key, choose a model</div>
          <p className="text-xs text-slate-500">Routes are configured by NEXUS — you never type a server URL. Steps: 1 provider · 2 key · 3 model · 4 save · 5 test below · 6 turn on automatic replies below.</p>
          {catalogue.length === 0 ? (
            <Alert variant="warning" title="Provider list unavailable">The list of AI providers could not be loaded. Retry loading settings above before changing provider.</Alert>
          ) : (<>
          <div className="grid sm:grid-cols-2 gap-3">
            <div><label className="label">1 · Provider</label>
              <select className="input" value={draftProvider} disabled={!aiLoaded} onChange={e => { const p = e.target.value; const entry = catalogueById(p); setAi({ ...(ai || {}), provider: p, model: p === "ollama" ? (localModel || ollamaModels[0] || "") : (asStr(entry?.defaultModel) || ""), baseUrl: p === "ollama" ? ollamaBaseUrl : "" }); setProviderTestedOk(false); setClearApiKey(false); setApiKeyInput(""); if (p === "ollama" && !localAi) void detectLocal(); }}>
                {catalogue.filter((p) => asArr(p.capabilities).map((c) => asStr(c)).includes("chat")).map((p) => <option key={asStr(p.id)} value={asStr(p.id)}>{asStr(p.label)}{asStr(p.id) === catalogueDefaultId ? " (default on this server)" : ""}</option>)}
              </select>
              <p className="text-xs text-slate-500 mt-1">“Local agent” runs on this NEXUS server — no external key or cost. Cloud providers bill your own provider account.</p>
            </div>
            <div><label className="label">3 · Model</label>
              {draftProvider === "ollama" ? (
                ollamaModels.length > 0
                  ? <select className="input" value={asStr(ai?.model) || localModel} onChange={e => { setAi({ ...(ai || {}), model: e.target.value }); setLocalModel(e.target.value); setProviderTestedOk(false); }}>{ollamaModels.map(m => <option key={m} value={m}>{m}</option>)}</select>
                  : <div><p className="text-sm text-amber-800">No installed Ollama model detected on this server yet.</p><button type="button" className="btn-secondary mt-2" onClick={detectLocal} disabled={checkingLocal || !aiLoaded}>{checkingLocal ? "Checking…" : "Find installed Ollama models"}</button></div>
              ) : draftProvider === "fallback" ? <p className="text-sm text-slate-500 pt-2">Built-in drafts only — no model needed.</p>
              : asArr(draftEntry?.models).length > 0 ? (
                <select className="input" value={asStr(ai?.model) || asStr(draftEntry?.defaultModel)} onChange={e => { setAi({ ...(ai || {}), model: e.target.value }); setProviderTestedOk(false); }}>{asArr(draftEntry?.models).map(m => <option key={asStr(m)} value={asStr(m)}>{asStr(m)}</option>)}</select>
              ) : (
                <input className="input" value={asStr(ai?.model)} onChange={e => { setAi({ ...(ai || {}), model: e.target.value }); setProviderTestedOk(false); }} placeholder="Model name for this provider" />
              )}
            </div>
          </div>
          {draftEntry?.requiresKey === true && (
            <div>
              <label className="label">2 · API key for {asStr(draftEntry.label)}</label>
              <div className="flex gap-2"><input className="input" type={showKey ? "text" : "password"} value={apiKeyInput} onChange={e => { setApiKeyInput(e.target.value); setProviderTestedOk(false); }} placeholder={aiKeyError ? "Saved key cannot be read — paste a new key" : savedAi?.hasApiKey ? "Key saved — paste a new key only to replace" : "Paste your API key"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowKey(v => !v)}>{showKey ? "Hide" : "Show"}</button></div>
              <div className="flex flex-wrap items-center gap-3 mt-1 text-xs text-slate-500">
                <span>{clearApiKey ? "Saved key will be removed on save." : aiKeyError ? "Saved key cannot be read — paste a new key above." : savedAi?.hasApiKey ? "A key is saved." : "No key saved yet."}</span>
                {(savedAi?.hasApiKey || aiKeyError) && !clearApiKey && <button type="button" className="text-rose-700 hover:underline" onClick={() => { setClearApiKey(true); setApiKeyInput(""); setProviderTestedOk(false); }}>Remove saved key</button>}
                {asStr(draftEntry.keyUrl) && <a className="text-emerald-700 hover:underline" href={asStr(draftEntry.keyUrl)} target="_blank" rel="noreferrer">Get {asStr(draftEntry.label)} key ↗</a>}
              </div>
            </div>
          )}
          {draftProvider === "ollama" && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <button type="button" className="btn-secondary" onClick={detectLocal} disabled={checkingLocal || !aiLoaded}>{checkingLocal ? "Checking…" : "Find installed Ollama models"}</button>
              <span className="text-slate-500">{asRec(asRec(localAi).ollama).available ? (ollamaModels.length ? `Detected on this server: ${ollamaModels.join(", ")}` : "Ollama is running but no model is installed — ask the operator to install one.") : "Runs locally on the NEXUS server. No key needed."}</span>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary" onClick={saveProvider} disabled={!aiLoaded || savingProvider || !providerDirty}>{savingProvider ? "Saving…" : providerDirty ? "4 · Save provider settings" : "Provider settings saved"}</button>
            {providerDirty && <span className="text-xs text-amber-700">Unsaved changes — test and auto-reply use saved settings.</span>}
            {providerTestedOk && !providerDirty && <span className="text-xs text-emerald-700">Provider test passed ✓</span>}
          </div>
          </>)}
        </div>

        <div className="grid sm:grid-cols-2 gap-3">
          <label className="flex items-center gap-3 p-3 border rounded-xl bg-white"><input type="checkbox" disabled={!aiLoaded} aria-label="Legacy AI agent enabled" checked={ai ? !!ai.enabled : false} onChange={e => setAi({ ...(ai || {}), enabled: e.target.checked })} /><div><div className="font-medium">Agent on (legacy AI agent)</div><div className="text-xs text-slate-500">{aiLoaded ? "Let NEXUS help with customer messages. This legacy toggle controls WhatsApp auto-reply and the test below — not capability routing." : "Unavailable — AI configuration could not be loaded."}</div></div></label>
           <div className="p-3 border rounded-xl bg-white space-y-2"><div className="font-medium">Automatic replies (legacy AI agent): <span className={ai?.autoReply ? "text-emerald-700" : "text-amber-700"}>{!aiLoaded ? "Unavailable" : ai?.autoReply ? "On" : "Off"}</span></div><p className="text-xs text-slate-600">Enable checks your saved legacy provider now. Saving setup alone never activates replies. Capability routing below does not change this.</p><button type="button" className={ai?.autoReply ? "btn-secondary" : "btn-primary"} disabled={autoReplyBusy || savingAi || savingSimple || !aiLoaded || providerDirty} onClick={() => changeAutoReply(!ai?.autoReply)}>{autoReplyBusy ? "Checking…" : ai?.autoReply ? "Turn off auto-reply" : "Check provider & enable auto-reply"}</button>{providerDirty && <span className="text-xs text-amber-700 block">Save provider settings first (panel above) — auto-reply checks the saved provider.</span>}</div>
        </div>
        {usageSummary && (
          <div className="rounded-xl border bg-white p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium text-sm">AI usage this month</div>
              <span className="text-xs text-slate-500">{Number(usageSummary.calls ?? 0).toLocaleString()} calls · {Number(usageSummary.totalTokens ?? 0).toLocaleString()} tokens</span>
            </div>
            {Number(usageSummary.budgetTokensPerMonth ?? 0) > 0 ? (<>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full ${usageSummary.budgetExceeded ? "bg-rose-500" : "bg-emerald-500"}`} style={{ width: `${Math.min(100, Math.round((Number(usageSummary.totalTokens ?? 0) / Math.max(1, Number(usageSummary.budgetTokensPerMonth))) * 100))}%` }} /></div>
              <p className="text-xs text-slate-500">{usageSummary.budgetExceeded ? "Monthly budget reached — AI generation is paused until next month or the operator raises the budget." : `${Number(usageSummary.remainingTokens ?? 0).toLocaleString()} of ${Number(usageSummary.budgetTokensPerMonth).toLocaleString()} monthly tokens remaining.`}</p>
            </>) : <p className="text-xs text-slate-500">No monthly cap set by the operator — usage is metered but unlimited.</p>}
            {asArr(usageSummary.byCapability).length > 0 && <p className="text-xs text-slate-500">{asArr(usageSummary.byCapability).map((c) => `${asStr(c.capability)} (${asStr(c.provider)}): ${Number(c.totalTokens ?? 0).toLocaleString()} tok`).join(" · ")}</p>}
          </div>
        )}
        {!businessOpen ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-white p-3">
            <p className="text-sm text-slate-600">Business information saved. Add more details any time.</p>
            <button type="button" className="btn-secondary" onClick={() => setBusinessOpen(true)}>Add business information</button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-slate-800">Business information</p>
              <button type="button" className="text-sm text-slate-500 hover:underline" onClick={() => setBusinessOpen(false)}>Collapse</button>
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
              <button className="btn-primary" onClick={saveSimple} disabled={savingSimple || !aiLoaded}>{savingSimple ? "Saving…" : "Save setup"}</button>
              <span className="text-xs text-slate-500">Business details improve drafts; a working AI provider is required for automatic live replies.</span>
            </div>
          </>
        )}

        <div className="border-t pt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-medium">Test before enabling auto-reply</h3>
             <span className="badge bg-slate-100 text-slate-700">{!aiLoaded ? "Configured: unavailable — could not load" : ai?.provider && ai.provider !== "fallback" ? `Configured: ${ai.provider}${ai.model ? ` · ${ai.model}` : ""}` : "Configured: built-in draft assistant"}</span>
          </div>
          <p className="text-sm text-slate-500">Try a sample customer message to see how the assistant responds using your current setup, business info, and catalog context. Review the reply and handoff behavior before turning on auto-reply.</p>
          <div className="flex flex-wrap gap-2">
            {["What are your hours?", "How much does it cost?", "Do you have this in stock?", "I need to speak to a person"].map((s) => (
              <button key={s} type="button" className="text-xs px-2.5 py-1 rounded-full border bg-white hover:bg-slate-50 text-slate-700" onClick={() => setTestText(s)}>{s}</button>
            ))}
          </div>
          <div className="flex flex-col gap-2 sm:flex-row"><input className="input" value={testText} onChange={e => setTestText(e.target.value)} placeholder="Type a sample customer question..." /><button className="btn-secondary shrink-0" onClick={runTest} disabled={testing || !testText.trim() || !aiLoaded || providerDirty}>{testing ? "Testing..." : "Run test"}</button></div>
          {testResult && (
            <div className="mt-1 rounded-xl border bg-white p-4 space-y-3 text-sm">
              <div className="flex flex-wrap gap-2">
                {testResult.intent ? <span className="badge bg-emerald-50 text-emerald-700 border border-emerald-200">Intent: {asStr(testResult.intent)}</span> : null}
                {typeof testResult.handoff === "boolean" && <span className={`badge ${testResult.handoff ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>{testResult.handoff ? "Will hand off to a person" : "Can handle"}</span>}
                {testResult.sentiment ? <span className="badge bg-slate-100 text-slate-700">Sentiment: {String(testResult.sentiment)}</span> : null}
              </div>
               {testResult.source === "fallback" && <Alert variant="warning" title="Provider unavailable or fallback configured">This is a rule-based draft, not a live AI response. NEXUS will not auto-send it. {asStr(ai?.provider) === "ollama" ? "Check that the selected Ollama model is installed and reachable, then retry." : asStr(ai?.provider) === "openai" ? "The saved OpenAI API key or model may need attention; HTTP 401 means the key was rejected." : "Select and test a working provider before enabling replies."}</Alert>}
              {testResult.reply ? <div><div className="text-xs font-medium text-slate-500 mb-1">{testResult.source === "fallback" ? "Draft suggestion (not auto-sent)" : "Proposed AI reply"}</div><div className="whitespace-pre-wrap rounded-lg bg-slate-50 border p-3 text-slate-800">{String(testResult.reply)}</div></div> : null}
              {Array.isArray(testResult.infoUsed) && testResult.infoUsed.length > 0 && (
                <div className="text-xs text-slate-700">
                  <b>Information used (from your setup):</b>
                  <ul className="mt-1 list-disc pl-5 space-y-0.5 text-slate-600">{testResult.infoUsed.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
                </div>
              )}
              {Array.isArray(testResult.infoMissing) && testResult.infoMissing.length > 0 && (
                <Alert variant="warning" title="Information missing / not confirmed">
                  <ul className="list-disc pl-5 space-y-0.5">{testResult.infoMissing.map((s: string, i: number) => <li key={i}>{s}</li>)}</ul>
                </Alert>
              )}
              {testResult.reasoning ? <div className="text-xs text-slate-600"><b>How it decided:</b> {asStr(testResult.reasoning)}</div> : null}
              {testResult.handoffReason ? <div className="text-xs text-slate-600"><b>Handoff reason:</b> {asStr(testResult.handoffReason)}</div> : null}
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
        {waMsg && <Alert variant="success" dismissible onDismiss={() => setWaMsg(null)}>{waMsg}</Alert>}
        {waErr && <Alert variant="error" dismissible onDismiss={() => setWaErr(null)}>{waErr}</Alert>}
        <div className="border rounded-xl p-4 space-y-3">
          <h3 className="font-medium">WhatsApp sending & receiving</h3>
          {waControls ? <>
            <p className="text-sm">Sending: <b>{waControls.sendMode === 'live' ? 'Real sending enabled' : 'Simulation only—not delivered'}</b> · Receiving: <b>{waControls.receiveEnabled ? 'Enabled' : 'Paused'}</b></p>
            <div className="flex flex-wrap gap-3">
              <button className="btn-secondary" disabled={waControlsBusy || (waControls.sendMode === 'log' && !waPlatformLiveAvailable)} onClick={() => changeWaControls({...waControls, sendMode:waControls.sendMode === 'live' ? 'log' : 'live'})}>{waControls.sendMode === 'live' ? 'Use simulated sending' : 'Enable real sending for this workspace'}</button>
              <button className="btn-secondary" disabled={waControlsBusy} onClick={() => { if (waControls.receiveEnabled && !window.confirm('Pause receiving? Meta retries only for a limited time; messages may be missed during a long pause. Already captured messages can still be processed.')) return; void changeWaControls({...waControls,receiveEnabled:!waControls.receiveEnabled}); }}>{waControls.receiveEnabled ? 'Pause receiving' : 'Enable receiving'}</button>
            </div>
            {!waPlatformLiveAvailable && <p className="text-sm text-amber-900">Platform live capability is disabled. This workspace cannot deliver WhatsApp messages until an operator completes the rollout gate. Other workspaces stay in log mode by default.</p>}
            <p className="text-xs text-slate-600">Workspace activation requires a verified account and no unresolved outbound jobs. Jobs queued before activation never become live sends. Receiving requires a public HTTPS webhook and Meta subscriptions; real sending includes enabled AI auto-replies. Meta consent and template rules still apply.</p>
          </> : <button className="btn-secondary" onClick={loadWaControls}>Load sending & receiving controls</button>}
          {waControlsFeedback && <Alert variant={waControlsFeedback.variant} dismissible onDismiss={() => setWaControlsFeedback(null)}>{waControlsFeedback.message}</Alert>}
        </div>
        <div className="border rounded-xl p-4 bg-emerald-50/40 border-emerald-200 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div>
              <h3 className="font-medium">Connect with Meta (recommended)</h3>
              <p className="text-sm text-slate-600 mt-1">Connect your WhatsApp Business account the easy way. You’ll sign in with Meta, choose your WhatsApp account/number, and NEXUS will save the connection securely.</p>
            </div>
            <button className="btn-primary shrink-0" onClick={connectWhatsAppMeta} disabled={waEsBusy}>{waEsBusy ? "Connecting…" : "Connect with Meta"}</button>
          </div>
          {waEsConfigError && <Alert variant="warning" dismissible onDismiss={() => setWaEsConfigError(null)}>{waEsConfigError}</Alert>}
          {waEsConfig && !waEsConfig.available && <Alert variant="warning">One-click Meta connect is not set up on this server yet. A one-time platform setup is needed (Meta app, Embedded Signup config, redirect/webhook settings). You can use manual setup below.</Alert>}
          <p className="text-xs text-slate-500">After connecting, NEXUS can receive messages (when webhooks are reachable), help in Inbox, and use AI auto-replies/follow-ups based on your workspace settings and Meta rules.</p>
        </div>
        <div id="whatsapp-meta-setup" className="scroll-mt-28 border rounded-xl p-4 bg-slate-50 space-y-3">
          <h3 className="font-medium">Meta app setup (owners and admins) — manual/advanced</h3>
          {waSetupLoading && <LoadingState label="Loading Meta app settings..." size="sm" className="justify-start p-0 py-2" />}
          {waSetupError && <Alert variant="error" title="Meta app setup could not load" action={<button className="btn-secondary text-xs" onClick={loadWaSetup}>Retry loading setup</button>}>{waSetupError}</Alert>}
          {waSetup && <>
          <p className="text-sm text-slate-600">Enter these once from Meta → App settings → Basic. Secrets are encrypted and never shown again. No .env edits or server restart needed for these credentials.</p>
          {waSecretError && <Alert variant="warning" title="Saved Meta App Secret cannot be read">Saved secret cannot be read — re-enter your Meta App Secret below to reconnect. The saved-secret indicator alone does not mean the secret is usable, and verification may fail until a readable secret is saved.</Alert>}
          {(!waSetup.appId || !waSetup.hasAppSecret) && <Alert variant="warning">Verification is blocked: {!waSetup.appId ? "Meta App ID is missing. " : ""}{!waSetup.hasAppSecret ? (waSecretError ? "Meta App Secret cannot be read. " : "Meta App Secret is missing. ") : ""}Enter and save the matching App ID and App Secret below before verifying your number.</Alert>}
          <div className="grid grid-cols-1 gap-4">
            <div><label className="label" htmlFor="wa-app-id">Meta App ID</label><input id="wa-app-id" className="input w-full min-w-0 h-12 font-mono" inputMode="numeric" value={waAppId} onChange={e => setWaAppId(e.target.value)} autoComplete="off" placeholder="Numeric App ID from Meta → App settings → Basic" /></div>
            <div><label className="label" htmlFor="wa-app-secret">Meta App Secret</label><input id="wa-app-secret" className="input w-full min-w-0 h-12 font-mono" type="password" value={waAppSecret} onChange={e => setWaAppSecret(e.target.value)} autoComplete="new-password" placeholder={waSecretError ? "Saved secret cannot be read — paste a new App Secret to reconnect" : waSetup.source === "workspace" && waSetup.hasAppSecret ? "Saved securely — leave blank to keep your existing workspace secret" : "Paste the matching App Secret from Meta → App settings → Basic"} /></div>
          </div>
          <button className="btn-secondary" onClick={saveWaSetup} disabled={waSetupBusy || !waAppId.trim()}>{waSetupBusy ? "Saving..." : "Save Meta app settings"}</button>
          {waSetupSaveResult && <Alert variant={waSetupSaveResult.ok ? "success" : "error"} dismissible onDismiss={() => setWaSetupSaveResult(null)}>{waSetupSaveResult.message}</Alert>}
          {waSetup.verifyToken && <div className="text-sm space-y-2">
            <div><b>Webhook path:</b> <code className="break-all">{asStr(waSetup.webhookPath)}</code></div>
            <div><label className="label" htmlFor="wa-verify-token">Webhook verify token (copy into Meta)</label><input id="wa-verify-token" className="input font-mono" readOnly value={asStr(waSetup.verifyToken)} onFocus={e => e.target.select()} /></div>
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
              <li><b>Test inbound:</b> send a message from a customer WhatsApp number and confirm it appears in <a href="/inbox" className="text-emerald-700 underline">Inbox</a>.</li>
              <li><b>Reply safely:</b> within 24 hours you can reply freely (subject to consent/rules); outside the window use an <b>approved template</b>.</li>
              <li><b>Check delivery:</b> message states (queued/sent/delivered/read/failed) are shown in the Inbox thread.</li>
            </ol>
            <div className="text-xs text-slate-500">If messages don&apos;t arrive or fail to send, verify credentials, webhook subscription/verification, account status, template approval, and that the backend is running in live mode with required Meta app settings.</div>
          </div>
        </div>
        <div className="overflow-auto border rounded-xl bg-white">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Phone / ID</th><th>WABA</th><th>Status</th><th>Verified</th><th></th></tr></thead><tbody>
            {waAccounts.map((a) => { const aa = a as JsonRecord; return (
              <tr key={String(aa.id)} className="border-t">
                <td className="p-3"><div className="font-medium">{String(aa.displayPhone || "-")}</div><div className="text-xs font-mono text-slate-500">{String(aa.phoneNumberId || "")}</div></td>
                <td className="font-mono text-xs">{String(aa.wabaId || "-")}</td>
                <td><span className={`badge ${String(aa.status) === 'active' ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-700'}`}>{String(aa.status || "unknown")}</span></td>
                <td><span className={`badge ${aa.verified ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{aa.verified ? "Verified by Meta" : "Not verified yet"}</span><div className="text-[11px] text-slate-500 mt-1">{aa.verified ? "Credentials checked. Live delivery still needs a public webhook and enabled sending." : "Use Verify connection to check credentials without sending a message."}</div></td>
                <td className="space-y-2 p-2 min-w-[260px] max-w-md">
                  <div className="flex flex-wrap gap-2">
                    <button className="btn-secondary text-xs" disabled={waVerifyBusy !== null} onClick={() => verifyWhatsapp(String(aa.id))}>{waVerifyBusy === String(aa.id) ? "Verifying..." : "Verify connection"}</button>
                    <button className="btn-secondary text-xs" disabled={waTraceBusy !== null} onClick={() => traceWhatsapp(String(aa.id))}>{waTraceBusy === String(aa.id) ? "Tracing..." : "Trace delivery & capture"}</button>
                  </div>
                  {waVerifyBusy === String(aa.id) && <p role="status" className="text-xs text-slate-600">Checking credentials with Meta. No message will be sent.</p>}
                  {waTraceBusy === String(aa.id) && <p role="status" className="text-xs text-slate-600">Running read-only checks (webhook events, NEXUS capture, Meta subscriptions). No messages are sent.</p>}
                  {waVerifyResults[String(aa.id)] && <Alert variant={waVerifyResults[String(aa.id)].ok ? "success" : "error"} title={waVerifyResults[String(aa.id)].ok ? "Verification successful" : "Verification failed"} action={!waVerifyResults[String(aa.id)].ok ? <button className="font-medium underline" onClick={() => { document.getElementById("whatsapp-meta-setup")?.scrollIntoView({ behavior: "smooth", block: "center" }); document.getElementById("wa-app-id")?.focus({ preventScroll: true }); }}>Open Meta app setup</button> : undefined}>{waVerifyResults[String(aa.id)].message}</Alert>}
                  {waTraces[String(aa.id)]?.error ? <Alert variant="error" title="Trace failed">{asStr(waTraces[String(aa.id)].error)}</Alert> : null}
                  {waTraces[String(aa.id)] && !waTraces[String(aa.id)].error && <div className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-xs space-y-2 whitespace-normal break-words">
                    <div className="font-medium">Delivery & capture trace</div>
                    <div className="text-slate-700">Mode: <b>{String((waTraces[String(aa.id)] as JsonRecord).sendMode ?? "")}</b> • Webhook events (this number): <b>{Number(((waTraces[String(aa.id)].webhook as JsonRecord | undefined)?.eventsForPhoneNumber as JsonRecord | undefined)?.total ?? 0)}</b> • Inbound captured: <b>{Number(((waTraces[String(aa.id)].capture as JsonRecord | undefined)?.inboundMessages as JsonRecord | undefined)?.total ?? 0)}</b> • Outbound recorded: <b>{Number(((waTraces[String(aa.id)].capture as JsonRecord | undefined)?.outboundMessages as JsonRecord | undefined)?.total ?? 0)}</b></div>
                    <div className="space-y-1">
                      {(asArr(waTraces[String(aa.id)]?.findings)).map((f: JsonRecord, i: number) => (
                        <div key={i} className={`rounded border p-2 ${f.level === 'error' ? 'bg-rose-50 border-rose-200 text-rose-900' : f.level === 'warn' ? 'bg-amber-50 border-amber-200 text-amber-900' : f.level === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-900' : 'bg-white border-slate-200 text-slate-800'}`}>
                          <div className="font-medium">{asStr(f.title)}</div>
                          <div className="mt-0.5">{asStr(f.detail)}</div>
                        </div>
                      ))}
                    </div>
                    <details className="text-slate-600">
                      <summary className="cursor-pointer font-medium">Technical details</summary>
                      <div className="mt-1 space-y-1">
                        <div>Expected webhook path: <code className="break-all">{String(((waTraces[String(aa.id)].webhook as JsonRecord | undefined)?.expectedPath) ?? "")}</code></div>
                        <div>Latest webhook: {String((((waTraces[String(aa.id)].webhook as JsonRecord | undefined)?.eventsForPhoneNumber as JsonRecord | undefined)?.latestReceivedAt) || "none")}</div>
                        <div>Latest inbound: {String((((waTraces[String(aa.id)].capture as JsonRecord | undefined)?.inboundMessages as JsonRecord | undefined)?.latestAt) || "none")}</div>
                        <div>Latest outbound: {String((((waTraces[String(aa.id)].capture as JsonRecord | undefined)?.outboundMessages as JsonRecord | undefined)?.latestAt) || "none")}</div>
                      </div>
                    </details>
                  </div>}
                  <button className="block text-xs text-red-600 hover:underline" onClick={() => removeWhatsapp(String(aa.id))}>Remove</button>
                </td>
              </tr>
            ); })}
            {waAccounts.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-500">{loadFailures.waAccounts ? `Could not load WhatsApp accounts: ${loadFailures.waAccounts}` : "No WhatsApp accounts connected yet. Add one above to see inbound conversations in the Inbox."}</td></tr>}
          </tbody></table>
        </div>

        <div className="grid lg:grid-cols-2 gap-4 pt-2">
          <div className="border rounded-xl p-4 bg-white space-y-3">
            <div className="flex items-center justify-between gap-2"><h3 className="font-medium">Health & troubleshooting</h3><button className="text-sm text-emerald-700 hover:underline" onClick={refreshWaMeta}>Refresh</button></div>
            <p className="text-xs text-slate-500">Non-sensitive diagnostics to help verify your WhatsApp setup (no tokens/secrets shown).</p>
            {waHealth ? (
              <div className="text-sm space-y-2">
                <div className="flex flex-wrap gap-2">
                  <span className={`badge ${waHealth.sendMode === 'live' ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>Mode: {asStr(waHealth.sendMode)}</span>
                  <span className="badge bg-slate-100 text-slate-700">Accounts: {asStr(asRec(waHealth.accounts).total, "0")} (active {asStr(asRec(waHealth.accounts).active, "0")}, verified {asStr(asRec(waHealth.accounts).verified, "0")})</span>
                  <span className="badge bg-slate-100 text-slate-700">Window: {asStr(waHealth.serviceWindowHours, "24")}h</span>
                </div>
                <div className="text-xs text-slate-700"><b>Webhook config (server):</b> verify token {asRec(waHealth.webhook).verifyTokenConfigured ? 'configured' : 'not configured'}, app secret {waSecretError ? 'saved value cannot be read — re-enter in Meta app setup above' : asRec(waHealth.webhook).appSecretConfigured ? 'configured' : 'not configured'}, app ID {asRec(waHealth.webhook).appIdConfigured ? 'configured' : 'not configured'} · expected path <code className="bg-slate-100 px-1 rounded">{asStr(asRec(waHealth.webhook).expectedPath, '/webhooks/whatsapp')}</code></div>
                <ul className="text-xs text-slate-600 list-disc pl-5 space-y-1">{asArr(waHealth.notes).map((n, i) => <li key={i}>{asStr(n)}</li>)}</ul>
              </div>
            ) : <div className="text-sm text-slate-500">{loadFailures.waHealth ? `Could not load WhatsApp health diagnostics: ${loadFailures.waHealth}` : "Health info unavailable. Ensure you have permission to manage WhatsApp and the API is reachable."}</div>}
          </div>

          <div className="border rounded-xl p-4 bg-white space-y-3">
            <h3 className="font-medium">Saved templates (for Inbox)</h3>
            <p className="text-xs text-slate-500">Save approved WhatsApp template names/languages so operators can select them quickly in the Inbox. Template approval and delivery are managed in Meta/WhatsApp; this list is a managed reference.</p>
            {waTplMsg && <Alert variant="success" dismissible onDismiss={() => setWaTplMsg(null)}>{waTplMsg}</Alert>}
            {waTplErr && <Alert variant="error" dismissible onDismiss={() => setWaTplErr(null)}>{waTplErr}</Alert>}
            <div className="grid sm:grid-cols-2 gap-2">
              <input className="input" placeholder="Template name (e.g. order_update)" value={newTpl.name} onChange={e => setNewTpl({ ...newTpl, name: e.target.value })} />
              <input className="input" placeholder="Language (e.g. en_US)" value={newTpl.languageCode} onChange={e => setNewTpl({ ...newTpl, languageCode: e.target.value })} />
              <select className="input" value={newTpl.status} onChange={e => setNewTpl({ ...newTpl, status: e.target.value })}><option value="unknown">Status: unknown</option><option value="approved">Approved (declared here — verify in Meta)</option><option value="pending">Pending</option><option value="rejected">Rejected</option></select>
              <input className="input" placeholder="Category (optional)" value={newTpl.category} onChange={e => setNewTpl({ ...newTpl, category: e.target.value })} />
              <input className="input sm:col-span-2" placeholder="Body preview / description (optional)" value={newTpl.bodyPreview} onChange={e => setNewTpl({ ...newTpl, bodyPreview: e.target.value })} />
              <input className="input sm:col-span-2" placeholder="Notes (optional, e.g. variables/components)" value={newTpl.notes} onChange={e => setNewTpl({ ...newTpl, notes: e.target.value })} />
            </div>
            <button className="btn-secondary" onClick={saveWaTemplate} disabled={savingTpl}>{savingTpl ? "Saving..." : "Save template"}</button>
            <div className="max-h-56 overflow-auto border rounded-lg">
              <table className="w-full text-xs"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-2">Name</th><th>Lang</th><th>Status</th><th></th></tr></thead><tbody>
                {waTemplates.map((t) => { const tt = t as JsonRecord; return (<tr key={String(tt.id)} className="border-t"><td className="p-2 font-medium">{String(tt.name || "")}<div className="text-slate-500 font-normal">{String(tt.bodyPreview || tt.notes || "")}</div></td><td>{String(tt.languageCode || "")}</td><td><span className={`badge ${String(tt.status) === 'approved' ? 'bg-emerald-100 text-emerald-700' : String(tt.status) === 'rejected' ? 'bg-rose-100 text-rose-700' : String(tt.status) === 'pending' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-700'}`}>{String(tt.status || "")}</span></td><td><button className="text-red-600 hover:underline" onClick={() => deleteWaTemplate(String(tt.id))}>Remove</button></td></tr>); })}
                {waTemplates.length === 0 && <tr><td colSpan={4} className="p-3 text-slate-500">{loadFailures.waTemplates ? `Could not load WhatsApp templates: ${loadFailures.waTemplates}` : "No saved templates yet. Add approved template names to make sending from Inbox easier."}</td></tr>}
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
              <div className="flex items-start justify-between gap-3"><div><h3 className="font-medium">Legacy AI agent & model API (WhatsApp auto-reply)</h3><p className="text-sm text-slate-500 mt-1">Connect provider APIs for replies/assist. This legacy configuration controls WhatsApp auto-reply and the test above. These are provider API credentials (usage-billed), not ChatGPT/Claude subscription sign-ins.</p></div><span className={`badge ${!aiLoaded ? 'bg-rose-100 text-rose-700' : ai?.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-700'}`}>{!aiLoaded ? 'Unavailable' : ai?.enabled ? 'Legacy agent enabled' : 'Legacy agent disabled'}</span></div>
              {aiMsg && <Alert variant="success" dismissible onDismiss={() => setAiMsg(null)}>{aiMsg}</Alert>}
              {aiErr && <Alert variant="error" dismissible onDismiss={() => setAiErr(null)}>{aiErr}</Alert>}
              {!aiLoaded && <Alert variant="error" title="Legacy AI configuration unavailable">AI configuration could not be loaded, so provider, model, and key fields are hidden instead of showing defaults. Saving is disabled — retry loading settings above.</Alert>}
              {aiKeyError && <Alert variant="warning" title="Saved AI key cannot be read">Saved key cannot be read — reconnect/re-enter your provider API key below. A saved-key indicator alone does not mean the key is usable.</Alert>}
              {ai && (<>
                <div className="grid sm:grid-cols-2 gap-4">
                  <label className="flex items-center gap-3 p-3 border rounded-xl"><input type="checkbox" disabled={!aiLoaded} aria-label="Legacy AI agent enabled" checked={!!ai.enabled} onChange={e => setAi({ ...ai, enabled: e.target.checked })} /><div><div className="font-medium">Legacy AI agent enabled</div><div className="text-xs text-slate-500">Controls WhatsApp auto-reply and the test above. Distinct from capability routing below.</div></div></label>
                   <div className="p-3 border rounded-xl text-sm text-slate-700">Auto-reply is <b>{ai.autoReply ? "on" : "off"}</b>. Use the activation button above after saving and testing this provider.</div>
                  <div><label className="label">Provider</label><select className="input" value={asStr(ai.provider, "fallback")} onChange={e => { const entry = catalogueById(e.target.value); setAi({ ...ai, provider: e.target.value, model: asStr(entry?.defaultModel) || "", baseUrl: asStr(entry?.baseUrl) || "" }); setProviderTestedOk(false); }}>{catalogue.length > 0 ? catalogue.filter((p) => asArr(p.capabilities).map((c) => asStr(c)).includes("chat")).map((p) => <option key={asStr(p.id)} value={asStr(p.id)}>{asStr(p.label)}</option>) : <><option value="fallback">Fallback (built-in, no external AI)</option><option value="openai">OpenAI API</option><option value="anthropic">Anthropic API</option><option value="gemini">Gemini API</option><option value="ollama">Ollama (self-hosted / server-reachable)</option></>}</select></div>
                  <div><label className="label">Model</label>
                    {asStr(ai.provider) === "ollama" && ollamaModels.length > 0 ? (
                      <select className="input" value={asStr(ai.model) || localModel} onChange={e => { setAi({ ...ai, model: e.target.value }); setLocalModel(e.target.value); setProviderTestedOk(false); }}>{ollamaModels.map(m => <option key={m} value={m}>{m}</option>)}</select>
                    ) : advModels.length > 0 ? (
                      <select className="input" value={asStr(ai.model) || asStr(advEntry?.defaultModel)} onChange={e => { setAi({ ...ai, model: e.target.value }); setProviderTestedOk(false); }}>{[...advModels, ...(asStr(ai.model) && !advModels.includes(asStr(ai.model)) ? [asStr(ai.model)] : [])].map(m => <option key={m} value={m}>{m}</option>)}</select>
                    ) : (
                      <input className="input" value={asStr(ai.model)} onChange={e => setAi({ ...ai, model: e.target.value })} placeholder={asStr(advEntry?.defaultModel) ? `e.g. ${asStr(advEntry?.defaultModel)}` : "Model name for this provider"} />
                    )}
                  </div>
                  {advCustomBase || !asStr(advEntry?.baseUrl) ? (
                    <div className="sm:col-span-2"><label className="label">Base URL (optional)</label><input className="input" value={asStr(ai.baseUrl)} onChange={e => setAi({ ...ai, baseUrl: e.target.value })} placeholder="Custom endpoint (must be approved by the platform operator)" /><p className="text-xs text-slate-500 mt-1">Custom endpoints must be on the operator-approved route list; catalogue providers use their configured route automatically.</p></div>
                  ) : (
                    <div className="sm:col-span-2"><label className="label">Base URL</label><div className="input bg-slate-50 text-slate-600 flex items-center"><span className="truncate">{asStr(advEntry?.baseUrl)}</span><span className="ml-auto text-xs shrink-0">(route configured by NEXUS)</span></div></div>
                  )}
                  <div className="sm:col-span-2"><label className="label">API key (write-only, encrypted)</label>
                    <div className="flex gap-2"><input className="input" type={showKey ? "text" : "password"} value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} placeholder={aiKeyError ? "Saved key cannot be read — enter a new key to reconnect" : ai.hasApiKey ? "Key saved — enter a new key to replace" : "Enter provider API key (not needed for fallback/Ollama)"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowKey(v => !v)}>{showKey ? "Hide" : "Show"}</button></div>
                    <div className="flex items-center gap-3 mt-2 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={clearApiKey} onChange={e => setClearApiKey(e.target.checked)} /> Clear saved key</label><span className="text-xs text-slate-500">{aiKeyError ? "Saved key cannot be read — reconnect/re-enter it." : ai.hasApiKey ? "A key is currently saved." : "No key saved."}</span></div>
                    {providerKeyLinks[asStr(ai.provider)] && <a className="inline-block mt-2 text-sm font-medium text-emerald-700 hover:underline" href={providerKeyLinks[asStr(ai.provider)].href} target="_blank" rel="noreferrer">Get {providerKeyLinks[asStr(ai.provider)].label} ↗</a>}
                  </div>
                  <div><label className="label">Temperature</label><input className="input" type="number" step="0.1" min="0" max="2" value={Number(ai.temperature ?? 0.7)} onChange={e => setAi({ ...ai, temperature: Number(e.target.value) })} /></div>
                  <div><label className="label">Handoff threshold</label><input className="input" type="number" min="0" max="100" value={Number(ai.handoffThreshold ?? 40)} onChange={e => setAi({ ...ai, handoffThreshold: Number(e.target.value) })} /></div>
                  <div className="sm:col-span-2"><label className="label">System prompt (advanced)</label><textarea className="input min-h-[90px]" value={asStr(ai.systemPrompt)} onChange={e => setAi({ ...ai, systemPrompt: e.target.value })} placeholder="Instructions for how the AI agent should behave…" /></div>
                  <div className="sm:col-span-2 text-xs text-slate-500">Business knowledge is edited in <b>Business information</b> in the simple setup above (single editor — advanced saves no longer overwrite it).</div>
                </div>
                <div className="flex flex-wrap gap-2 pt-1"><button className="btn-primary" onClick={saveAi} disabled={savingAi || !aiLoaded}>{savingAi ? "Saving…" : "Save advanced AI config"}</button></div>
              </>)}
            </div>

            <div className="space-y-4 border-t pt-4">
              <div><h3 className="font-medium">Provider routing per capability (optional)</h3><p className="text-sm text-slate-500 mt-1">Use different providers/models for copy, images, and video. Chat (WhatsApp auto-reply, test, assist) is configured once in the AI panel above.</p></div>
              {capMsg && <Alert variant="success" dismissible onDismiss={() => setCapMsg(null)}>{capMsg}</Alert>}
              {capErr && <Alert variant="error" dismissible onDismiss={() => setCapErr(null)}>{capErr}</Alert>}
              <div className="grid lg:grid-cols-2 gap-4">
                {([
                  { key: "content_text", label: "Content & ad copy", desc: "Campaign copy, hooks, CTAs, and text variants.", providers: [["fallback","Fallback (templates)"],["ollama","Ollama (local)"],["openai","OpenAI API"],["groq","Groq"],["anthropic","Anthropic API"],["gemini","Gemini API"]] },
                  { key: "image", label: "Image generation", desc: "Ad creatives and visuals.", providers: [["openai_compatible","OpenAI / OpenAI-compatible"],["runway","Runway"]] },
                  { key: "video", label: "Video generation", desc: "Short ad videos/reels.", providers: [["runway","Runway"],["openai_compatible","OpenAI-compatible video endpoint"]] },
                ] as const).map((cap) => {
                  const v = capEdits[cap.key] || { provider: "", model: "", baseUrl: "", enabled: false, apiKey: "", clearApiKey: false, hasApiKey: false, keyError: false };
                  const capProviders = catalogue.length > 0
                    ? catalogue.filter((p) => asArr(p.capabilities).map((c) => asStr(c)).includes(cap.key)).map((p) => [asStr(p.id), asStr(p.label)] as const)
                    : cap.providers;
                  const entryForProvider = catalogueById(asStr(v.provider));
                  const mediaDefault = mediaDefaultFor(entryForProvider, cap.key);
                  const keyLink = asStr(entryForProvider?.keyUrl) ? { href: asStr(entryForProvider?.keyUrl), label: asStr(entryForProvider?.label) } : providerKeyLinks[asStr(v.provider)];
                  return (
                    <div key={cap.key} className="border rounded-xl p-4 space-y-3 bg-white">
                      <div className="flex items-start justify-between gap-2"><div><div className="font-medium">{cap.label}</div><div className="text-xs text-slate-500 mt-0.5">{cap.desc}</div></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!aiLoaded} aria-label={`Capability routing enabled for ${cap.label}`} checked={!!v.enabled} onChange={e => setCap(cap.key, { enabled: e.target.checked })} />Capability enabled</label></div>
                      {!!v.keyError && <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">Saved capability key cannot be read — reconnect/re-enter the key for this capability.</p>}
                      <div className="grid sm:grid-cols-2 gap-3">
                        <div><label className="label">Provider</label><select className="input" value={asStr(v.provider)} onChange={e => { const entry = catalogueById(e.target.value); setCap(cap.key, { provider: e.target.value, model: mediaDefaultFor(entry, cap.key) || asStr(v.model) }); }}>{capProviders.map(p => <option key={p[0]} value={p[0]}>{p[1]}</option>)}</select></div>
                        <div><label className="label">Model</label><input className="input" value={asStr(v.model)} onChange={e => setCap(cap.key, { model: e.target.value })} placeholder={mediaDefault ? `e.g. ${mediaDefault}` : cap.key==="video"?"e.g. gen4_turbo":cap.key==="image"?"e.g. gpt-image-1":"e.g. gpt-4o-mini, llama3.1"} /></div>
                        <div className="sm:col-span-2"><label className="label">Base URL (optional)</label><input className="input" value={asStr(v.baseUrl)} onChange={e => setCap(cap.key, { baseUrl: e.target.value })} placeholder={cap.key==="content_text"?"http://localhost:11434 or provider API base":"Provider endpoint"} /></div>
                        <div className="sm:col-span-2"><label className="label">API key (write-only, encrypted)</label>
                          <div className="flex gap-2"><input className="input" type={showCapKeys[cap.key] ? "text" : "password"} value={asStr(v.apiKey)} onChange={e => setCap(cap.key, { apiKey: e.target.value })} placeholder={v.hasApiKey ? "Key saved — enter new key to replace" : "Enter API key / token (if required)"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowCapKeys(s => ({ ...s, [cap.key]: !s[cap.key] }))}>{showCapKeys[cap.key] ? "Hide" : "Show"}</button></div>
                          <div className="flex items-center gap-3 mt-2 text-xs"><label className="flex items-center gap-2"><input type="checkbox" checked={!!v.clearApiKey} onChange={e => setCap(cap.key, { clearApiKey: e.target.checked })} /> Clear saved key</label><span className="text-slate-500">{v.keyError ? "Saved capability key cannot be read — re-enter it." : v.hasApiKey ? "Key configured." : "No key saved."}{v.source ? ` · source: ${v.source}` : ""}</span></div>
                          {keyLink && <a className="inline-block mt-1 text-sm font-medium text-emerald-700 hover:underline" href={keyLink.href} target="_blank" rel="noreferrer">Get {keyLink.label} ↗</a>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="flex flex-wrap gap-2 items-center"><button className="btn-primary" onClick={saveCapabilities} disabled={savingCaps || !aiLoaded}>{savingCaps ? "Saving…" : "Save provider routing"}</button></div>
            </div>
          </div>
        )}
      </section>

      <section className="card p-5 space-y-4">
        <div><h2 className="font-semibold">Other channels (optional)</h2><p className="text-sm text-slate-500 mt-1">Register other channel/account IDs (Messenger, Instagram, Facebook, etc.). Live messaging requires provider credentials/webhooks configured on the backend.</p></div>
        {chMsg && <Alert variant="success" dismissible onDismiss={() => setChMsg(null)}>{chMsg}</Alert>}
        {chErr && <Alert variant="error" dismissible onDismiss={() => setChErr(null)}>{chErr}</Alert>}
        <div className="grid sm:grid-cols-5 gap-3 items-end">
          <div><label className="label">Channel</label><select className="input" value={newCh.channel} onChange={e => setNewCh({ ...newCh, channel: e.target.value })}><option value="messenger">Messenger</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="whatsapp">WhatsApp (generic)</option><option value="email">Email</option><option value="sms">SMS</option><option value="webchat">Webchat</option></select></div>
          <div><label className="label">Name (optional)</label><input className="input" value={newCh.name} onChange={e => setNewCh({ ...newCh, name: e.target.value })} placeholder="e.g. Main Page" /></div>
          <div><label className="label">External/account ID</label><input className="input" value={newCh.externalId} onChange={e => setNewCh({ ...newCh, externalId: e.target.value })} placeholder="Page ID / handle" /></div>
          <div><label className="label">Status</label><select className="input" value={newCh.status} onChange={e => setNewCh({ ...newCh, status: e.target.value })}><option value="active">Active (saved — needs credentials/webhook to go live)</option><option value="inactive">Inactive (saved only)</option></select></div>
          <button className="btn-primary" onClick={addChannel}>Save account</button>
        </div>
        <div className="overflow-auto border rounded-xl bg-white">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Channel</th><th>Name</th><th>External ID</th><th>Status</th></tr></thead><tbody>
            {channels.map((c) => { const cc = c as JsonRecord; return (<tr key={String(cc.id)} className="border-t"><td className="p-3 font-medium">{String(cc.channel || "")}</td><td>{String(cc.name || "—")}</td><td className="font-mono text-xs">{String(cc.externalId || cc.external_id || "—")}</td><td><span className="badge bg-slate-100 text-slate-700">{String(cc.status || "")}</span></td></tr>); })}
            {channels.length === 0 && <tr><td colSpan={4} className="p-4 text-slate-500">{loadFailures.channels ? `Could not load channel accounts: ${loadFailures.channels}` : "No channel accounts saved yet."}</td></tr>}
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
                <div><label className="label">Approval spend threshold (cents)</label><input className="input max-w-xs" type="number" value={Number(policy.approvalSpendThresholdCents ?? 0)} onChange={e => setPolicy({ ...policy, approvalSpendThresholdCents: Number(e.target.value) })} /></div>
                <div className="pt-1"><button className="btn-primary" onClick={save} disabled={!policyLoaded}>{policyLoaded ? "Save policy" : "Save policy (unavailable until loaded)"}</button></div>
              </>) : <div className="text-sm text-slate-500">Automation policy unavailable — could not be loaded. Saving is disabled until a successful load; no default (unchecked/threshold 0) values are shown.</div>}
            </div>
            <div className="space-y-4 border-t pt-4">
              <div><h3 className="font-medium">API keys & integrations (developers)</h3><p className="text-sm text-slate-500 mt-1">Create scoped API keys for external systems. MCP is available at <code>/mcp</code>.</p></div>
              {keyMsg && <Alert variant="success" dismissible onDismiss={() => setKeyMsg(null)}>{keyMsg}</Alert>}
              {keyErr && <Alert variant="error" dismissible onDismiss={() => setKeyErr(null)}>{keyErr}</Alert>}
              {createdSecret && <Alert variant="warning" title="New API key secret (copy now)"><code className="block mt-1 text-xs break-all bg-white border rounded p-2">{createdSecret}</code></Alert>}
              <div className="grid sm:grid-cols-2 gap-3">
                <div><label className="label">Key name</label><input className="input" value={newKey.name} onChange={e => setNewKey({ ...newKey, name: e.target.value })} placeholder="e.g. Integration" /></div>
                <div><label className="label">Scopes</label><div className="flex flex-wrap gap-2">{API_SCOPES.map(s => <label key={s} className={`text-xs px-2 py-1 rounded-lg border cursor-pointer ${newKey.scopes.includes(s) ? "bg-emerald-50 border-emerald-300 text-emerald-800" : "bg-white"}`}><input type="checkbox" className="mr-1" checked={newKey.scopes.includes(s)} onChange={() => toggleScope(s)} />{s}</label>)}</div></div>
              </div>
              <button className="btn-primary" onClick={createApiKey}>Create API key</button>
              <div className="overflow-auto border rounded-xl bg-white">
                <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Name</th><th>Prefix/ID</th><th>Scopes</th><th>Status</th><th></th></tr></thead><tbody>
                  {apiKeys.map((k) => { const kk = k as JsonRecord; return (<tr key={String(kk.id)} className="border-t"><td className="p-3 font-medium">{String(kk.name || "")}</td><td className="font-mono text-xs">{String(kk.keyPrefix || kk.prefix || String(kk.id || "").slice(0,8))}</td><td className="text-xs text-slate-600">{Array.isArray(kk.scopes) ? (kk.scopes as string[]).join(", ") : "—"}</td><td><span className={`badge ${kk.revokedAt ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"}`}>{kk.revokedAt ? "Revoked" : "Active"}</span></td><td>{!kk.revokedAt && <button className="text-xs text-red-600 hover:underline" onClick={() => revokeApiKey(String(kk.id))}>Revoke</button>}</td></tr>); })}
                  {apiKeys.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-500">{loadFailures.apiKeys ? `Could not load API keys: ${loadFailures.apiKeys}` : "No API keys yet."}</td></tr>}
                </tbody></table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
