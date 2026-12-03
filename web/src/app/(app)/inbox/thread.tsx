"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { Avatar, Channel, Empty, ErrorState, Status, Time, apiError, displayStatus } from "@/components/workspace-ui";
import { api } from "@/lib/api";
import { currentAiDraft } from "@/lib/inbox-drafts";
import { useWorkspaceQuery } from "@/lib/workspace-query";
import { roleHasPermission } from "../../../../../src/rbac/permissions";
import { CustomerPanel, type LinkedOrder } from "./customer-panel";
import { DEMO_REPLY, demoConversation, proposedEvents, type DemoStage, type DemoState } from "./retailer-demo";

export type Conversation = {
  id: string; contactName: string | null; contactPhone: string | null; contactWaId: string | null;
  status: string; automationPaused: boolean; assignedUserName: string | null; lastMessageAt: string | null;
  lastInboundAt: string | null; lastMessagePreview: string | null; unread: boolean; notes: string | null; tags: string[];
};
type Message = {
  id: string; createdAt: string; status: string; direction: string; sender: string; body: string | null; type: string;
  deliveryFailure?: { code: number; message: string } | null;
};
export type ConversationDetail = Conversation & {
  messages: Message[]; nextCursor: string | null;
  customer: { email: string | null; consentStatus: string; nextFollowUpAt: string | null; lastFollowUpAt: string | null };
  sending: { replyBlocked: string | null; templateBlocked: string | null };
};
type Assist = { snapshotId?: string; summary: string; nextBestAction: string; suggestedReplies: string[] };
type Template = { id: string; name: string; languageCode: string; bodyPreview: string | null };
type Suggestion = { text: string; snapshotId?: string; index: number };
export type Draft = { text: string; suggestion?: Suggestion; attempt?: { fingerprint: string; key: string } };
const emptyDraft: Draft = { text: "" };

export function contactLabel(conversation: Conversation) {
  return conversation.contactName || conversation.contactPhone || conversation.contactWaId || "Contact";
}

