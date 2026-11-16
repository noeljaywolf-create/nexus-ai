"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

const API_SCOPES = ["campaigns:read","campaigns:write","conversations:read","conversations:write","contacts:read","tracking:write","inventory:read","inventory:manage"];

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
  const [showWaToken, setShowWaToken] = useState(false);
  const [newKey, setNewKey] = useState({ name: "", scopes: ["campaigns:read", "conversations:read"] as string[] });

  const load = async () => {
    try { const r = await api("/automation/policy"); setPolicy(r.policy || r); } catch (e: any) { setErr(e.message); }
    try {
      const r = await api("/ai/config"); const cfg = r.config || r; setAi(cfg);
      const edits: Record<string, any> = {};
      for (const c of (cfg.capabilities || [])) edits[c.capability] = { provider: c.provider || "", model: c.model || "", baseUrl: c.baseUrl || "", enabled: c.enabled !== false, apiKey: "", clearApiKey: false, hasApiKey: !!c.hasApiKey, source: c.source };
      setCapEdits(edits);
    } catch (e: any) { setAiErr(e.message || "Could not load AI config (check permissions)."); }
    try { const r = await api("/channels/accounts"); setChannels(r.accounts || r.items || r || []); } catch { setChannels([]); }
    try { const r = await api("/whatsapp/accounts"); setWaAccounts(r.accounts || []); } catch { setWaAccounts([]); }
    try { const r = await api("/api-keys"); setApiKeys(r.apiKeys || r.keys || []); } catch { setApiKeys([]); }
  };
  useEffect(() => { load(); }, []);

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
    setTesting(true); setAiErr(null); setTestResult(null);
    try { const r = await api("/ai/test", { method: "POST", body: JSON.stringify({ message: testText }) }); setTestResult(r.decision || r); }
    catch (e: any) { setAiErr(e.message || "Test failed"); }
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
      setCapMsg("AI provider routing saved. You can run different providers per capability (e.g. Ollama for chat, OpenAI for copy/images, Runway for video).");
    } catch (e: any) { setCapErr(e.message || "Failed to save capabilities"); }
    finally { setSavingCaps(false); }
  };

  const addChannel = async () => {
    setChErr(null); setChMsg(null);
    if (!newCh.externalId.trim()) { setChErr("External/account ID is required."); return; }
    try {
      await api("/channels/accounts", { method: "POST", body: JSON.stringify({ channel: newCh.channel, name: newCh.name || undefined, externalId: newCh.externalId.trim(), status: newCh.status }) });
      setChMsg("Channel/account record saved. Configure provider credentials/webhooks for live traffic.");
      setNewCh({ channel: "whatsapp", name: "", externalId: "", status: "active" });
      const r = await api("/channels/accounts"); setChannels(r.accounts || r.items || r || []);
    } catch (e: any) { setChErr(e.message || "Failed to connect channel/account"); }
  };

  const connectWhatsapp = async () => {
    setWaErr(null); setWaMsg(null);
    if (!newWa.phoneNumberId.trim() || !newWa.accessToken.trim()) { setWaErr("Phone Number ID and Access Token are required."); return; }
    try {
      const body: any = { phoneNumberId: newWa.phoneNumberId.trim(), accessToken: newWa.accessToken.trim() };
      if (newWa.wabaId.trim()) body.wabaId = newWa.wabaId.trim();
      if (newWa.displayPhone.trim()) body.displayPhone = newWa.displayPhone.trim();
      const r = await api("/whatsapp/accounts", { method: "POST", body: JSON.stringify(body) });
      setWaMsg(`WhatsApp account connected${r?.account?.verified ? " and verified" : ""}. ${r?.account?.verified ? "" : "In live mode, account must be verified for sending; in log mode it can be used for testing."}`);
      setNewWa({ phoneNumberId: "", wabaId: "", displayPhone: "", accessToken: "" });
      const w = await api("/whatsapp/accounts"); setWaAccounts(w.accounts || []);
    } catch (e: any) { setWaErr(e?.data?.error || e?.message || "Failed to connect WhatsApp account. Check credentials/verification."); }
  };

  const removeWhatsapp = async (id: string) => {
    setWaErr(null); setWaMsg(null);
    try { await api(`/whatsapp/accounts/${id}`, { method: "DELETE" }); setWaMsg("WhatsApp account removed."); setWaAccounts(await (async()=>{ const w=await api("/whatsapp/accounts"); return w.accounts||[]; })()); }
    catch (e: any) { setWaErr(e.message || "Failed to remove account"); }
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
      <div><h1 className="text-2xl font-semibold">Settings, AI agent & connections</h1><p className="text-sm text-slate-500 mt-1">Configure your business constitution, governed autonomy, the AI agent, external AI/providers, and connections.</p></div>
      {msg && <div className="card p-3 bg-emerald-50 text-emerald-800 text-sm border-emerald-200">{msg}</div>}
      {err && <div className="card p-3 bg-rose-50 text-rose-800 text-sm border-rose-200">{err}</div>}

      <section className="card p-5 space-y-4 bg-gradient-to-br from-slate-50 to-teal-50/40">
        <div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">Business constitution & governed autonomy</h2><p className="text-sm text-slate-500 mt-1">Define how the AI operates: goals, guardrails, and what it may do autonomously vs. what requires your mandate. NEXUS acts within these bounds and escalates important decisions.</p></div><span className="badge bg-teal-50 text-teal-700 border border-teal-200">Trust by design</span></div>
        <div className="grid md:grid-cols-3 gap-3 text-sm">
          <div className="rounded-xl border bg-white p-3"><div className="font-medium">Outcomes & intent</div><div className="text-slate-500 mt-1">Set goals (leads, bookings, revenue, response quality) and let the system plan actions toward them within policy.</div></div>
          <div className="rounded-xl border bg-white p-3"><div className="font-medium">Guardrails</div><div className="text-slate-500 mt-1">Consent, brand voice, spend/risk limits, and approvals ensure actions stay safe, compliant, and reversible where possible.</div></div>
          <div className="rounded-xl border bg-white p-3"><div className="font-medium">Explain & audit</div><div className="text-slate-500 mt-1">Important actions are previewed with expected impact and rationale; decisions and outcomes are recorded in the trust trail.</div></div>
        </div>
        <div className="rounded-xl border bg-white p-3 text-sm text-slate-600">
          <div className="font-medium text-slate-800 mb-1">Autonomy posture (current)</div>
          <ul className="list-disc pl-5 space-y-1">
            <li>Routine, low-risk actions: <b>autonomous</b> (within policy).</li>
            <li>Publishing, broadcasts, ads/spend, high-risk actions: <b>{policy?.autoPublishContent && policy?.autoSendBroadcasts && policy?.autoManageAds ? "can be autonomous if enabled" : "approval-gated by default"}</b> (configurable below).</li>
            <li>Every important decision: <b>previewed, explainable, auditable</b> in Approvals.</li>
          </ul>
        </div>
      </section>

      <section className="card p-5 space-y-4">
        <h2 className="font-semibold">Autonomy controls & mandates</h2>
        {policy ? (<>
          <label className="flex items-center justify-between gap-4 p-3 border rounded-xl"><div><div className="font-medium">Auto-publish/schedule content</div><div className="text-sm text-slate-500">Allow content publishing/scheduling without approval (otherwise approval required).</div></div><input type="checkbox" checked={!!policy.autoPublishContent} onChange={e => setPolicy({ ...policy, autoPublishContent: e.target.checked })} /></label>
          <label className="flex items-center justify-between gap-4 p-3 border rounded-xl"><div><div className="font-medium">Auto-send broadcasts</div><div className="text-sm text-slate-500">Allow bulk/broadcast campaigns without approval (high impact).</div></div><input type="checkbox" checked={!!policy.autoSendBroadcasts} onChange={e => setPolicy({ ...policy, autoSendBroadcasts: e.target.checked })} /></label>
          <label className="flex items-center justify-between gap-4 p-3 border rounded-xl"><div><div className="font-medium">Auto-manage ads (within threshold)</div><div className="text-sm text-slate-500">Allow ad actions within spend threshold; launches/budget changes can still require approval by rules.</div></div><input type="checkbox" checked={!!policy.autoManageAds} onChange={e => setPolicy({ ...policy, autoManageAds: e.target.checked })} /></label>
          <div><label className="label">Approval spend threshold (cents)</label><input className="input max-w-xs" type="number" value={policy.approvalSpendThresholdCents ?? 0} onChange={e => setPolicy({ ...policy, approvalSpendThresholdCents: Number(e.target.value) })} /><p className="text-xs text-slate-500 mt-1">Actions/spend above this threshold require approval.</p></div>
          <div className="pt-2"><button className="btn-primary" onClick={save}>Save policy</button></div>
        </>) : <div className="text-sm text-slate-500">Policy unavailable.</div>}
      </section>

      <section className="card p-5 space-y-4">
        <div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">AI agent & external AI</h2><p className="text-sm text-slate-500 mt-1">Configure the AI agent and connect an external LLM provider (OpenAI, Anthropic, Ollama, or fallback). This is the agent used for replies/assist.</p></div><span className={`badge ${ai?.enabled ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-700'}`}>{ai?.enabled ? 'Enabled' : 'Disabled'}</span></div>
        {aiMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{aiMsg}</div>}
        {aiErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{aiErr}</div>}
        {ai ? (<>
          <div className="grid sm:grid-cols-2 gap-4">
            <label className="flex items-center gap-3 p-3 border rounded-xl"><input type="checkbox" checked={!!ai.enabled} onChange={e => setAi({ ...ai, enabled: e.target.checked })} /><div><div className="font-medium">Enable AI agent</div><div className="text-xs text-slate-500">Allow the agent to assist/respond per settings.</div></div></label>
            <label className="flex items-center gap-3 p-3 border rounded-xl"><input type="checkbox" checked={!!ai.autoReply} onChange={e => setAi({ ...ai, autoReply: e.target.checked })} /><div><div className="font-medium">Auto-reply</div><div className="text-xs text-slate-500">Automatically reply when safe/confident.</div></div></label>
            <div><label className="label">Provider</label><select className="input" value={ai.provider || "fallback"} onChange={e => setAi({ ...ai, provider: e.target.value })}><option value="fallback">Fallback (rules, no external AI)</option><option value="openai">OpenAI</option><option value="anthropic">Anthropic</option><option value="ollama">Ollama (local)</option></select></div>
            <div><label className="label">Model</label><input className="input" value={ai.model || ""} onChange={e => setAi({ ...ai, model: e.target.value })} placeholder="e.g. gpt-4o-mini, claude-3-5-sonnet, llama3.1" /></div>
            <div className="sm:col-span-2"><label className="label">Base URL (optional)</label><input className="input" value={ai.baseUrl || ""} onChange={e => setAi({ ...ai, baseUrl: e.target.value })} placeholder="Custom API endpoint (e.g. http://localhost:11434 for Ollama)" /></div>
            <div className="sm:col-span-2"><label className="label">API key (write-only, stored encrypted)</label>
              <div className="flex gap-2"><input className="input" type={showKey ? "text" : "password"} value={apiKeyInput} onChange={e => setApiKeyInput(e.target.value)} placeholder={ai.hasApiKey ? "API key configured — enter a new key to replace" : "Enter provider API key"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowKey(v => !v)}>{showKey ? "Hide" : "Show"}</button></div>
              <div className="flex items-center gap-3 mt-2 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={clearApiKey} onChange={e => setClearApiKey(e.target.checked)} /> Clear saved key</label><span className="text-xs text-slate-500">{ai.hasApiKey ? "A key is currently saved." : "No key saved."}</span></div>
            </div>
            <div><label className="label">Temperature</label><input className="input" type="number" step="0.1" min="0" max="2" value={ai.temperature ?? 0.7} onChange={e => setAi({ ...ai, temperature: Number(e.target.value) })} /></div>
            <div><label className="label">Handoff threshold</label><input className="input" type="number" min="0" max="100" value={ai.handoffThreshold ?? 40} onChange={e => setAi({ ...ai, handoffThreshold: Number(e.target.value) })} /></div>
            <div className="sm:col-span-2"><label className="label">System prompt</label><textarea className="input min-h-[90px]" value={ai.systemPrompt || ""} onChange={e => setAi({ ...ai, systemPrompt: e.target.value })} placeholder="Instructions for how the AI agent should behave…" /></div>
            <div className="sm:col-span-2"><label className="label">Business knowledge</label><textarea className="input min-h-[90px]" value={ai.knowledge || ""} onChange={e => setAi({ ...ai, knowledge: e.target.value })} placeholder="Products, services, policies, FAQs the agent can use…" /></div>
          </div>
          <div className="flex flex-wrap gap-2 pt-1"><button className="btn-primary" onClick={saveAi} disabled={savingAi}>{savingAi ? "Saving…" : "Save AI configuration"}</button></div>
          <div className="border-t pt-4">
            <h3 className="font-medium mb-2">Test agent</h3>
            <div className="flex gap-2"><input className="input" value={testText} onChange={e => setTestText(e.target.value)} /><button className="btn-secondary" onClick={runTest} disabled={testing || !testText.trim()}>{testing ? "Testing…" : "Run test"}</button></div>
            {testResult && (
              <div className="mt-3 rounded-xl border bg-slate-50 p-4 space-y-3 text-sm">
                <div className="flex flex-wrap gap-2">
                  {testResult.intent && <span className="badge bg-teal-50 text-teal-700 border border-teal-200">Intent: {testResult.intent}</span>}
                  {testResult.confidence != null && <span className="badge bg-slate-100 text-slate-700">Confidence: {typeof testResult.confidence === "number" ? `${Math.round(testResult.confidence * 100)}%` : String(testResult.confidence)}</span>}
                  {testResult.action && <span className="badge bg-blue-50 text-blue-700 border border-blue-200">Action: {testResult.action}</span>}
                  {typeof testResult.shouldHandoff === "boolean" && <span className={`badge ${testResult.shouldHandoff ? "bg-amber-100 text-amber-700" : "bg-emerald-100 text-emerald-700"}`}>{testResult.shouldHandoff ? "Handoff" : "No handoff"}</span>}
                </div>
                {(testResult.reply || testResult.message || testResult.response || testResult.text) && (
                  <div><div className="text-xs font-medium text-slate-500 mb-1">Reply</div><div className="whitespace-pre-wrap rounded-lg bg-white border p-3 text-slate-800">{String(testResult.reply || testResult.message || testResult.response || testResult.text)}</div></div>
                )}
                {testResult.reason && <div><div className="text-xs font-medium text-slate-500 mb-1">Reason</div><div className="text-slate-700">{String(testResult.reason)}</div></div>}
                {Array.isArray(testResult.suggestedReplies) && testResult.suggestedReplies.length > 0 && (
                  <div><div className="text-xs font-medium text-slate-500 mb-1">Suggested replies</div><div className="flex flex-wrap gap-2">{testResult.suggestedReplies.map((s: string, i: number) => <span key={i} className="rounded-lg bg-white border px-2 py-1 text-xs text-slate-700">{s}</span>)}</div></div>
                )}
                <details className="text-xs text-slate-500"><summary className="cursor-pointer hover:text-slate-700">Raw response</summary><pre className="mt-2 bg-slate-950 text-slate-100 rounded-xl p-3 overflow-auto max-h-64">{JSON.stringify(testResult, null, 2)}</pre></details>
              </div>
            )}
          </div>
        </>) : <div className="text-sm text-slate-500">AI configuration could not be loaded. Ensure you are signed in with permission to manage AI and the API is running.</div>}
      </section>

      <section className="card p-5 space-y-4">
        <div className="flex items-start justify-between gap-3"><div><h2 className="font-semibold">AI provider routing (multi-model, run simultaneously)</h2><p className="text-sm text-slate-500 mt-1">Assign different providers/models to different capabilities so you can use their strengths together (e.g. <b>Ollama</b> for chat/assist, <b>OpenAI</b> for ad copy/images, <b>Runway</b> for video). Each capability can have its own provider, model, base URL, and API key.</p></div><span className="badge bg-indigo-50 text-indigo-700 border border-indigo-200">Best-model-per-task</span></div>
        {capMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{capMsg}</div>}
        {capErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{capErr}</div>}
        <div className="grid lg:grid-cols-2 gap-4">
          {([
            { key: "chat", label: "Chat, inbox agent & assist", desc: "Replies, qualification, handoff decisions, and inbox copilot.", providers: [["fallback","Fallback (rules)"],["ollama","Ollama (local)"],["openai","OpenAI"],["anthropic","Anthropic"]] },
            { key: "content_text", label: "Content & ad copy generation", desc: "Campaign copy, hooks, CTAs, and text variants.", providers: [["fallback","Fallback (templates)"],["ollama","Ollama (local)"],["openai","OpenAI"],["anthropic","Anthropic"]] },
            { key: "image", label: "Image generation", desc: "Ad creatives and visuals from prompts (or self-hosted/OpenAI-compatible).", providers: [["openai_compatible","OpenAI / OpenAI-compatible (self-hosted)"],["runway","Runway"]] },
            { key: "video", label: "Video generation", desc: "Short ad videos/reels (async-capable providers like Runway).", providers: [["runway","Runway"],["openai_compatible","OpenAI-compatible video endpoint"]] },
          ] as const).map((cap) => {
            const v = capEdits[cap.key] || { provider: "", model: "", baseUrl: "", enabled: false, apiKey: "", clearApiKey: false, hasApiKey: false };
            return (
              <div key={cap.key} className="border rounded-xl p-4 space-y-3 bg-white">
                <div className="flex items-start justify-between gap-2"><div><div className="font-medium">{cap.label}</div><div className="text-xs text-slate-500 mt-0.5">{cap.desc}</div></div><label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!v.enabled} onChange={e => setCap(cap.key, { enabled: e.target.checked })} /> Enabled</label></div>
                <div className="grid sm:grid-cols-2 gap-3">
                  <div><label className="label">Provider</label><select className="input" value={v.provider || ""} onChange={e => setCap(cap.key, { provider: e.target.value })}>{cap.providers.map(p => <option key={p[0]} value={p[0]}>{p[1]}</option>)}</select></div>
                  <div><label className="label">Model</label><input className="input" value={v.model || ""} onChange={e => setCap(cap.key, { model: e.target.value })} placeholder={cap.key==="video"?"e.g. gen4_turbo":cap.key==="image"?"e.g. gpt-image-1 / model id":"e.g. llama3.1, gpt-4o-mini"} /></div>
                  <div className="sm:col-span-2"><label className="label">Base URL (optional / endpoint)</label><input className="input" value={v.baseUrl || ""} onChange={e => setCap(cap.key, { baseUrl: e.target.value })} placeholder={cap.key==="video"?"https://api.dev.runwayml.com (or compatible endpoint)":cap.key==="image"?"https://api.openai.com or self-hosted /v1/images endpoint":"http://localhost:11434 or provider API base"} /></div>
                  <div className="sm:col-span-2"><label className="label">API key (write-only, encrypted)</label>
                    <div className="flex gap-2"><input className="input" type={showCapKeys[cap.key] ? "text" : "password"} value={v.apiKey || ""} onChange={e => setCap(cap.key, { apiKey: e.target.value })} placeholder={v.hasApiKey ? "Key saved — enter new key to replace" : "Enter API key / token"} /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowCapKeys(s => ({ ...s, [cap.key]: !s[cap.key] }))}>{showCapKeys[cap.key] ? "Hide" : "Show"}</button></div>
                    <div className="flex items-center gap-3 mt-2 text-xs"><label className="flex items-center gap-2"><input type="checkbox" checked={!!v.clearApiKey} onChange={e => setCap(cap.key, { clearApiKey: e.target.checked })} /> Clear saved key</label><span className="text-slate-500">{v.hasApiKey ? "Key configured." : "No key saved."}{v.source ? ` · source: ${v.source}` : ""}</span></div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2 items-center"><button className="btn-primary" onClick={saveCapabilities} disabled={savingCaps}>{savingCaps ? "Saving…" : "Save provider routing"}</button><span className="text-xs text-slate-500">Tip: for creating ads, combine a strong LLM for strategy/copy, an image model for visuals, and Runway for video — NEXUS routes each task to the configured capability.</span></div>
      </section>

      <section className="card p-5 space-y-4">
        <div><h2 className="font-semibold">WhatsApp accounts (for inbox & broadcasts)</h2><p className="text-sm text-slate-500 mt-1">Connect your WhatsApp Cloud API number here. Required for WhatsApp broadcasts and live sending. Token is stored securely on the server.</p></div>
        {waMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{waMsg}</div>}
        {waErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{waErr}</div>}
        <div className="grid sm:grid-cols-2 gap-3">
          <div><label className="label">Phone Number ID <span className="text-red-500">*</span></label><input className="input" value={newWa.phoneNumberId} onChange={e => setNewWa({ ...newWa, phoneNumberId: e.target.value })} placeholder="Meta phone number ID" /></div>
          <div><label className="label">WABA ID (optional)</label><input className="input" value={newWa.wabaId} onChange={e => setNewWa({ ...newWa, wabaId: e.target.value })} placeholder="WhatsApp Business Account ID" /></div>
          <div><label className="label">Display phone (optional)</label><input className="input" value={newWa.displayPhone} onChange={e => setNewWa({ ...newWa, displayPhone: e.target.value })} placeholder="+263..." /></div>
          <div><label className="label">Access token <span className="text-red-500">*</span></label><div className="flex gap-2"><input className="input" type={showWaToken ? "text" : "password"} value={newWa.accessToken} onChange={e => setNewWa({ ...newWa, accessToken: e.target.value })} placeholder="Meta access token" /><button type="button" className="btn-secondary shrink-0" onClick={() => setShowWaToken(v => !v)}>{showWaToken ? "Hide" : "Show"}</button></div></div>
        </div>
        <button className="btn-primary" onClick={connectWhatsapp}>Connect WhatsApp account</button>
        <div className="overflow-auto border rounded-xl">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Phone / ID</th><th>WABA</th><th>Status</th><th>Verified</th><th></th></tr></thead><tbody>
            {waAccounts.map((a: any) => (<tr key={a.id} className="border-t"><td className="p-3"><div className="font-medium">{a.displayPhone || "—"}</div><div className="text-xs font-mono text-slate-500">{a.phoneNumberId}</div></td><td className="font-mono text-xs">{a.wabaId || "—"}</td><td><span className="badge bg-slate-100 text-slate-700">{a.status}</span></td><td><span className={`badge ${a.verified ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{a.verified ? "Verified" : "Unverified"}</span></td><td><button className="text-xs text-red-600 hover:underline" onClick={() => removeWhatsapp(a.id)}>Remove</button></td></tr>))}
            {waAccounts.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-500">No WhatsApp accounts connected.</td></tr>}
          </tbody></table>
        </div>
      </section>

      <section className="card p-5 space-y-4">
        <div><h2 className="font-semibold">Channel accounts (Meta & others)</h2><p className="text-sm text-slate-500 mt-1">Register channel/account IDs for Messenger, Instagram, Facebook, etc. Live messaging requires provider credentials/webhooks configured on the backend.</p></div>
        {chMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{chMsg}</div>}
        {chErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{chErr}</div>}
        <div className="grid sm:grid-cols-4 gap-3 items-end">
          <div><label className="label">Channel</label><select className="input" value={newCh.channel} onChange={e => setNewCh({ ...newCh, channel: e.target.value })}><option value="messenger">Messenger</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="whatsapp">WhatsApp (generic)</option><option value="email">Email</option><option value="sms">SMS</option><option value="webchat">Webchat</option></select></div>
          <div><label className="label">Name (optional)</label><input className="input" value={newCh.name} onChange={e => setNewCh({ ...newCh, name: e.target.value })} placeholder="e.g. Main Page" /></div>
          <div><label className="label">External/account ID</label><input className="input" value={newCh.externalId} onChange={e => setNewCh({ ...newCh, externalId: e.target.value })} placeholder="Page ID / handle" /></div>
          <button className="btn-primary" onClick={addChannel}>Save account</button>
        </div>
        <div className="overflow-auto border rounded-xl">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Channel</th><th>Name</th><th>External ID</th><th>Status</th></tr></thead><tbody>
            {channels.map((c: any) => (<tr key={c.id} className="border-t"><td className="p-3 font-medium">{c.channel}</td><td>{c.name || "—"}</td><td className="font-mono text-xs">{c.externalId || c.external_id || "—"}</td><td><span className="badge bg-slate-100 text-slate-700">{c.status}</span></td></tr>))}
            {channels.length === 0 && <tr><td colSpan={4} className="p-4 text-slate-500">No channel accounts saved yet.</td></tr>}
          </tbody></table>
        </div>
      </section>

      <section className="card p-5 space-y-4">
        <div><h2 className="font-semibold">API keys & external integrations</h2><p className="text-sm text-slate-500 mt-1">Create scoped API keys for external systems or AI clients. MCP is available at <code>/mcp</code> (server endpoint) using API key auth.</p></div>
        {keyMsg && <div className="rounded-lg bg-emerald-50 text-emerald-800 text-sm px-3 py-2 border border-emerald-200">{keyMsg}</div>}
        {keyErr && <div className="rounded-lg bg-rose-50 text-rose-800 text-sm px-3 py-2 border border-rose-200">{keyErr}</div>}
        {createdSecret && <div className="rounded-lg bg-amber-50 border border-amber-200 p-3"><div className="text-sm font-medium text-amber-900">New API key secret (copy now)</div><code className="block mt-1 text-xs break-all bg-white border rounded p-2">{createdSecret}</code></div>}
        <div className="grid sm:grid-cols-2 gap-3">
          <div><label className="label">Key name</label><input className="input" value={newKey.name} onChange={e => setNewKey({ ...newKey, name: e.target.value })} placeholder="e.g. Zapier integration" /></div>
          <div><label className="label">Scopes</label><div className="flex flex-wrap gap-2">{API_SCOPES.map(s => <label key={s} className={`text-xs px-2 py-1 rounded-lg border cursor-pointer ${newKey.scopes.includes(s) ? "bg-teal-50 border-teal-300 text-teal-800" : "bg-white"}`}><input type="checkbox" className="mr-1" checked={newKey.scopes.includes(s)} onChange={() => toggleScope(s)} />{s}</label>)}</div></div>
        </div>
        <button className="btn-primary" onClick={createApiKey}>Create API key</button>
        <div className="overflow-auto border rounded-xl">
          <table className="w-full text-sm"><thead className="bg-slate-50 text-slate-500 text-left"><tr><th className="p-3">Name</th><th>Prefix/ID</th><th>Scopes</th><th>Status</th><th></th></tr></thead><tbody>
            {apiKeys.map((k: any) => (<tr key={k.id} className="border-t"><td className="p-3 font-medium">{k.name}</td><td className="font-mono text-xs">{k.keyPrefix || k.prefix || k.id?.slice(0,8)}</td><td className="text-xs text-slate-600">{Array.isArray(k.scopes) ? k.scopes.join(", ") : "—"}</td><td><span className={`badge ${k.revokedAt ? "bg-rose-100 text-rose-700" : "bg-emerald-100 text-emerald-700"}`}>{k.revokedAt ? "Revoked" : "Active"}</span></td><td>{!k.revokedAt && <button className="text-xs text-red-600 hover:underline" onClick={() => revokeApiKey(k.id)}>Revoke</button>}</td></tr>))}
            {apiKeys.length === 0 && <tr><td colSpan={5} className="p-4 text-slate-500">No API keys yet.</td></tr>}
          </tbody></table>
        </div>
      </section>
    </div>
  );
}