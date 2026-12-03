"use client";

import Link from "next/link";
import { useState } from "react";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { Avatar, Empty, ErrorState, Status, Time } from "@/components/workspace-ui";
import { attentionQueues, type InboxCounts } from "@/lib/workspace-data";
import { useWorkspaceQuery } from "@/lib/workspace-query";

type Point = { day: string; count: number };
type Performance = { activity: Point[]; conversations: number; orders: { currency: string; count: number; totalCents: string }[] | null };
type Activity = { id: string; customer: string; event: string; status: string; time: string; kind: "conversation" | "order" | "approval"; target: string };
type CommandCenter = { asOf: string; conversationScope: "assigned" | "workspace";
  approvals: { pending: number } | null; sales: { open: number } | null;
  commerce: { recorded: number; fulfilled: number } | null;
  inventory: { outOfStock: number } | null; campaigns: { drafts: number } | null };

const activityLinks = { conversation: "/inbox?conversationId=", order: "/orders?orderId=", approval: "/approvals?approvalId=" };
const number = (value: number) => value.toLocaleString();
const dayLabel = (day: string) => {
  const date = new Date(day);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
};

function Stat({ label, value, detail, href, icon }: { label: string; value: number | null; detail: string; href: string; icon: AppIconName }) {
  const content = <><span className="ws-command-stat-head"><AppIcon name={icon}/>{label}</span>
    <strong>{value === null ? "—" : number(value)}</strong><small>{value === null ? "Restricted or unavailable" : detail}</small>{value !== null && <span className="ws-stat-arrow" aria-hidden="true">↗</span>}</>;
  return value === null ? <div className="ws-command-stat ws-stat-unavailable">{content}</div> : <Link href={href} className="ws-command-stat">{content}</Link>;
}

function Lane({ title, icon, href, linkLabel, children }: { title: string; icon: AppIconName; href: string; linkLabel: string; children: React.ReactNode }) {
  return <section className="ws-panel ws-command-lane"><div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name={icon}/></span><h2>{title}</h2><Link href={href}>{linkLabel} <span aria-hidden="true">↗</span></Link></div>{children}</section>;
}

function ActivityChart({ points }: { points: Point[] }) {
  const peak = Math.max(0, ...points.map(point => point.count));
  if (!peak) return <p className="ws-trend-empty">No new conversations in this period. This does not indicate channel availability.</p>;
  return <>
    <div className="ws-trend" role="img" aria-label={`Daily new WhatsApp conversations, ${number(points.reduce((sum, point) => sum + point.count, 0))} total. Daily values are available below.`}>
      <div className="ws-trend-bars" aria-hidden="true">{points.map(point => <span key={point.day} title={`${dayLabel(point.day)}: ${point.count} new conversations`} style={{ height: `${Math.max(3, point.count / peak * 100)}%` }} className={point.count ? "ws-trend-active" : ""}/>)}</div>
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
  const data = center.error ? null : center.data;
  const queueCounts = counts.error ? null : counts.data;
  const result = performance.error ? null : performance.data;
  const recent = activity.error ? null : activity.data;

  return <div className="ws-overview ws-command">
    <header className="ws-command-header"><div><span className="ws-section-kicker">Workspace pulse · recorded data</span><h1>Operations overview</h1>
      <p>One place to see what needs a person, what is moving, and where to go next.</p></div>
      <button type="button" className="ws-control" onClick={retry}><AppIcon name="dashboard"/> Refresh overview</button>
    </header>
    <div className="ws-command-scope">{data ? `Snapshot ${new Date(data.asOf).toLocaleString()} · ${data.conversationScope === "assigned" ? "Inbox and sales counts limited to your assignments" : "Workspace-wide view"}` : center.loading ? "Loading workspace snapshot…" : "Workspace snapshot unavailable"} · Counts are recorded in NEXUS, not provider or payment verification.</div>
    {center.error && <ErrorState error={center.error} retry={retry}/>}
    <div className="ws-command-mode"><span className="ws-mode-dot" aria-hidden="true"/><strong>WhatsApp outbound mode:</strong> {delivery.error ? "Unavailable — check delivery settings" : delivery.loading ? "Checking…" : delivery.data?.sendMode === "live" ? "Live sending allowed in this workspace; delivery still requires provider confirmation." : "Log-only; replies are recorded, not sent to customers."}</div>

    <section className="ws-command-stats" aria-label="Operational snapshot">
      <Stat label="Conversations to reply" value={queueCounts?.["needs-reply"] ?? null} detail="Customer replies waiting" href="/inbox?view=needs-reply" icon="inbox"/>
      <Stat label="Pending approvals" value={data?.approvals?.pending ?? null} detail="Decisions awaiting review" href="/approvals" icon="approvals"/>
      <Stat label="Open opportunities" value={data?.sales?.open ?? null} detail="Sales records still open" href="/sales" icon="sales"/>
      <Stat label="Recorded orders" value={data?.commerce?.recorded ?? null} detail="Pending, paid or fulfilled · 30 days" href="/orders" icon="orders"/>
    </section>

    <div className="ws-command-grid">
      <Lane title="Customer service" icon="inbox" href="/inbox" linkLabel="Open inbox">
        {counts.error && <ErrorState error={counts.error} retry={retry}/>}
        {counts.loading && <p className="ws-loading" role="status">Loading inbox queues…</p>}
        <div className="ws-lane-rows">{attentionQueues.map(queue => <Link key={queue.id} href={`/inbox?view=${queue.id}`} className="ws-lane-row"><span>{queue.label}<small>{queue.description}</small></span><strong>{queueCounts ? number(queueCounts[queue.id]) : "—"}</strong><span aria-hidden="true">↗</span></Link>)}</div>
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
        {performance.loading && <p className="ws-loading" role="status">Loading conversation trend…</p>}
        {result && <div className="ws-command-trend-body"><div className="ws-trend-total"><strong>{number(result.conversations)}</strong><span>new WhatsApp conversations · UTC days</span></div><ActivityChart points={result.activity}/></div>}
      </section>
      <section className="ws-panel ws-command-activity" aria-labelledby="recent-heading"><div className="ws-lane-heading"><span className="ws-lane-icon"><AppIcon name="approvals"/></span><h2 id="recent-heading">Latest events</h2><span className="ws-lane-muted">WhatsApp-linked</span></div>
        {activity.error && <ErrorState error={activity.error} retry={retry}/>}
        {activity.loading && <p className="ws-loading" role="status">Loading recent events…</p>}
        {recent?.items.length === 0 && <Empty title="No activity yet" description="Messages and linked records will appear here."/>}
        {Boolean(recent?.items.length) && <ol className="ws-event-list">{recent?.items.slice(0, 4).map(item => <li key={`${item.kind}-${item.id}`}><Avatar name={item.customer}/><div><strong>{item.customer}</strong><Link href={activityLinks[item.kind] + encodeURIComponent(item.target)}>{item.event} <span aria-hidden="true">↗</span></Link></div><div className="ws-event-meta"><Status value={item.status}/><Time date={item.time} short/></div></li>)}</ol>}
        <p className="ws-lane-foot">Latest four of up to ten events · refreshed every 12 seconds. Recorded replies are not necessarily delivered.</p>
      </section>
    </div>
  </div>;
}
