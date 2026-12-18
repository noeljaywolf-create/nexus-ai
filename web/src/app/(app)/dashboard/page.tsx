"use client";

import Link from "next/link";
import { useState } from "react";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { Avatar, Empty, ErrorState, Status, Time } from "@/components/workspace-ui";
import { MetricProvenance } from "@/components/ui/data-state";
import { attentionQueues, type InboxCounts } from "@/lib/workspace-data";
import { useWorkspaceQuery } from "@/lib/workspace-query";

type Point = { day: string; count: number };
type Performance = { activity: Point[]; conversations: number; orders: { currency: string; count: number; totalCents: string }[] | null };
type Activity = { id: string; customer: string; event: string; status: string; time: string; kind: "conversation" | "order" | "approval"; target: string };
type CommandCenter = { asOf: string; conversationScope: "assigned" | "workspace";
  approvals: { pending: number } | null; sales: { open: number } | null;
  commerce: { recorded: number; fulfilled: number } | null;
  inventory: { outOfStock: number } | null; campaigns: { drafts: number } | null };
/** Subset of /optimization/report used for the intelligence strip (all measured, none estimated). */
type IntelligenceReport = {
  operations?: {
    aiContainment?: { windowDays?: number; aiReplySharePercent?: number | null; aiOutboundMessages?: number; agentOutboundMessages?: number; totalOutboundMessages?: number; inboundMessages?: number; conversationsInHandoffOrPaused?: number };
    responseTime?: { windowDays?: number; samples?: number; avgMinutesToFirstReply?: number | null; medianMinutesToFirstReply?: number | null };
  };
  summary?: { pendingApprovals?: number; handoffConversations?: number; openConversations?: number; campaigns?: number };
};

const activityLinks = { conversation: "/inbox?conversationId=", order: "/orders?orderId=", approval: "/approvals?approvalId=" };
const number = (value: number) => value.toLocaleString();
const dayLabel = (day: string) => {
  const date = new Date(day);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
};

function Stat({ label, value, detail, href, icon, loading = false }: { label: string; value: number | null; detail: string; href: string; icon: AppIconName; loading?: boolean }) {
  // Loading renders a skeleton — never the "unavailable" wording, which is
  // reserved for finished (errored/restricted) queries.
  if (loading) {
    return <div className="ws-command-stat" aria-busy="true"><span className="ws-command-stat-head"><AppIcon name={icon}/>{label}</span>
      <span className="loading-shimmer mt-2 block h-8 w-20 rounded-lg" aria-hidden="true" />
      <small role="status">Loading…</small></div>;
  }
  const content = <><span className="ws-command-stat-head"><AppIcon name={icon}/>{label}</span>
    <strong>{value === null ? "—" : number(value)}</strong><small>{value === null ? "Restricted or unavailable" : detail}</small>{value !== null && <span className="ws-stat-arrow" aria-hidden="true">↗</span>}</>;
  return value === null ? <div className="ws-command-stat ws-stat-unavailable">{content}</div> : <Link href={href} className="ws-command-stat">{content}</Link>;
}

function SkeletonRows({ count = 3 }: { count?: number }) {
  return <div className="space-y-2 p-4" aria-busy="true">
    {Array.from({ length: count }).map((_, i) => <div key={i} className="loading-shimmer h-11 w-full rounded-xl" aria-hidden="true" />)}
    <span className="sr-only" role="status">Loading…</span>
  </div>;
}

function Lane({ title, icon, href, linkLabel, children }: { title: string; icon: AppIconName; href: string; linkLabel: string; children: React.ReactNode }) {
  return <section className="ws-panel ws-command-lane"><div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name={icon}/></span><h2>{title}</h2><Link href={href}>{linkLabel} <span aria-hidden="true">↗</span></Link></div>{children}</section>;
}

