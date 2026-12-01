"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, formatDate } from "@/lib/api";
import { Alert, EmptyState, LoadingState } from "@/components/ui";
import { currentAiDraft } from '@/lib/inbox-drafts';
import { currentOrg, useAuth } from '@/lib/auth';
import { conversationIdFromSearch } from '@/lib/inbox-deep-link';

type Conversation = {
  id: string; contactName?: string | null; contactPhone?: string | null; contactWaId?: string | null;
  channel?: string | null; status?: string | null; automationPaused?: boolean; lastMessagePreview?: string | null;
  lastMessageAt?: string | null; lastInboundAt?: string | null;
};
type Message = {
  id?: string; createdAt?: string; status?: string; direction?: string; sender?: string; body?: string | null; type?: string;
  metadata?: { mode?: string } | null; providerMessageId?: string | null;
  deliveryFailure?: { code?: string | number; message?: string } | null;
  [k: string]: unknown;
};
type ConversationDetail = { id?: string; conversation?: Conversation & { messages?: Message[] }; messages?: Message[]; [k: string]: unknown };
type AssistResult = {
  snapshotId?: string; intent?: string; confidence?: string | number; provider?: string; fallback?: boolean;
  summary?: string; nextBestAction?: string; reasoning?: string;
  suggestedReplies?: string[]; opportunities?: string[]; risks?: string[]; keyFacts?: string[];
  [k: string]: unknown;
};
type AssistResponse = { assist?: AssistResult } & AssistResult;
type OrderItem = { name?: string; [k: string]: unknown };
type Order = { id: string; status?: string; totalCents?: number; currency?: string; items?: OrderItem[] };
type OrdersResponse = { orders?: Order[] };
type SavedTemplate = { id: string; name?: string; languageCode?: string; status?: string };
type TemplatesResponse = { items?: SavedTemplate[] };
type ConversationsResponse = { conversations?: Conversation[]; items?: Conversation[] };

function getErrorMessage(e: unknown, fallback = "Request failed") {
  if (e && typeof e === "object") {
    const obj = e as { message?: unknown; data?: { error?: unknown } };
    if (typeof obj.data?.error === "string") return obj.data.error;
    if (typeof obj.message === "string") return obj.message;
  }
  return fallback;
}

