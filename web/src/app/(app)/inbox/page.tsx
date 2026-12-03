"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AppIcon } from "@/components/app-icon";
import { Avatar, Channel, Empty, ErrorState, Time } from "@/components/workspace-ui";
import { currentOrg, useAuth } from "@/lib/auth";
import { conversationIdFromSearch } from "@/lib/inbox-deep-link";
import { inboxViews, type InboxCounts, type InboxView } from "@/lib/workspace-data";
import { useWorkspaceQuery } from "@/lib/workspace-query";
import { ConversationThread, contactLabel, type Conversation, type Draft } from "./thread";
import { DEMO_ENQUIRY_ID, DEMO_STORAGE, demoConversation, initialDemo, type DemoStage, type DemoState } from "./retailer-demo";

const pageSize = 25;
const validStatuses = ["open", "pending", "handoff", "closed"];
const assignments = ["mine", "unassigned", "assigned"];

function InboxWorkspace() {
  const searchParams = useSearchParams();
  const { auth } = useAuth();
  const demo = searchParams.get("demo") === "retailer";
  const [demoState, setDemoState] = useState<DemoState>(initialDemo);
  useEffect(() => {
    if (!demo) return;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(DEMO_STORAGE) ?? "null") as DemoState | null;
      if (saved && [0, 1, 2, 3].includes(saved.stage) && !Number.isNaN(Date.parse(saved.startedAt))) setDemoState(saved);
    } catch { /* Invalid session state starts at the seeded enquiry. */ }
  }, [demo]);
  const advanceDemo = (stage: DemoStage) => setDemoState(previous => {
    if (stage !== previous.stage + 1) return previous;
    const next = { ...previous, stage };
    window.sessionStorage.setItem(DEMO_STORAGE, JSON.stringify(next));
    return next;
  });
  const resetDemo = () => {
    const next = initialDemo();
    window.sessionStorage.setItem(DEMO_STORAGE, JSON.stringify(next));
    setDemoState(next);
    setDrafts({});
  };
  const role = currentOrg(auth)?.role;
  const view = inboxViews.find(item => item.id === searchParams.get("view"))?.id ?? "all";
  const status = validStatuses.find(value => value === searchParams.get("status")) ?? "";
  const assignment = assignments.find(value => value === searchParams.get("assignment")) ?? "";
  const sort = searchParams.get("sort") === "oldest" ? "oldest" : "recent";
  const page = Math.min(1_000_000, Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1));
  const search = (searchParams.get("q") ?? "").slice(0, 150);
  const selected = demo ? DEMO_ENQUIRY_ID : conversationIdFromSearch(searchParams.toString());
  const [searchInput, setSearchInput] = useState(search);
  const [revision, setRevision] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [readThrough, setReadThrough] = useState<Record<string, string>>({});
  const listHeading = useRef<HTMLHeadingElement>(null);
  const previousSelection = useRef<string | null>(null);
  const rows = useRef<Record<string, HTMLButtonElement | null>>({});
  const retry = () => setRevision(value => value + 1);
  const query = new URLSearchParams({ channel: "whatsapp", sort, limit: String(pageSize), offset: String((page - 1) * pageSize) });
  if (status) query.set("status", status);
  if (search) query.set("search", search);
  if (view === "mine" || view === "unassigned") query.set("assignment", view);
  else if (assignment) query.set("assignment", assignment);
  if (view !== "all" && view !== "mine" && view !== "unassigned") query.set("queue", view);

  const listQuery = useWorkspaceQuery<{ conversations: Conversation[]; total: number }>(demo ? null : `/conversations?${query}`, revision, 10000);
  const countsQuery = useWorkspaceQuery<InboxCounts>(demo ? null : "/operations/inbox-counts", revision, 12000);
  const list = demo ? { data: { conversations: [demoConversation(demoState)], total: 1 }, error: null, loading: false } : listQuery;
  const counts = demo ? { data: { all: 1, mine: demoState.stage >= 1 ? 1 : 0, unassigned: demoState.stage === 0 ? 1 : 0,
    "needs-reply": 1, handoffs: 0, "follow-ups": 0 } as InboxCounts, error: null, loading: false } : countsQuery;

  function update(values: Record<string, string | null>, replace = false) {
    const next = new URLSearchParams(window.location.search);
    Object.entries(values).forEach(([key, value]) => { if (value) next.set(key, value); else next.delete(key); });
    const target = next.size ? `/inbox?${next}` : "/inbox";
    if (replace) window.history.replaceState(null, "", target);
    else window.history.pushState(null, "", target);
  }

  useEffect(() => { setSearchInput(search); }, [search]);
  useEffect(() => {
    if (!selected && previousSelection.current) {
      (rows.current[previousSelection.current] ?? listHeading.current)?.focus();
    }
    previousSelection.current = selected;
  }, [selected]);
  useEffect(() => {
    if (list.data && page > 1 && (page - 1) * pageSize >= list.data.total) {
      const next = new URLSearchParams(window.location.search);
      const lastPage = Math.ceil(list.data.total / pageSize);
      if (lastPage > 1) next.set("page", String(lastPage));
      else next.delete("page");
      window.history.replaceState(null, "", next.size ? `/inbox?${next}` : "/inbox");
    }
  }, [list.data, page]);

  const changeView = (value: InboxView) => update({ view: value === "all" ? null : value, status: null, assignment: null, page: null, q: null });
  const total = list.data?.total;
  const viewTitle = inboxViews.find(item => item.id === view)?.label;

  return <div className={`ws-inbox ${selected ? "ws-thread-selected" : ""}`}>
    <aside className="ws-views" aria-label="Inbox views">
      <div className="ws-inbox-heading"><h1>Shared inbox</h1><Channel/></div>
      {demo ? <div className="ws-demo-rail"><strong>Fictional demo workspace</strong><p>Browser-only story. Nothing is sent or saved to a live workspace.</p><button className="ws-control" type="button" onClick={resetDemo}>Reset to new enquiry</button><Link href="/inbox">Exit demo</Link></div>
        : <Link className="ws-demo-entry" href="/inbox?demo=retailer">Open retailer demo ↗</Link>}
      <nav aria-label="Conversation views">
         {inboxViews.map((item, index) => <button type="button" key={item.id} disabled={demo} onClick={() => changeView(item.id)}
          aria-current={view === item.id ? "true" : undefined} className={`ws-view ${index === 4 ? "ws-view-divider" : ""}`}>
          <AppIcon name={item.id === "mine" || item.id === "unassigned" ? "contacts" : item.id === "follow-ups" ? "approvals" : "inbox"}/>
          <span>{item.label}</span><small>{counts.data?.[item.id]?.toLocaleString() ?? "—"}</small>
        </button>)}
      </nav>
      {counts.error && <ErrorState error={counts.error} retry={retry}/>}
    </aside>

    <section className="ws-list" aria-labelledby="conversation-list-heading">
      <header className="ws-list-heading">
        <div><h2 ref={listHeading} tabIndex={-1} id="conversation-list-heading">{view === "all" ? "All conversations" : viewTitle}</h2><span>{total?.toLocaleString() ?? "—"}</span></div>
        {demo && <p className="ws-demo-label">Sample WhatsApp enquiry · no live contact or phone number</p>}
        {demo && <div className="ws-demo-list-actions"><button type="button" className="ws-control" onClick={resetDemo}>Reset to new enquiry</button><Link href="/inbox">Exit demo</Link></div>}
        {!demo && <Link className="ws-demo-entry ws-demo-mobile-entry" href="/inbox?demo=retailer">Open retailer demo ↗</Link>}
        {!demo && <>
        <label className="ws-mobile-views">View<select className="ws-control" value={view} onChange={event => changeView(event.target.value as InboxView)}>
          {inboxViews.map(item => <option key={item.id} value={item.id}>{item.label}{counts.data ? ` (${counts.data[item.id]})` : ""}</option>)}
        </select></label>
        <form className="ws-search" onSubmit={event => { event.preventDefault(); update({ q: searchInput.trim(), page: null }); }}>
          <input className="ws-control" type="search" aria-label="Search conversations" placeholder="Search names, numbers or messages" maxLength={150}
            value={searchInput} onChange={event => { setSearchInput(event.target.value); if (!event.target.value && search) update({ q: null, page: null }); }}/>
          <button type="submit" className="ws-control" aria-label="Run conversation search"><AppIcon name="intelligence"/></button>
        </form>
        <div className="ws-filters">
          <select className="ws-control" aria-label="Conversation status" value={status} onChange={event => update({ status: event.target.value, page: null })}>
            <option value="">Status</option><option value="open">Open</option><option value="pending">Pending</option><option value="handoff">Handoff</option><option value="closed">Closed</option>
          </select>
          <select className="ws-control" aria-label="Conversation assignment" disabled={view === "mine" || view === "unassigned"}
            value={view === "mine" || view === "unassigned" ? view : assignment} onChange={event => update({ assignment: event.target.value, page: null })}>
            <option value="">Assignment</option><option value="mine">Mine</option><option value="unassigned">Unassigned</option><option value="assigned">Assigned</option>
          </select>
          <select className="ws-control" aria-label="Conversation sort" value={sort} onChange={event => update({ sort: event.target.value === "oldest" ? "oldest" : null, page: null })}>
            <option value="recent">Newest</option><option value="oldest">Oldest</option>
          </select>
        </div>
        </>}
      </header>
      <div className="ws-list-scroll" aria-busy={list.loading}>
        {list.error && <ErrorState error={list.error} retry={retry}/>}
        {list.loading && <p className="ws-loading" role="status">Loading conversations…</p>}
        {list.data?.conversations.length === 0 && <Empty title="No matching conversations" description="Change your filters or choose another view."/>}
        {list.data?.conversations.map(conversation => {
          const name = contactLabel(conversation);
          const through = readThrough[conversation.id];
           const unread = conversation.unread && (!through || !conversation.lastInboundAt || conversation.lastInboundAt > through);
          return <button className="ws-conversation" key={conversation.id} type="button"
            ref={node => { rows.current[conversation.id] = node; }}
            aria-current={selected === conversation.id ? "true" : undefined}
            onClick={() => update({ conversationId: conversation.id })}>
            <span className="ws-list-avatar"><Avatar name={name}/><Channel label={false}/></span>
            <span className="ws-conversation-copy"><strong className="ws-truncate">{name}</strong>
              <span className="ws-truncate">{conversation.lastMessagePreview || "No messages yet"}</span>
            </span>
            <span className="ws-conversation-meta">{conversation.lastMessageAt && <Time date={conversation.lastMessageAt} short/>}
               {demo ? <span className="ws-unread">Needs reply</span> : unread && <span className="ws-unread">Unread</span>}
            </span>
          </button>;
        })}
      </div>
      {total !== undefined && (total > pageSize || page > 1) && <footer className="ws-pagination">
        <button className="ws-control" type="button" disabled={page === 1} onClick={() => update({ page: String(page - 1) })}>Previous</button>
        <span>Page {page} of {Math.max(1, Math.ceil(total / pageSize))}</span>
        <button className="ws-control" type="button" disabled={page * pageSize >= total} onClick={() => update({ page: String(page + 1) })}>Next</button>
      </footer>}
    </section>

     {selected ? <ConversationThread key={demo ? `${selected}:${demoState.startedAt}` : selected} id={selected} role={role ?? ""} draft={drafts[selected]}
       demo={demo ? demoState : undefined} onDemoAdvance={advanceDemo} onDemoReset={resetDemo}
      onDraft={draft => setDrafts(current => ({ ...current, [selected]: draft }))}
      onRead={through => setReadThrough(current => ({ ...current, [selected]: through }))}
      onChanged={retry} onBack={() => update({ conversationId: null }, true)}/>
      : <div className="ws-thread ws-idle"><Empty title="Select a conversation" description="Open a thread to see messages and customer details."/></div>}
  </div>;
}

export default function InboxPage() {
  return <Suspense fallback={<p role="status" className="ws-loading">Loading inbox…</p>}><InboxWorkspace/></Suspense>;
}