function ActivityChart({ points }: { points: Point[] }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const peak = Math.max(0, ...points.map(point => point.count));
  const total = points.reduce((sum, point) => sum + point.count, 0);
  const avg = points.length ? total / points.length : 0;
  if (!peak) return <Empty icon="inbox" title="No new conversations in this period" description="This does not indicate channel availability. Existing conversations are in the inbox." actionHref="/inbox" actionLabel="Open inbox"/>;
  return <>
    <div className="ws-trend" onMouseLeave={() => setHoverIdx(null)}>
      <div className="ws-trend-bars" role="img" aria-label={`Daily new WhatsApp conversations, ${number(total)} total. Hover a bar for its daily value; full daily counts are available below.`}>
        {points.map((point, i) => { const isPeak = point.count === peak; const isHover = hoverIdx === i; return (
          <div key={point.day} tabIndex={0} role="img" aria-label={`${dayLabel(point.day)}: ${point.count} new conversations`} className="ws-dash-bar-wrap" onMouseEnter={() => setHoverIdx(i)} onFocus={() => setHoverIdx(i)} onBlur={() => setHoverIdx(null)}>
            <span className={`ws-dash-tip ${isHover ? "is-visible" : ""}`} aria-hidden="true">{dayLabel(point.day)} · {point.count}</span>
            <span aria-hidden="true" className={`ws-dash-bar ${point.count ? "ws-trend-active" : ""} ${isHover ? "is-hover" : ""} ${hoverIdx !== null && hoverIdx !== i ? "is-dim" : ""} ${isPeak && hoverIdx === null ? "is-peak" : ""}`} style={{ height: `${Math.max(3, point.count / peak * 100)}%`, animationDelay: `${i * 18}ms` }} />
          </div>); })}
        <div className="ws-trend-avg" style={{ bottom: `${Math.max(2, avg / peak * 100)}%` }} aria-hidden="true"><span>avg {avg.toFixed(1)}</span></div>
      </div>
      <div className="ws-trend-dates" aria-hidden="true"><span>{dayLabel(points[0].day)}</span><span>{dayLabel(points[points.length - 1].day)}</span></div>
    </div>
    <details className="ws-chart-table"><summary>View daily counts</summary><div><table><thead><tr><th scope="col">Date (UTC)</th><th scope="col">New conversations</th></tr></thead>
      <tbody>{points.map(point => <tr key={point.day}><td>{dayLabel(point.day)}</td><td>{point.count}</td></tr>)}</tbody></table></div></details>
  </>;
}