export default function InboxPage() {
  const { auth } = useAuth();
  const organizationId = auth ? currentOrg(auth)?.organizationId : null;
  const organizationRef = useRef(organizationId);
  organizationRef.current = organizationId;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const [assist, setAssist] = useState<AssistResult | null>(null);
  const [selectedSuggestion, setSelectedSuggestion] = useState<{ index: number; text: string; snapshotId?: string } | null>(null);
  const [assistRated, setAssistRated] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [channelFilter, setChannelFilter] = useState<string>("whatsapp");
  const [composeMode, setComposeMode] = useState<"reply" | "template">("reply");
  const [tplName, setTplName] = useState("");
  const [tplLang, setTplLang] = useState("en_US");
  const [savedTemplates, setSavedTemplates] = useState<SavedTemplate[]>([]);
  const selectedRef = useRef<string | null>(null);
  const usedDrafts = useRef(new Set<string>());
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const [syncError, setSyncError] = useState<string | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderName, setOrderName] = useState("");
  const [orderPrice, setOrderPrice] = useState("");
  const [orderCurrency, setOrderCurrency] = useState("USD");
  const [orderError, setOrderError] = useState<string | null>(null);
  const orderRequest = useRef<{ fingerprint: string; key: string } | null>(null);
  const loadOrders = async (id: string) => {
    const requestedOrg = organizationId;
    try {
      const result = await api<OrdersResponse>(`/conversations/${id}/orders`);
      if (organizationRef.current === requestedOrg && selectedRef.current === id) { setOrders(result.orders || []); setOrderError(null); }
    } catch { if (organizationRef.current === requestedOrg && selectedRef.current === id) setOrderError("Orders unavailable. Inventory read permission is required."); }
  };
  const createStaffOrder = async () => {
    if (!selected || busy) return;
    const id = selected;
    const cents = Number(orderPrice);
    if (!orderName.trim() || !Number.isSafeInteger(cents) || cents < 0 || cents > 2_000_000_000) { setOrderError("Enter a description and a valid whole-number amount in minor currency units."); return; }
    const payload = { conversationId: id, status: "draft", currency: orderCurrency, items: [{ name: orderName.trim(), quantity: 1, unitPriceCents: cents }] };
    const fingerprint = JSON.stringify(payload);
    if (orderRequest.current?.fingerprint !== fingerprint) orderRequest.current = { fingerprint, key: crypto.randomUUID() };
    setBusy(true); setOrderError(null);
    try {
      await api("/orders", { method: "POST", headers: { "idempotency-key": orderRequest.current.key }, body: fingerprint });
      orderRequest.current = null; setOrderName(""); setOrderPrice("");
      await loadOrders(id);
      setNotice("Draft order recorded. No payment, booking, or customer message was created.");
    } catch { setOrderError("Could not record the order. Check inventory manage permission and retry; the same request is safe to retry."); }
    finally { setBusy(false); }
  };
  const updateStaffOrder = async (id: string, status: string) => {
    if (!selected || busy || !window.confirm(`Record order as ${status}? This records a staff-reported outcome, not a payment or booking.`)) return;
    setBusy(true); setOrderError(null);
    try { await api(`/orders/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }); await loadOrders(selected); }
    catch { setOrderError("Could not update order. Check permissions, stock, and allowed status transition."); }
    finally { setBusy(false); }
  };

  const load = useCallback(async () => {
    const requestedOrg = organizationId;
    setLoading(true); setErr(null);
    try {
      const params = new URLSearchParams({ limit: "50" });
      if (statusFilter) params.set("status", statusFilter);
      if (channelFilter) params.set("channel", channelFilter);
      const res = await api<ConversationsResponse>(`/conversations?${params.toString()}`);
      if (organizationRef.current === requestedOrg) setConversations(res.conversations || res.items || []);
    }
    catch (e: unknown) { if (organizationRef.current === requestedOrg) setErr(getErrorMessage(e)); } finally { if (organizationRef.current === requestedOrg) setLoading(false); }
  }, [channelFilter, organizationId, statusFilter]);

  const openConv = async (id: string) => {
    const requestedOrg = organizationId;
    const switched = selectedRef.current !== id;
    if (switched) { setOrders([]); setOrderName(""); setOrderPrice(""); setOrderError(null); orderRequest.current = null; }
    selectedRef.current = id;
    if (switched) setText('');
    setSelected(id); setAssist(null); setDetail(null); setSelectedSuggestion(null); setAssistRated(null); setNotice(null); setErr(null); setComposeMode("reply");
    if (switched && window.matchMedia("(max-width: 1279px)").matches) window.scrollTo({ top: 0, behavior: "auto" });
    void loadOrders(id);
    try { const res = await api<ConversationDetail>(`/conversations/${id}?limit=50`); if (organizationRef.current === requestedOrg && selectedRef.current === id) setDetail(res); }
    catch (e: unknown) { if (organizationRef.current === requestedOrg && selectedRef.current === id) setErr(getErrorMessage(e)); }
  };

  const getAssist = async () => {
    if (!selected) return; setBusy(true); setErr(null); setNotice(null);
    const requestedId = selected;
    try {
      const res = await api<AssistResponse>(`/conversations/${selected}/assist`);
      if (selectedRef.current !== requestedId) return;
      const result = res.assist || res;
      setAssist(result);
      const first = result.suggestedReplies?.[0];
      if (first && !textRef.current.trim()) {
        // Never overwrite text entered while the AI request was running.
        setText(first);
        setSelectedSuggestion({index:0,text:first,snapshotId:result.snapshotId});
        setNotice('AI draft placed in the reply field. Review/edit it, then click Send.');
        setComposeMode('reply');
        composerRef.current?.focus();
      } else {
        setNotice('Your typed reply was kept. Select an AI suggestion below if you want to replace it.');
      }
      setAssistRated(null);
    } catch (e: unknown) { setErr(getErrorMessage(e)); }
    finally { setBusy(false); }
  };

  const captureFeedback = async (payload: Record<string, unknown>, silent = false) => {
    if (!selected) return;
    try {
      await api("/learning/feedback", { method: "POST", body: JSON.stringify({ conversationId: selected, ...payload }) });
      if (!silent) setNotice("Feedback captured for governed learning.");
    } catch (e: unknown) {
      // best-effort: never block the operator, but do not hide failures
      if (!silent) setErr(getErrorMessage(e, "Feedback could not be saved. Your operator action was not blocked."));
    }
  };

  const rateAssist = async (signal: "helpful" | "not_helpful") => {
    if (!assist?.snapshotId) return;
    setAssistRated(signal);
    await captureFeedback({ kind: "assist_rating", signal, assistSnapshotId: assist.snapshotId, details: { intent: assist.intent, confidence: assist.confidence, provider: assist.provider, fallback: assist.fallback } });
  };

  const pickSuggestion = (s: string, i: number) => {
    setText(s);
    setSelectedSuggestion({ index: i, text: s, snapshotId: assist?.snapshotId });
    setComposeMode("reply");
  };

  const send = async () => {
    if (!selected || busy) return; const msg = text.trim(); if (!msg) return;
    const submittedText = text;
    const submittedSuggestion = selectedSuggestion;
    // A saved draft must not immediately refill the composer after Send.
    messages.filter((m) => m.status === 'draft').forEach((m) => { if (m.id) usedDrafts.current.add(m.id); });
    setText(''); setSelectedSuggestion(null);
    setBusy(true); setErr(null); setNotice(null);
    try {
      if (selectedSuggestion?.snapshotId) {
        const edited = msg !== selectedSuggestion.text;
        await api(`/conversations/${selected}/assist/reply`, {
          method: "POST",
          body: JSON.stringify({ text: msg, suggestionIndex: selectedSuggestion.index, snapshotId: selectedSuggestion.snapshotId }),
        });
        await captureFeedback(edited
          ? { kind: "reply_correction", signal: "edited", assistSnapshotId: selectedSuggestion.snapshotId, originalText: selectedSuggestion.text, finalText: msg, details: { suggestionIndex: selectedSuggestion.index } }
          : { kind: "assist_used", signal: "used", assistSnapshotId: selectedSuggestion.snapshotId, originalText: selectedSuggestion.text, finalText: msg, details: { suggestionIndex: selectedSuggestion.index } }, true);
        if (edited) setNotice("Reply queued and correction captured (can inform governed learning).");
      } else {
        await api(`/conversations/${selected}/reply`, { method: "POST", body: JSON.stringify({ text: msg }) });
      }
      await openConv(selected);
      await load();
    } catch (e: unknown) {
      setText(current => current.trim() ? current : submittedText);
      if (!textRef.current.trim()) setSelectedSuggestion(submittedSuggestion);
      setErr(getErrorMessage(e, "Failed to send"));
    }
    finally { setBusy(false); }
  };

  const sendTemplate = async () => {
    if (!selected) return;
    const name = tplName.trim();
    const lang = tplLang.trim() || "en_US";
    if (!name) { setErr("Template name is required."); return; }
    setBusy(true); setErr(null); setNotice(null);
    try {
      await api(`/conversations/${selected}/template`, { method: "POST", body: JSON.stringify({ name, languageCode: lang }) });
      setNotice(`Template "${name}" queued. This does not confirm delivery.`);
      setTplName("");
      await openConv(selected);
      await load();
    } catch (e: unknown) { setErr(getErrorMessage(e, "Failed to send template")); }
    finally { setBusy(false); }
  };

  const logOutcome = async (outcome: string, label: string) => {
    await captureFeedback({ kind: "outcome", signal: outcome, outcome, details: { label } });
  };

  const handoff = async () => {
    if (!selected) return; setBusy(true); setErr(null);
    try {
      await api(`/conversations/${selected}/handoff`, { method: "POST", body: JSON.stringify({ reason: "Manual handoff from inbox" }) });
      await logOutcome("handoff", "Handed off to human");
      setNotice("Conversation handed off to a human (outcome captured).");
      await openConv(selected); await load();
    } catch (e: unknown) { setErr(getErrorMessage(e)); } finally { setBusy(false); }
  };

  const closeConversation = async () => {
    if (!selected) return; setBusy(true); setErr(null);
    try {
      await api(`/conversations/${selected}/close`, { method: "POST", body: JSON.stringify({}) });
      await logOutcome("resolved", "Closed/resolved");
      setNotice("Conversation closed and outcome captured.");
      await openConv(selected); await load();
    } catch (e: unknown) { setErr(getErrorMessage(e)); } finally { setBusy(false); }
  };

  const resume = async () => {
    if (!selected) return; setBusy(true); setErr(null);
    try {
      await api(`/conversations/${selected}/resume`, { method: "POST", body: JSON.stringify({}) });
      setNotice("AI automation resumed for this conversation.");
      await openConv(selected); await load();
    } catch (e: unknown) { setErr(getErrorMessage(e)); } finally { setBusy(false); }
  };

  useEffect(() => {
    selectedRef.current = null;
    setConversations([]); setSelected(null); setDetail(null); setAssist(null); setOrders([]); setText("");
    const target = conversationIdFromSearch(window.location.search);
    if (organizationId && target) void openConv(target);
    // Review links only fetch a tenant-authorized conversation; they never send or resume.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [organizationId]);
  useEffect(() => { if (organizationId) void load(); }, [organizationId, load]);
  useEffect(() => {
    if (!selected) return;
    let cancelled = false;
    let running = false;
    const refresh = async () => {
      if (running || document.hidden) return;
      running = true;
      try {
        const res = await api<ConversationDetail>(`/conversations/${selected}?limit=50`);
        if (!cancelled && selectedRef.current === selected) { setDetail(res); setSyncError(null); }
      } catch {
        if (!cancelled) setSyncError('Live status refresh failed. Check the API connection; queued does not mean delivered.');
      } finally { running = false; }
    };
    const timer = window.setInterval(refresh, 3000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [selected]);
  useEffect(() => {
    (async () => {
      try { const r = await api<TemplatesResponse>("/whatsapp/templates?limit=100"); setSavedTemplates(r.items || []); }
      catch (e: unknown) { setErr(getErrorMessage(e, "Could not load saved WhatsApp templates. You can still enter a template name manually.")); }
    })();
  }, []);
  const messages = useMemo<Message[]>(() => detail?.messages || detail?.conversation?.messages || [], [detail]);
  const conv = (detail?.conversation || (detail?.id ? (detail as unknown as Conversation) : conversations.find(c => c.id === selected))) as Conversation | undefined;

  useEffect(() => {
    if (!selected || busy || text.trim()) return;
    const draft = currentAiDraft(messages as unknown as Parameters<typeof currentAiDraft>[0]);
    if (!draft || usedDrafts.current.has(draft.id)) return;
    usedDrafts.current.add(draft.id);
    setText(draft.body ?? ""); setComposeMode('reply'); setSelectedSuggestion(null);
    setNotice('AI draft placed in your reply field—not sent. Edit it, then click Send.');
  }, [messages, selected, text, busy]);

  const windowInfo = useMemo(() => {
    const t = conv?.lastInboundAt ? new Date(conv.lastInboundAt).getTime() : NaN;
    if (!Number.isFinite(t)) return { known: false, open: false, text: "Service window unknown (no inbound message recorded yet). Use an approved template if required." };
    const open = (Date.now() - t) < 24 * 3600 * 1000;
    return { known: true, open, text: open ? "Within 24-hour customer service window — you can send a free-form reply (subject to consent/rules)." : "Outside 24-hour service window — send an approved WhatsApp template to message the customer." };
  }, [conv?.lastInboundAt]);

  const statusBadge = (s: string) => s === "queued" ? "bg-slate-100 text-slate-700" : s === "sent" ? "bg-blue-100 text-blue-700" : s === "delivered" ? "bg-emerald-100 text-emerald-700" : s === "read" ? "bg-teal-100 text-teal-700" : s === "failed" ? "bg-rose-100 text-rose-700" : s === "received" ? "bg-slate-100 text-slate-700" : "bg-slate-100 text-slate-600";
  const showList = () => {
    selectedRef.current = null;
    setSelected(null); setDetail(null); setAssist(null); setErr(null); setSyncError(null);
    window.scrollTo({ top: 0, behavior: "auto" });
  };
  const conversationActions = () => <div className="flex flex-wrap gap-2">
    <button className="btn-secondary text-xs" onClick={getAssist} disabled={busy}>{busy ? 'Working...' : 'Draft reply with AI'}</button>
    <button className="btn-secondary text-xs" onClick={handoff} disabled={busy}>Handoff</button>
    {conv?.automationPaused && <button className="btn-secondary text-xs" onClick={resume} disabled={busy}>Resume AI</button>}
    <button className="btn-secondary text-xs" onClick={closeConversation} disabled={busy}>Close/Resolved</button>
  </div>;

  return (
    <div className="grid min-w-0 gap-4 xl:min-h-[70vh] xl:grid-cols-[360px_minmax(0,1fr)] xl:gap-6">
      <section className={`card min-w-0 flex-col p-3 ${selected ? 'hidden xl:flex' : 'flex'}`} aria-label="Conversations">
        <div className="flex items-center justify-between p-2"><h1 className="font-semibold">Inbox (WhatsApp)</h1><button className="text-sm text-teal-700 hover:underline" onClick={load}>Refresh</button></div>
        <p className="text-xs text-slate-500 px-2 pb-2">See and respond to customer conversations from your connected channels (WhatsApp shown by default). Replies follow consent, service-window, and safety rules.</p>
        <div className="px-2 pb-2 grid grid-cols-2 gap-2">
          <select className="input text-sm py-1.5" value={channelFilter} onChange={e => setChannelFilter(e.target.value)} aria-label="Filter by channel">
            <option value="whatsapp">WhatsApp</option>
            <option value="">All channels</option>
          </select>
          <select className="input text-sm py-1.5" value={statusFilter} onChange={e => setStatusFilter(e.target.value)} aria-label="Filter by status">
            <option value="">All statuses</option>
            <option value="open">Open</option>
            <option value="pending">Pending</option>
            <option value="handoff">Handoff</option>
            <option value="closed">Closed</option>
          </select>
        </div>
        {err && !selected ? <Alert variant="error" className="mx-2 mb-2" dismissible onDismiss={() => setErr(null)}>{err}</Alert> : null}
        <div className="max-h-[calc(100dvh-19rem)] min-h-52 flex-1 space-y-1 overflow-y-auto overscroll-contain xl:max-h-none">
          {loading && <LoadingState label="Loading conversations..." className="py-8" />}
          {!loading && conversations.length === 0 && !err && (
            <EmptyState
              className="py-8"
              title="No conversations yet"
              description="Connect WhatsApp in Settings and inbound customer messages will appear here."
              action={<a href="/settings" className="text-sm font-medium text-teal-700 underline">Open settings</a>}
            />
          )}
          {!loading && conversations.length === 0 && err && (
            <EmptyState
              className="py-8"
              title="Could not load conversations"
              description="Check your connection or permissions, then try Refresh."
              action={<button type="button" className="btn-secondary text-xs" onClick={load}>Retry</button>}
            />
          )}
          {conversations.map((c) => (
            <button key={c.id} disabled={busy} onClick={() => openConv(c.id)} className={`min-h-16 w-full rounded-xl border p-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${selected === c.id ? 'bg-teal-50 border-teal-200' : 'bg-white hover:bg-slate-50 border-transparent'}`}>
              <div className="flex items-center justify-between gap-2"><div className="font-medium text-sm truncate">{c.contactName || c.contactPhone || c.contactWaId || 'Contact'}</div><span className="text-[11px] text-slate-500 uppercase">{c.channel || 'whatsapp'}</span></div>
              {(c.contactPhone || c.contactWaId) && <div className="text-[11px] text-slate-500 truncate mt-0.5">{c.contactPhone || c.contactWaId}</div>}
              <div className="text-xs text-slate-600 truncate mt-1">{c.lastMessagePreview || 'No messages yet'}</div>
              <div className="flex items-center gap-2 mt-2 flex-wrap">{c.status && <span className={`badge ${c.status === 'handoff' ? 'bg-rose-100 text-rose-700' : c.status === 'open' ? 'bg-emerald-100 text-emerald-700' : c.status === 'pending' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-700'}`}>{c.status}</span>}{c.automationPaused && <span className="badge bg-amber-100 text-amber-700">paused</span>}{c.lastMessageAt && <span className="text-[10px] text-slate-400">{formatDate(c.lastMessageAt)}</span>}</div>
            </button>
          ))}
        </div>
      </section>

      <section className={`card min-w-0 flex-col overflow-hidden p-0 ${selected ? 'flex' : 'hidden xl:flex'} xl:min-h-[70vh]`} aria-label="Conversation detail">
        {!selected ? (
          <div className="flex-1 flex items-center justify-center text-slate-500 p-8 text-center"><div><div className="font-medium text-slate-800">Select a conversation</div><div className="text-sm mt-1 max-w-md">View your WhatsApp/customer messages here, reply safely (or send approved templates outside the 24h window), use AI assist, hand off when needed, and capture feedback/outcomes for governed improvement.</div></div></div>
        ) : (
          <>
            <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <button type="button" onClick={showList} className="mb-3 inline-flex min-h-10 items-center gap-2 text-sm font-medium text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 xl:hidden" aria-label="Back to conversations"><span aria-hidden="true">←</span> All conversations</button>
                <div className="truncate font-semibold">{conv?.contactName || conv?.contactPhone || conv?.contactWaId || 'Conversation'}</div>
                <div className="break-words text-xs text-slate-600">{(conv?.channel || 'whatsapp').toUpperCase()} · {conv?.status || 'open'}{conv?.automationPaused ? ' · AI paused' : ''}{conv?.contactPhone || conv?.contactWaId ? ` · ${conv.contactPhone || conv.contactWaId}` : ''}</div>
                <div className={`text-xs mt-1 ${windowInfo.open ? 'text-emerald-700' : 'text-amber-700'}`}>{windowInfo.text}</div>
              </div>
              <div className="hidden xl:block">{conversationActions()}</div>
            </div>
            <details className="border-b px-4 py-3 xl:hidden"><summary className="min-h-10 cursor-pointer py-2 text-sm font-semibold text-teal-800">Conversation actions</summary><div className="pb-2 pt-1">{conversationActions()}</div></details>
            {notice && <Alert variant="success" className="mx-4 mt-3" dismissible onDismiss={() => setNotice(null)}>{notice}</Alert>}
            {err && <Alert variant="error" className="mx-4 mt-3" dismissible onDismiss={() => setErr(null)}>{err}</Alert>}
            {syncError && <Alert variant="warning" className="mx-4 mt-3" dismissible onDismiss={() => setSyncError(null)}>{syncError}</Alert>}
            <details className="m-4 rounded-lg border p-3">
              <summary className="cursor-pointer font-medium text-sm">Staff orders and outcomes ({orders.length})</summary>
              <p className="text-xs text-slate-500 mt-2">Retail products, service requests, or general work. Records only: no payment processing, appointment reservation, or automatic customer message. Contact and campaign linkage are inherited from this conversation.</p>
              {orderError && <Alert variant="error" className="mt-2" dismissible onDismiss={() => setOrderError(null)}>{orderError}</Alert>}
              <form className="grid sm:grid-cols-3 gap-2 mt-3" onSubmit={e => { e.preventDefault(); void createStaffOrder(); }}>
                <label className="text-xs">Product / service / request<input className="input" required maxLength={200} value={orderName} onChange={e => setOrderName(e.target.value)} /></label>
                <label className="text-xs">Amount in minor units (e.g. 2500 = USD 25)<input className="input" type="number" required min={0} max={2000000000} step={1} value={orderPrice} onChange={e => setOrderPrice(e.target.value)} /></label>
                <label className="text-xs">Currency<input className="input" required pattern="[A-Z]{3}" maxLength={3} value={orderCurrency} onChange={e => setOrderCurrency(e.target.value.toUpperCase())} /></label>
                <button className="btn-secondary text-xs" disabled={busy} type="submit">Record draft order</button>
              </form>
              <ul className="mt-3 space-y-2">{orders.map(order => <li key={order.id} className="border-t pt-2 text-sm">
                <div>{(order.items || []).map((item) => item.name).join(", ")} · {order.totalCents} {order.currency} minor units · <b>{order.status}</b></div>
                <div className="flex flex-wrap gap-2 mt-1">{["pending", "paid", "fulfilled", "cancelled", "refunded"].filter(status => status !== order.status && (!(order.status === "paid" || order.status === "fulfilled") || status !== "pending")).map(status => <button key={status} className="btn-secondary text-xs" disabled={busy} onClick={() => updateStaffOrder(order.id, status)}>Record {status}</button>)}</div>
              </li>)}</ul>
              <a className="text-xs underline text-teal-700" href="/orders">Full orders and inventory-linked items</a>
            </details>
            <div className="flex-1 overflow-auto p-4 space-y-3 bg-slate-50/40">
              {selected && !detail && !err ? <LoadingState label="Loading messages..." /> : null}
              {detail && messages.length === 0 ? <EmptyState title="No messages yet" description="Messages for this conversation will appear here." className="py-8" /> : null}
              {[...messages].reverse().filter((m) => m.status !== 'draft').map((m) => (
                 <div key={m.id || `${m.createdAt ?? "msg"}-${Math.random()}`} className={`max-w-[90%] min-w-0 rounded-2xl border px-3 py-2 text-sm sm:max-w-[85%] sm:px-4 ${m.direction === 'outbound' ? 'ml-auto bg-teal-700 text-white border-teal-700' : 'bg-white text-slate-800'}`}>
                   <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{m.body || `[${m.type || 'message'}]`}</div>
                  <div className={`text-[11px] mt-1 flex flex-wrap gap-1 items-center ${m.direction === 'outbound' ? 'text-teal-100' : 'text-slate-400'}`}>
                    <span>{m.sender || m.direction}</span>
                    {m.status && <span className={`px-1.5 py-0.5 rounded ${m.direction === 'outbound' ? 'bg-teal-800/60 text-teal-50' : statusBadge(m.status)}`}>{m.direction === 'outbound' && (m.metadata?.mode === 'log' || m.providerMessageId?.startsWith('log_')) ? 'Simulated—not delivered' : m.status === 'sent' && m.direction === 'outbound' ? 'Sent to Meta—not yet confirmed delivered' : m.status}</span>}
                    <span>{formatDate(m.createdAt)}</span>
                  </div>
                  {m.deliveryFailure && <Alert variant="error" className="mt-2" title={`Delivery error ${m.deliveryFailure.code}`}>{m.deliveryFailure.message}</Alert>}
                </div>
              ))}
            </div>
            {assist && (
              <div className="border-t bg-white p-4 space-y-3">
                <div className="flex items-center justify-between gap-2 flex-wrap"><div className="font-medium text-sm">AI assist</div><div className="flex items-center gap-2 flex-wrap"><span className="badge bg-slate-100 text-slate-700">{assist.intent} · {assist.confidence}{assist.fallback ? " · fallback" : ""}</span>{assist.snapshotId && <div className="flex items-center gap-1 text-xs"><span className="text-slate-500">Useful?</span><button className={`px-2 py-1 rounded border ${assistRated==='helpful'?'bg-emerald-50 border-emerald-300 text-emerald-700':'hover:bg-slate-50'}`} onClick={()=>rateAssist('helpful')} disabled={!!assistRated}>Yes</button><button className={`px-2 py-1 rounded border ${assistRated==='not_helpful'?'bg-rose-50 border-rose-300 text-rose-700':'hover:bg-slate-50'}`} onClick={()=>rateAssist('not_helpful')} disabled={!!assistRated}>No</button></div>}</div></div>
                <div className="text-sm text-slate-700"><b>Summary:</b> {assist.summary}</div>
                <div className="text-sm text-slate-700"><b>Next best action:</b> {assist.nextBestAction}</div>
                {Array.isArray(assist.opportunities) && assist.opportunities.length > 0 && (
                  <div className="text-sm text-emerald-800"><b>Opportunities:</b>
                    <ul className="list-disc pl-5 mt-1 space-y-0.5">{assist.opportunities.map((o: string, i: number) => <li key={i}>{o}</li>)}</ul>
                  </div>
                )}
                {Array.isArray(assist.risks) && assist.risks.length > 0 && (
                  <div className="text-sm text-rose-800"><b>Risks:</b>
                    <ul className="list-disc pl-5 mt-1 space-y-0.5">{assist.risks.map((r: string, i: number) => <li key={i}>{r}</li>)}</ul>
                  </div>
                )}
                {Array.isArray(assist.keyFacts) && assist.keyFacts.length > 0 && (
                  <div className="text-sm text-slate-700"><b>Key facts:</b>
                    <ul className="list-disc pl-5 mt-1 space-y-0.5">{assist.keyFacts.map((k: string, i: number) => <li key={i}>{k}</li>)}</ul>
                  </div>
                )}
                {assist.reasoning && <div className="text-xs text-slate-500"><b>Reasoning:</b> {assist.reasoning}</div>}
                <div>
                  <div className="text-sm font-medium text-slate-700 mb-1">Suggested replies</div>
                  <div className="flex flex-wrap gap-2">{(assist.suggestedReplies || []).map((s: string, i: number) => (<button key={i} className={`btn-secondary text-xs text-left ${selectedSuggestion?.index===i && selectedSuggestion?.snapshotId===assist.snapshotId ? 'ring-2 ring-teal-400' : ''}`} onClick={() => pickSuggestion(s, i)} title={s}>{s.slice(0, 90)}{s.length > 90 ? '...' : ''}</button>))}</div>
                  {selectedSuggestion && <div className="text-xs text-slate-500 mt-2">Suggestion selected — edit if needed before sending. Edits are captured as corrections for governed learning.</div>}
                </div>
                <div className="flex flex-wrap gap-2 pt-1 border-t">
                  <span className="text-xs text-slate-500 self-center">Log outcome:</span>
                  <button className="text-xs px-2 py-1 rounded border hover:bg-slate-50" onClick={() => logOutcome('converted', 'Converted')}>Converted</button>
                  <button className="text-xs px-2 py-1 rounded border hover:bg-slate-50" onClick={() => logOutcome('resolved', 'Resolved')}>Resolved</button>
                  <button className="text-xs px-2 py-1 rounded border hover:bg-slate-50" onClick={() => logOutcome('no_response', 'No response')}>No response</button>
                  <button className="text-xs px-2 py-1 rounded border hover:bg-slate-50" onClick={() => logOutcome('lost', 'Lost')}>Lost</button>
                </div>
              </div>
            )}
            <div className="p-4 border-t bg-white space-y-3">
              {messages.some((m) => m.sender === 'ai' && m.status === 'draft' && m.body) && <button className="btn-secondary text-xs" disabled={busy} onClick={() => {
                const draft = messages.find((m) => m.sender === 'ai' && m.status === 'draft' && m.body);
                if (!draft || !draft.body) return;
                if (text.trim() && !window.confirm('Replace your typed reply with the latest saved AI draft?')) return;
                setText(draft.body); if (draft.id) usedDrafts.current.add(draft.id); setComposeMode('reply'); setSelectedSuggestion(null);
                setNotice('Saved AI draft loaded—not sent. Check that it still answers the latest message.');
                composerRef.current?.focus();
              }}>Load saved AI draft</button>}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <button className={`px-3 py-1.5 rounded-lg border ${composeMode==='reply'?'bg-teal-50 border-teal-300 text-teal-800':'bg-white hover:bg-slate-50'}`} onClick={() => setComposeMode('reply')}>Reply</button>
                <button className={`px-3 py-1.5 rounded-lg border ${composeMode==='template'?'bg-teal-50 border-teal-300 text-teal-800':'bg-white hover:bg-slate-50'}`} onClick={() => setComposeMode('template')}>Send template</button>
                <span className="text-xs text-slate-500">Use an approved template outside the 24h service window.</span>
              </div>
              {composeMode === 'reply' ? (
                <>
                  <div className="flex min-w-0 flex-col gap-2 sm:flex-row"><textarea ref={composerRef} aria-label="Reply—review and edit before sending" className="input min-h-[80px] min-w-0" placeholder="Type a reply, or click AI assist to draft here. Nothing is sent until you click Send." value={text} onChange={e => setText(e.target.value)} /><button className="btn-primary shrink-0" onClick={send} disabled={busy || !text.trim()}>Send</button></div>
                  <div className="text-xs text-slate-500">Replies respect consent, 24-hour service window, and account rules. Delivery states reflect tracked status: <b>queued</b> (pending send), <b>sent</b>, <b>delivered</b>, <b>read</b>, or <b>failed</b> — <b>queued is not delivered</b>.</div>
                </>
              ) : (
                <>
                  {savedTemplates.length > 0 && (
                    <div>
                      <label className="label">Saved templates</label>
                      <select className="input" value="" onChange={e => { const t = savedTemplates.find((x) => x.id === e.target.value); if (t) { setTplName(t.name || ""); setTplLang(t.languageCode || "en_US"); } }}>
                        <option value="">Select a saved template...</option>
                        {savedTemplates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.languageCode}){t.status && t.status !== 'unknown' ? ` · ${t.status}` : ''}</option>)}
                      </select>
                    </div>
                  )}
                  <div className="grid sm:grid-cols-2 gap-2">
                    <div><label className="label">Template name <span className="text-red-500">*</span></label><input className="input" value={tplName} onChange={e => setTplName(e.target.value)} placeholder="e.g. order_update (approved in Meta)" /></div>
                    <div><label className="label">Language code</label><input className="input" value={tplLang} onChange={e => setTplLang(e.target.value)} placeholder="e.g. en_US" /></div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2"><button className="btn-primary" onClick={sendTemplate} disabled={busy || !tplName.trim()}>Send template</button><span className="text-xs text-slate-500">Requires an approved WhatsApp template and valid account/webhook configuration. Templates can be used outside the 24h window (subject to consent/policy).</span></div>
                  <div className="text-xs text-slate-500">Tip: save/manage templates in <a href="/settings" className="text-teal-700 underline">Settings → WhatsApp</a>. Template name must match an approved template in your WhatsApp Business account. Templates with variables/components may require additional component parameters when sending.</div>
                </>
              )}
              <div className="text-xs text-slate-500">Feedback and corrections are captured for governed, approval-gated learning.</div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