export function ConversationThread({ id, role, draft = emptyDraft, onDraft, onRead, onChanged, onBack, demo, onDemoAdvance, onDemoReset }: {
  id: string; role: string; draft?: Draft; onDraft: (draft: Draft) => void;
  onRead: (through: string) => void; onChanged: () => void; onBack: () => void;
  demo?: DemoState; onDemoAdvance?: (stage: DemoStage) => void; onDemoReset?: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [ordersRevision, setOrdersRevision] = useState(0);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [assist, setAssist] = useState<Assist | null>(null);
  const [assistOpen, setAssistOpen] = useState(false);
  const [assistForMessage, setAssistForMessage] = useState<string | null>(null);
  const [showSystemEvents, setShowSystemEvents] = useState(false);
  const [rated, setRated] = useState(false);
  const [templateMode, setTemplateMode] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [customerOpen, setCustomerOpen] = useState(true);
  const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);
  const [older, setOlder] = useState<{ messages: Message[]; cursor: string | null } | null>(null);
  const [localMessages, setLocalMessages] = useState<Message[]>([]);
  const [confirmed, setConfirmed] = useState<Conversation | null>(null);
  const pending = useRef(false);
  const life = useRef<AbortController>();
  const dialogue = useRef<HTMLDialogElement>(null);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const olderHeight = useRef<number | null>(null);
  const readCallback = useRef(onRead);
  readCallback.current = onRead;
  const base = `/conversations/${id}`;
  const canWrite = demo ? true : roleHasPermission(role, "conversation:write");
  const canManageOrders = roleHasPermission(role, "inventory:manage");
  const detail = useWorkspaceQuery<{ conversation: ConversationDetail }>(demo ? null : `${base}?limit=50`, revision, 3500);
  const delivery = useWorkspaceQuery<{ sendMode: "log" | "live" }>(demo ? null : "/whatsapp/delivery-mode", 0, 15000);
  const orders = useWorkspaceQuery<{ orders: LinkedOrder[] }>(!demo && roleHasPermission(role, "inventory:read") ? `${base}/orders` : null, ordersRevision, 15000);
  const templates = useWorkspaceQuery<{ items: Template[] }>(!demo && canWrite && templateMode ? "/whatsapp/reply-templates" : null, revision);
  const thread = demo ? demoConversation(demo) : detail.data?.conversation;
  const visibleOrders = demo ? { data: { orders: demo.stage === 3 ? [{ id: "demo-order", status: "pending", totalCents: 0,
    currency: "USD", items: [{ name: "2 × 5L paint tins (price not confirmed)" }] }] : [] }, error: null, loading: false } : orders;
  const threadId = thread?.id;
  const ownership = confirmed ?? thread;
  const cursor = older ? older.cursor : thread?.nextCursor;
  const serverMessages = thread?.messages;
  const localOnly = localMessages.filter(message => !serverMessages?.some(server => server.id === message.id));
  const recent = [...localOnly, ...(serverMessages ?? [])];
  const allMessages = [...recent, ...(older?.messages.filter(message => !recent.some(other => other.id === message.id)) ?? [])]
    .reverse().filter(message => message.type === "note" || message.status !== "draft");
  const systemEventCount = allMessages.filter(message => message.type === "note").length;
  const messages = showSystemEvents ? allMessages : allMessages.filter(message => message.type !== "note");
  const latestCustomerMessage = serverMessages?.find(message => message.direction === "inbound")?.id ?? "none";
  const freshAssist = assistForMessage === latestCustomerMessage ? assist : null;
  const saved = currentAiDraft(serverMessages ?? []);
  const replyBlock = canWrite ? thread?.sending.replyBlocked : "You have read-only access to this conversation.";
  const deliveryReady = Boolean(demo) || delivery.data?.sendMode === "log" || delivery.data?.sendMode === "live";
  const template = templates.data?.items.find(item => item.id === templateId);

  useEffect(() => {
    const controller = new AbortController();
    life.current = controller;
    heading.current?.focus();
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const through = thread?.lastInboundAt;
    if (demo || !thread?.unread || !through || document.hidden) return;
    const controller = new AbortController();
    void api(`${base}/read`, { method: "POST", body: JSON.stringify({ through }), signal: controller.signal })
      .then(() => { if (!controller.signal.aborted) readCallback.current(through); }).catch(() => {});
    return () => controller.abort();
  }, [base, demo, thread?.lastInboundAt, thread?.unread]);
  const newest = recent[0]?.id;
  useLayoutEffect(() => {
    const container = scroller.current;
    if (!container) return;
    if (olderHeight.current !== null) {
      container.scrollTop += container.scrollHeight - olderHeight.current;
      olderHeight.current = null;
    } else if (nearBottom.current) container.scrollTop = container.scrollHeight;
  }, [newest, older, thread?.id]);

  function refresh() {
    setRevision(value => value + 1);
    onChanged();
  }

  async function action(label: string, work: (signal: AbortSignal) => Promise<void>) {
    const signal = life.current?.signal;
    if (!signal || signal.aborted || pending.current) return;
    pending.current = true;
    setBusy(label); setError(""); setNotice("");
    try { await work(signal); }
    catch (failure) { if (!signal.aborted) setError(apiError(failure)); }
    finally {
      pending.current = false;
      if (!signal.aborted) setBusy("");
    }
  }

  function send() {
    if (demo) {
      if (demo.stage !== 1) return;
      onDemoAdvance?.(2);
      onDraft(emptyDraft);
      setNotice("Demo reply recorded; fictional customer answered. No WhatsApp message sent.");
      return;
    }
    if (!thread || !canWrite || pending.current) return;
    const text = draft.text.trim();
    if (templateMode ? !template || !!thread.sending.templateBlocked : !text || !!replyBlock) return;
    const suggestion = templateMode ? undefined : draft.suggestion;
    const route = templateMode ? "template" : suggestion?.snapshotId ? "assist/reply" : "reply";
    const body = JSON.stringify(templateMode && template ? { name: template.name, languageCode: template.languageCode }
      : suggestion?.snapshotId ? { text, snapshotId: suggestion.snapshotId, suggestionIndex: suggestion.index } : { text });
    const fingerprint = `${route}:${body}`;
    const attempt = draft.attempt?.fingerprint === fingerprint ? draft.attempt : { fingerprint, key: crypto.randomUUID() };
    onDraft({ ...draft, attempt });

    void action("send", async signal => {
      const { message } = await api<{ message: Message }>(`${base}/${route}`, {
        method: "POST", body, signal, headers: { "idempotency-key": attempt.key },
      });
      if (signal.aborted) return;
      setLocalMessages(current => [message, ...current.filter(item => item.id !== message.id)]);
      onDraft(templateMode ? { text: draft.text, suggestion: draft.suggestion } : emptyDraft);
      if (templateMode) { setTemplateId(""); setTemplateMode(false); }
      setNotice(delivery.data?.sendMode === "log"
        ? "Reply queued for log-only processing. Nothing will be delivered to WhatsApp."
        : `Message status: ${displayStatus(message.status)}. Delivery requires a provider receipt.`);
      if (suggestion?.snapshotId) {
        const edited = text !== suggestion.text;
        const feedback = {
          kind: edited ? "reply_correction" : "assist_used", signal: edited ? "edited" : "used",
          assistSnapshotId: suggestion.snapshotId, originalText: suggestion.text, finalText: text,
          details: { suggestionIndex: suggestion.index },
        };
        void api("/learning/feedback", { method: "POST", signal, body: JSON.stringify({ conversationId: id, ...feedback }) }).catch(() => {});
      }
      nearBottom.current = true;
      refresh();
    });
  }

  function placeDraft(text: string, suggestion?: Suggestion) {
    if (draft.text.trim() && draft.text.trim() !== text.trim() && !window.confirm("Replace the current reply draft?")) return;
    onDraft({ ...draft, text, suggestion });
    setAssistOpen(false);
    setTemplateMode(false);
    requestAnimationFrame(() => composer.current?.focus());
  }

  function toggleAssist() { setAssistOpen(value => !value); }

  useEffect(() => {
    if (demo || !assistOpen || !threadId || busy || assistForMessage === latestCustomerMessage) return;
    setAssist(null);
    setAssistForMessage(latestCustomerMessage);
    void action("assist", async signal => {
      const data = await api<{ assist: Assist }>(`${base}/assist`, { signal });
      if (!signal.aborted) { setAssist(data.assist); setRated(false); }
    });
  }, [assistOpen, threadId, base, latestCustomerMessage, assistForMessage, busy, demo]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function workflow(operation: "handoff" | "resume" | "close") {
    if (demo) return;
    void action(operation, async signal => {
      const result = await api<{ conversation: Conversation }>(`${base}/${operation}`, { method: "POST", body: "{}", signal });
      if (signal.aborted) return;
      setConfirmed(result.conversation);
      setNotice(operation === "close" ? "Conversation closed." : operation === "handoff" ? "Human ownership confirmed." : "AI ownership resumed.");
      refresh();
    });
  }

  useEffect(() => { if (thread) setConfirmed(null); }, [thread]);

  async function loadOlder() {
    if (!cursor) return;
    await action("history", async signal => {
      const result = await api<{ conversation: ConversationDetail }>(`${base}?limit=50&cursor=${encodeURIComponent(cursor)}`, { signal });
      if (signal.aborted) return;
      olderHeight.current = scroller.current?.scrollHeight ?? null;
      setOlder(current => ({ messages: [...(current?.messages ?? []), ...result.conversation.messages], cursor: result.conversation.nextCursor }));
    });
  }

  function toggleDetails() {
    if (window.matchMedia("(min-width: 1200px)").matches) { setCustomerOpen(value => !value); return; }
    setMobileDetailsOpen(true);
    dialogue.current?.showModal();
  }

  const name = thread ? contactLabel(thread) : "Conversation";
  const customer = thread && <CustomerPanel thread={thread} orders={visibleOrders} canManage={!demo && canManageOrders} demo={demo}
    onDemoLink={() => onDemoAdvance?.(3)} signal={life.current?.signal} refresh={() => setOrdersRevision(value => value + 1)}/>;

  return <>
    <section className={`ws-thread ${demo ? "ws-demo-thread" : ""}`} aria-labelledby="thread-heading">
      <header className="ws-thread-header">
        <button type="button" className="ws-control ws-thread-back" onClick={onBack} aria-label="Back to conversations">← Back</button>
        {thread && <Avatar name={name}/>}
        <div className="ws-thread-identity"><h2 id="thread-heading" ref={heading} tabIndex={-1} className="ws-truncate">{name}</h2>
           {thread && <div className="ws-thread-meta"><Channel/><span className="ws-truncate">{ownership?.assignedUserName || "Unassigned"}</span>
               {demo && <Status value="Needs reply" tone="attention"/>}
             <Status value={demo ? "Fictional demo" : ownership?.status === "closed" ? "closed" : ownership?.automationPaused ? "Human owned" : "AI active"}
              tone={ownership?.automationPaused ? "neutral" : "ai"}/>
          </div>}
        </div>
        {thread && <button ref={detailsButton} className="ws-control" type="button" onClick={toggleDetails}>Details</button>}
      </header>
      {detail.error && <ErrorState error={detail.error} retry={refresh}/>}
      {detail.loading && <p className="ws-loading" role="status">Loading conversation…</p>}
      {thread && <>
        <div className="ws-thread-actions">
           {demo && <button type="button" className="ws-control ws-primary" disabled={demo.stage !== 0} onClick={() => onDemoAdvance?.(1)}>Assign to me</button>}
           {demo?.stage === 2 && <button type="button" className="ws-control ws-primary ws-demo-inline-order" onClick={() => onDemoAdvance?.(3)}>Link sample order</button>}
           {demo && <button type="button" className="ws-control" onClick={onDemoReset}>Reset story</button>}
           {!demo && canWrite && ownership?.status !== "closed" && <button type="button" className="ws-control" disabled={!!busy}
            onClick={() => workflow(ownership?.automationPaused ? "resume" : "handoff")}
            >{ownership?.automationPaused ? "Resume AI" : "Take over"}</button>}
            {!demo && canWrite && ownership?.status !== "closed" && <button type="button" className="ws-control ws-close-thread" disabled={!!busy} onClick={() => workflow("close")}>Close conversation</button>}
           {systemEventCount > 0 && <button className="ws-control ws-events-toggle" type="button" aria-expanded={showSystemEvents} onClick={() => setShowSystemEvents(value => !value)}>{showSystemEvents ? "Hide" : "Show"} {systemEventCount} system {systemEventCount === 1 ? "event" : "events"}</button>}
        </div>
         <div className="ws-messages" ref={scroller} onScroll={event => {
          const target = event.currentTarget;
          nearBottom.current = target.scrollHeight - target.scrollTop - target.clientHeight < 100;
        }} aria-label="Message history" tabIndex={0}>
          {cursor && <button type="button" className="ws-control ws-load-older" disabled={!!busy} onClick={() => void loadOlder()}>Load older messages</button>}
          {!messages.length && <Empty title="No messages yet" description="Messages for this conversation will appear here."/>}
          <ol>{messages.map(message => {
            const note = message.type === "note";
            return <li key={message.id} className={`ws-message ${note ? "ws-message-note" : message.direction === "outbound" ? "ws-message-out" : "ws-message-in"}`}>
              <div className="ws-message-bubble">
                {note && <strong>Internal note</strong>}
                <p>{message.body || displayStatus(message.type)}</p>
                <div className="ws-message-meta">
                  <span>{note ? "System" : message.direction === "inbound" ? name : message.sender === "ai" ? "AI" : "Team"}</span>
                  <Time date={message.createdAt}/>
                   {!note && message.direction === "outbound" && <Status value={demo ? "Simulated · not delivered" : message.status}/>}
                </div>
                {message.deliveryFailure && <div className="ws-failed">{message.deliveryFailure.message}</div>}
                {message.status === "failed" && message.direction === "outbound" && message.type === "text" && message.body && canWrite &&
                  <button type="button" className="ws-control" disabled={!!busy} onClick={() => placeDraft(message.body!)}>Restore reply draft</button>}
              </div>
            </li>;
          })}</ol>
         </div>
         {demo?.stage === 3 && <div className="ws-demo-outcome"><strong>Linked order · 2 × 5L paint tins</strong><span>Pending · demo data only · no payment or inventory reservation</span></div>}
         {demo && demo.stage >= 2 ? <div className="ws-demo-footer"><strong>Fictional demo · no WhatsApp delivery.</strong>
           <details className="ws-demo-events"><summary>Four proposed analytics events (not sent)</summary><p>{demo.stage + 1} of 4 stages reached locally. Payloads contain only event name and opaque enquiry_id.</p><pre>{JSON.stringify(proposedEvents(), null, 2)}</pre></details>
         </div> : <div className="ws-compose">
           {!demo && delivery.error && <ErrorState error={`Delivery mode unavailable: ${delivery.error}`}/>}
          {!deliveryReady && !delivery.error && <p className="ws-loading" role="status">Checking delivery mode before enabling replies…</p>}
           {demo ? <p className="ws-delivery-notice" role="status"><strong>Fictional demo workspace — no WhatsApp delivery.</strong> All actions stay in this browser session.</p>
             : delivery.data?.sendMode === "log" && <p className="ws-delivery-notice" role="status"><strong>Test mode — no WhatsApp delivery.</strong> Replies are recorded in NEXUS only.</p>}
           <div className="ws-compose-tools">
             {!demo && <button type="button" className="ws-control ws-assist-toggle" aria-expanded={assistOpen} aria-controls="ai-assist" disabled={!!busy} onClick={toggleAssist}>
               <AppIcon name="learning"/>AI Assist
             </button>}
             {!demo && canWrite && !thread.sending.templateBlocked && <button type="button" className="ws-control" disabled={!!busy} onClick={() => setTemplateMode(value => !value)}>
              {templateMode ? "Write reply" : "Templates"}
            </button>}
           </div>
           {saved?.body && canWrite && !templateMode && <div className="ws-latest-draft"><div><strong>Draft for the latest customer message</strong><p>{saved.body}</p><small>Review and edit before sending. A draft is not a sent reply.</small></div><button type="button" className="ws-control" onClick={() => placeDraft(saved.body!)} disabled={!!busy}>Use draft</button></div>}
           {assistOpen && <section id="ai-assist" className="ws-assist" aria-label="AI Assist">
            {busy === "assist" && <p role="status">Generating assistance…</p>}
              {!freshAssist && busy !== "assist" && !error && <p role="status">Preparing suggestions for the latest customer message…</p>}
             {error && <button className="ws-control" type="button" onClick={() => { setError(""); setAssistForMessage(null); }}>Retry suggestions</button>}
             {freshAssist && <>
               <dl><dt>Summary</dt><dd>{freshAssist.summary}</dd><dt>Next action</dt><dd>{freshAssist.nextBestAction}</dd></dl>
               {canWrite && (freshAssist.suggestedReplies ?? []).map((text, index) => <div className="ws-suggestion" key={index}>
                 <p>{text}</p><button className="ws-control" type="button" disabled={!!busy} onClick={() => placeDraft(text, { text, index, snapshotId: freshAssist.snapshotId })}>Use draft</button>
               </div>)}
               {freshAssist.snapshotId && canWrite && <div className="ws-rating"><span>{rated ? "Feedback saved" : "Was this helpful?"}</span>
                 {!rated && ["helpful", "not_helpful"].map(value => <button type="button" key={value} className="ws-control" disabled={!!busy} onClick={() => void action("rate", async signal => {
                   await api("/learning/feedback", { method: "POST", signal, body: JSON.stringify({ conversationId: id, kind: "assist_rating", signal: value, assistSnapshotId: freshAssist.snapshotId }) });
                  if (!signal.aborted) setRated(true);
                })}>{value === "helpful" ? "Yes" : "No"}</button>)}</div>}
            </>}
          </section>}
          {error && <ErrorState error={error}/>}
           {notice && <div className="ws-action-toast" role="status"><span>{notice}</span><button className="ws-control" type="button" onClick={() => setNotice("")} aria-label="Dismiss notification">Dismiss</button></div>}
           <div className="sr-only" role="status">{busy ? `Working on ${busy}…` : ""}</div>
          {replyBlock && <p id="reply-restriction" className="ws-restriction" role="status">
            <strong>Reply unavailable.</strong> {replyBlock}
            {replyBlock === "WhatsApp service window closed." && " Free-form replies require an inbound message within 24 hours."}
            {canWrite && !thread.sending.templateBlocked && " Choose Templates above to use an approved message instead."}
          </p>}
          {replyBlock && canWrite && thread.sending.templateBlocked && thread.sending.templateBlocked !== replyBlock &&
            <p className="ws-restriction">{thread.sending.templateBlocked}</p>}
           {canWrite && <form onSubmit={event => { event.preventDefault(); send(); }} className="ws-send-form">
            {templateMode ? <>
              <select className="ws-control" aria-label="Approved template" value={templateId} onChange={event => setTemplateId(event.target.value)} disabled={!!busy || Boolean(thread.sending.templateBlocked)}>
                <option value="">{templates.loading ? "Loading templates…" : "Select an approved template"}</option>
                {templates.data?.items.map(item => <option key={item.id} value={item.id}>{item.name} · {item.languageCode}</option>)}
              </select>
              <button className="ws-control ws-primary" type="submit" disabled={!deliveryReady || !!busy || !template || !!thread.sending.templateBlocked}>{delivery.data?.sendMode === "log" ? "Record template" : "Send template"}</button>
              {template?.bodyPreview && <p className="ws-template-preview">{template.bodyPreview}</p>}
              {templates.error && <ErrorState error={templates.error} retry={refresh}/>}
              {templates.data?.items.length === 0 && <p className="ws-template-preview">No approved templates available. <Link href="/settings">Open settings</Link></p>}
            </> : <>
               <textarea ref={composer} className="ws-control" rows={2} aria-label={demo ? "Simulated reply" : "WhatsApp reply"} maxLength={4000}
                 placeholder={demo ? "Simulated reply appears after assignment" : "Write a WhatsApp reply…"} value={demo ? demo.stage === 1 ? DEMO_REPLY : "" : draft.text} readOnly={busy === "send" || Boolean(demo)}
                onChange={event => onDraft({ ...draft, text: event.target.value })}/>
              <button className="ws-control ws-primary" type="submit" aria-describedby={replyBlock ? "reply-restriction" : undefined}
                 title={demo ? "No WhatsApp delivery — fictional reply only" : replyBlock || (!draft.text.trim() ? "Write a reply to enable Send" : undefined)}
                 disabled={demo ? demo.stage !== 1 : !deliveryReady || !!busy || !draft.text.trim() || !!replyBlock}>{demo ? "Simulate reply + customer response" : delivery.data?.sendMode === "log" ? "Record reply" : "Send"} <span aria-hidden="true">↗</span></button>
            </>}
          </form>}
           {demo && <details className="ws-demo-events"><summary>Four proposed analytics events (not sent)</summary><p>{demo.stage + 1} of 4 stages reached locally. Proposed payloads contain only event name and opaque enquiry_id; no text, names, or phone numbers.</p><pre>{JSON.stringify(proposedEvents(), null, 2)}</pre></details>}
         </div>}
      </>}
    </section>
    {thread && <aside className={`ws-customer ${customerOpen ? "" : "ws-customer-collapsed"}`} aria-label="Customer details">
      <div className="ws-customer-heading"><h2>Customer details</h2><button type="button" className="ws-control" aria-label="Hide customer details" onClick={() => { setCustomerOpen(false); detailsButton.current?.focus(); }}>×</button></div>
      {customer}
    </aside>}
    <dialog className="ws-customer-drawer" ref={dialogue} aria-label="Customer details" onClose={() => setMobileDetailsOpen(false)}>
      <div className="ws-customer-heading"><h2>Customer details</h2><form method="dialog"><button type="submit" className="ws-control">Close</button></form></div>
      {mobileDetailsOpen && customer}
    </dialog>
  </>;
}