export default function DashboardPage() {
  const [days, setDays] = useState(30);
  const [revision, setRevision] = useState(0);
  const retry = () => setRevision(value => value + 1);
  const center = useWorkspaceQuery<CommandCenter>("/operations/command-center", revision, 30000);
  const counts = useWorkspaceQuery<InboxCounts>("/operations/inbox-counts", revision, 12000);
  const performance = useWorkspaceQuery<Performance>(`/operations/whatsapp-performance?days=${days}`, revision);
  const activity = useWorkspaceQuery<{ items: Activity[] }>("/operations/workspace-activity", revision, 12000);
  const delivery = useWorkspaceQuery<{ sendMode: "log" | "live" }>("/whatsapp/delivery-mode", revision, 30000);
  const intelligence = useWorkspaceQuery<IntelligenceReport>(`/optimization/report?days=${days}&external=false&refresh=false`, revision, 60000);
  const intel = intelligence.error ? null : intelligence.data;
  const containment = intel?.operations?.aiContainment;
  const responseTime = intel?.operations?.responseTime;
  const data = center.error ? null : center.data;
  const queueCounts = counts.error ? null : counts.data;
  const result = performance.error ? null : performance.data;
  const recent = activity.error ? null : activity.data;

  // Prioritised attention queue: only recorded, known non-zero counts become
  // rows. A missing/errored source is shown as unavailable, never as zero,
  // and the all-clear message only appears when every checked source is known.
  const attention: Array<{ label: string; detail: string; count: number; href: string; icon: AppIconName }> = [];
  if (data?.approvals && data.approvals.pending > 0) attention.push({ label: "Pending approvals", detail: "Decisions awaiting your review", count: data.approvals.pending, href: "/approvals", icon: "approvals" });
  const queueById = (id: string) => attentionQueues.find(queue => queue.id === id);
  if (queueCounts && queueCounts["needs-reply"] > 0) attention.push({ label: queueById("needs-reply")!.label, detail: queueById("needs-reply")!.description, count: queueCounts["needs-reply"], href: "/inbox?view=needs-reply", icon: "inbox" });
  if (queueCounts && queueCounts.handoffs > 0) attention.push({ label: queueById("handoffs")!.label, detail: queueById("handoffs")!.description, count: queueCounts.handoffs, href: "/inbox?view=handoffs", icon: "inbox" });
  if (queueCounts && queueCounts["follow-ups"] > 0) attention.push({ label: queueById("follow-ups")!.label, detail: queueById("follow-ups")!.description, count: queueCounts["follow-ups"], href: "/inbox?view=follow-ups", icon: "inbox" });
  if (data?.inventory && data.inventory.outOfStock > 0) attention.push({ label: "Out-of-stock items", detail: "Active products with stock tracking on", count: data.inventory.outOfStock, href: "/inventory", icon: "inventory" });
  const attentionChecked = Boolean(data?.approvals && data?.inventory && queueCounts);
  const attentionLoading = center.loading || counts.loading;

  return <div className="ws-overview ws-command">
    <header className="ws-command-header"><div><span className="ws-section-kicker">Workspace pulse · recorded data</span><h1>Operations overview</h1>
      <p>One place to see what needs a person, what is moving, and where to go next.</p></div>
      <button type="button" className="ws-control" onClick={retry}><AppIcon name="dashboard"/> Refresh overview</button>
    </header>
    <div className="ws-command-scope">{data ? `Snapshot ${new Date(data.asOf).toLocaleString()} · ${data.conversationScope === "assigned" ? "Inbox and sales counts limited to your assignments" : "Workspace-wide view"}` : center.loading ? "Loading workspace snapshot…" : "Workspace snapshot unavailable"} · Counts are recorded in NEXUS, not provider or payment verification.</div>
    {center.error && <ErrorState error={center.error} retry={retry}/>}
    <div className="ws-command-mode"><span className="ws-mode-dot" aria-hidden="true"/><strong>WhatsApp outbound mode:</strong> {delivery.error ? "Unavailable — check delivery settings" : delivery.loading ? "Checking…" : delivery.data?.sendMode === "live" ? "Live sending allowed in this workspace; delivery still requires provider confirmation." : "Log-only; replies are recorded, not sent to customers."}</div>

    <section className="ws-command-stats" aria-label="Operational snapshot">
      <Stat label="Conversations to reply" value={queueCounts?.["needs-reply"] ?? null} detail="Customer replies waiting" href="/inbox?view=needs-reply" icon="inbox" loading={counts.loading}/>
      <Stat label="Pending approvals" value={data?.approvals?.pending ?? null} detail="Decisions awaiting review" href="/approvals" icon="approvals" loading={center.loading}/>
      <Stat label="Open opportunities" value={data?.sales?.open ?? null} detail="Sales records still open" href="/sales" icon="sales" loading={center.loading}/>
      <Stat label="Recorded orders" value={data?.commerce?.recorded ?? null} detail="Pending, paid or fulfilled · 30 days" href="/orders" icon="orders" loading={center.loading}/>
    </section>

    <section className="ws-panel ws-attention" aria-labelledby="attention-heading">
      <div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name="approvals"/></span><h2 id="attention-heading">Needs your attention</h2><span className="ws-lane-muted">Prioritised from recorded counts</span></div>
      {attentionLoading && !attention.length && <p className="ws-attention-clear" role="status">Checking approvals, inbox queues and stock…</p>}
      {!!attention.length && <div className="ws-attention-rows">{attention.map(item => <Link key={item.href + item.label} href={item.href} className="ws-attention-row"><AppIcon name={item.icon}/><span className="ws-attention-text">{item.label}<small>{item.detail}</small></span><strong className="ws-attention-count">{number(item.count)}</strong><span aria-hidden="true">↗</span></Link>)}</div>}
      {!attentionLoading && !attention.length && attentionChecked && data && <p className="ws-attention-clear">No pending approvals, unanswered chats, AI handoffs, due follow-ups or out-of-stock items in the current snapshot ({new Date(data.asOf).toLocaleString()}).</p>}
      {!attentionLoading && !attention.length && !attentionChecked && <p className="ws-attention-clear">Attention check incomplete — at least one source above is unavailable, so this is not an all-clear. See the cards above for which counts loaded.</p>}
      <p className="ws-lane-foot">Sources: approvals &amp; stock from the workspace snapshot{data ? ` (${new Date(data.asOf).toLocaleString()})` : ""}; inbox queues refresh every 12 seconds while visible. Counts describe NEXUS records, not provider verification.{data?.conversationScope === "assigned" ? " Inbox and sales counts are limited to your assignments in this view." : ""}</p>
    </section>

    <section className="ws-panel ws-intel" aria-labelledby="intel-heading">
      <div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name="analysis"/></span><h2 id="intel-heading">Business intelligence</h2><span className="ws-lane-muted">Last 30 days · measured from recorded messages</span></div>
      {intelligence.error && <ErrorState error={intelligence.error} retry={retry}/>}
      {intelligence.loading && <SkeletonRows count={1}/>}
      {intel && <dl className="ws-intel-grid">
        <div><dt>AI reply share</dt><dd>{containment?.aiReplySharePercent == null ? "—" : `${containment.aiReplySharePercent}%`}</dd><small>{containment ? `${number(containment.aiOutboundMessages ?? 0)} AI of ${number(containment.totalOutboundMessages ?? 0)} outbound replies` : "Not reported"}</small></div>
        <div><dt>Avg first reply</dt><dd>{responseTime?.avgMinutesToFirstReply == null ? "—" : `${responseTime.avgMinutesToFirstReply} min`}</dd><small>{responseTime ? `median ${responseTime.medianMinutesToFirstReply ?? "—"} min · ${number(responseTime.samples ?? 0)} samples` : "Not reported"}</small></div>
        <div><dt>Handoff / paused</dt><dd>{containment?.conversationsInHandoffOrPaused == null ? "—" : number(containment.conversationsInHandoffOrPaused)}</dd><small>Conversations waiting on a person</small></div>
        <div><dt>Open conversations</dt><dd>{intel.summary?.openConversations == null ? "—" : number(intel.summary.openConversations)}</dd><small>{intel.summary?.pendingApprovals == null ? "Approvals unavailable" : `${number(intel.summary.pendingApprovals)} pending approval(s)`}</small></div>
      </dl>}
      <div className="ws-lane-foot">
        <MetricProvenance provenance={{
          metric: "AI reply share, first-reply time, handoff/paused, open conversations",
          definition: "AI reply share = AI outbound ÷ all outbound messages. First reply = minutes from an inbound message to the first reply in that hour. Handoff/paused = conversations with a human handoff or automation paused.",
          source: "NEXUS messages/conversations tables via /optimization/report (no external provider)",
          period: "Last 30 days (fixed window of these aggregates, independent of the trend range above)",
          method: "Server-side SQL aggregates; no estimation or extrapolation.",
          completeness: "Indicative from recorded messages; does not include provider-side delivery failures.",
        }} />
      </div>
    </section>

    <div className="ws-command-grid">
      <Lane title="Customer service" icon="inbox" href="/inbox" linkLabel="Open inbox">
        {counts.error && <ErrorState error={counts.error} retry={retry}/>}
        {counts.loading ? <SkeletonRows/> : <div className="ws-lane-rows">{attentionQueues.map(queue => <Link key={queue.id} href={`/inbox?view=${queue.id}`} className="ws-lane-row"><span>{queue.label}<small>{queue.description}</small></span><strong>{queueCounts ? number(queueCounts[queue.id]) : "—"}</strong><span aria-hidden="true">↗</span></Link>)}</div>}
        <p className="ws-lane-foot">Queues can overlap. Counts refresh every 12 seconds while visible.</p>
      </Lane>
      <Lane title="Sales & fulfillment" icon="sales" href="/sales" linkLabel="Open sales">
        <div className="ws-lane-rows">
          <Link href="/orders" className="ws-lane-row"><span>Fulfilled orders<small>Recorded in the last 30 days</small></span><strong>{data?.commerce ? number(data.commerce.fulfilled) : "—"}</strong><span aria-hidden="true">↗</span></Link>
          <Link href="/inventory" className="ws-lane-row"><span>Out-of-stock items<small>Active products with stock tracking on</small></span><strong>{data?.inventory ? number(data.inventory.outOfStock) : "—"}</strong><span aria-hidden="true">↗</span></Link>
          <Link href="/campaigns" className="ws-lane-row"><span>Draft campaigns<small>Plans only · not published ads</small></span><strong>{data?.campaigns ? number(data.campaigns.drafts) : "—"}</strong><span aria-hidden="true">↗</span></Link>
        </div>
        <p className="ws-lane-foot">“Fulfilled” and “draft” describe NEXUS records, not provider confirmation.</p>
      </Lane>
    </div>

    <div className="ws-command-detail-grid">
      <section className="ws-panel ws-command-trend" aria-labelledby="trend-heading"><div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name="dashboard"/></span><h2 id="trend-heading">Conversation trend</h2>
        <select className="ws-control" aria-label="Conversation trend date range" value={days} onChange={event => setDays(Number(event.target.value))}><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></div>
        {performance.error && <ErrorState error={performance.error} retry={retry}/>}
        {performance.loading && <SkeletonRows count={4}/>}
        {result && <div className="ws-command-trend-body"><div className="ws-trend-total"><strong>{number(result.conversations)}</strong><span>new WhatsApp conversations · UTC days</span></div><ActivityChart points={result.activity}/></div>}
      </section>
      <section className="ws-panel ws-command-activity" aria-labelledby="recent-heading"><div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name="approvals"/></span><h2 id="recent-heading">Latest events</h2><span className="ws-lane-muted">WhatsApp-linked</span></div>
        {activity.error && <ErrorState error={activity.error} retry={retry}/>}
        {activity.loading && <SkeletonRows count={3}/>}
        {recent?.items.length === 0 && <Empty icon="dashboard" title="No activity yet" description="New WhatsApp messages and linked orders or approvals will appear here as they are recorded." actionHref="/inbox" actionLabel="Open inbox"/>}
        {Boolean(recent?.items.length) && <ol className="ws-event-list">{recent?.items.slice(0, 4).map(item => <li key={`${item.kind}-${item.id}`}><Avatar name={item.customer}/><div><strong>{item.customer}</strong><Link href={activityLinks[item.kind] + encodeURIComponent(item.target)}>{item.event} <span aria-hidden="true">↗</span></Link></div><div className="ws-event-meta"><Status value={item.status}/><Time date={item.time} short/></div></li>)}</ol>}
        <p className="ws-lane-foot">Latest four of up to ten events · refreshed every 12 seconds. Recorded replies are not necessarily delivered.</p>
      </section>
    </div>
  </div>;
}
