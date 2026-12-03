"use client";

import Link from "next/link";
import { useState } from "react";
import { AppIcon } from "@/components/app-icon";
import { Avatar, Empty, ErrorState, Status, Time, explicitMoney } from "@/components/workspace-ui";
import { attentionQueues, type InboxCounts } from "@/lib/workspace-data";
import { useWorkspaceQuery } from "@/lib/workspace-query";

type Point = { day: string; count: number };
type Performance = { activity: Point[]; conversations: number; orders: { currency: string; count: number; totalCents: string }[] | null };
type Activity = { id: string; customer: string; event: string; status: string; time: string; kind: "conversation" | "order" | "approval"; target: string };

const activityLinks = { conversation: "/inbox?conversationId=", order: "/orders?orderId=", approval: "/approvals?approvalId=" };
const dayLabel = (day: string) => {
  const date = new Date(day);
  return Number.isNaN(date.getTime()) ? day : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
};
const number = (value: number) => value.toLocaleString();

function ActivityChart({ points }: { points: Point[] }) {
  const peak = Math.max(0, ...points.map(point => point.count));
  if (!peak) return <div className="ws-trend-empty">No new conversations in this period. The trend will appear when customers start a chat.</div>;
  const dates = [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]];
  return <>
    <div className="ws-trend" role="img" aria-label={`Daily new WhatsApp conversations, ${number(points.reduce((sum, point) => sum + point.count, 0))} total. Daily values are available in the table below.`}>
      <div className="ws-trend-bars" aria-hidden="true">{points.map(point => <span key={point.day} title={`${dayLabel(point.day)}: ${point.count} new conversations`} style={{ height: `${Math.max(3, point.count / peak * 100)}%` }} className={point.count ? "ws-trend-active" : ""}/>)}</div>
      <div className="ws-trend-dates" aria-hidden="true">{dates.map((point, index) => <span key={index}>{dayLabel(point.day)}</span>)}</div>
    </div>
    <details className="ws-chart-table"><summary>View daily counts</summary>
      <div><table><thead><tr><th scope="col">Date (UTC)</th><th scope="col">New conversations</th></tr></thead>
        <tbody>{points.map(point => <tr key={point.day}><td>{dayLabel(point.day)}</td><td>{point.count}</td></tr>)}</tbody></table></div>
    </details>
  </>;
}

export default function DashboardPage() {
  const [days, setDays] = useState(30);
  const [revision, setRevision] = useState(0);
  const retry = () => setRevision(value => value + 1);
  const performance = useWorkspaceQuery<Performance>(`/operations/whatsapp-performance?days=${days}`, revision);
  const counts = useWorkspaceQuery<InboxCounts>("/operations/inbox-counts", revision, 12000);
  const activity = useWorkspaceQuery<{ items: Activity[] }>("/operations/workspace-activity", revision, 12000);
  const result = performance.error ? null : performance.data;
  const queueCounts = counts.error ? null : counts.data;
  const recent = activity.error ? null : activity.data;
  const points = result?.activity ?? [];
  const range = points.length ? `${dayLabel(points[0].day)} – ${dayLabel(points[points.length - 1].day)} · UTC` : "UTC calendar days";
  const priority = queueCounts ? attentionQueues.reduce((sum, queue) => sum + queueCounts[queue.id], 0) : null;

  return <div className="ws-overview">
    <header className="ws-overview-hero">
      <div><span className="ws-eyebrow">Workspace / WhatsApp</span><h1>Overview</h1>
        <p>Start with the conversations that need you. Review recent activity and the last {days} days of WhatsApp traffic.</p>
      </div>
      <div className="ws-hero-actions">
        <button type="button" className="ws-control ws-hero-refresh" onClick={retry} aria-label="Refresh overview data"><AppIcon name="dashboard"/> Refresh data</button>
        <Link href="/inbox" className="ws-control ws-hero-primary"><AppIcon name="inbox"/> Open inbox <span aria-hidden="true">↗</span></Link>
      </div>
    </header>

    <div className="ws-overview-columns">
      <section className="ws-panel ws-attention" aria-labelledby="attention-heading">
        <div className="ws-panel-heading"><div><span className="ws-section-kicker">01 / Act now</span><h2 id="attention-heading">Needs attention</h2><p>Queues visible to you in this workspace</p></div>
          <span className="ws-attention-total" aria-label={priority === null ? "Queue counts unavailable" : `${number(priority)} queue matches; a conversation may appear in more than one queue`}>{priority === null ? "—" : number(priority)}</span>
        </div>
        {counts.error && <ErrorState error={counts.error} retry={retry}/>}
        {counts.loading && <p className="ws-loading" role="status">Loading current queues…</p>}
        <div className="ws-attention-list">
          {attentionQueues.map(queue => <Link key={queue.id} className="ws-queue-row" href={`/inbox?view=${queue.id}`}>
            <span className="ws-queue-icon"><AppIcon name={queue.id === "needs-reply" ? "inbox" : queue.id === "handoffs" ? "contacts" : "approvals"}/></span>
            <span className="ws-queue-copy"><strong>{queue.label}</strong><small>{queue.description}</small></span>
            <span className="ws-queue-end"><b>{queueCounts ? number(queueCounts[queue.id]) : "—"}</b><span aria-hidden="true">↗</span></span>
            <span className="sr-only">Open {queue.label.toLowerCase()} in the inbox</span>
          </Link>)}
        </div>
        <div className="ws-panel-bottom">Queues may overlap. Counts refresh every 12 seconds while this page is visible. <Link href="/inbox">View all conversations <span aria-hidden="true">→</span></Link></div>
      </section>

      <section className="ws-panel ws-performance" aria-labelledby="performance-heading">
        <div className="ws-panel-heading"><div><span className="ws-section-kicker">02 / Understand</span><h2 id="performance-heading">WhatsApp activity</h2><p>{range}</p></div>
          <select className="ws-control" aria-label="Performance date range" value={days} onChange={event => setDays(Number(event.target.value))}>
            <option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option>
          </select>
        </div>
        {performance.error && <ErrorState error={performance.error} retry={retry}/>}
        {performance.loading && <p className="ws-loading" role="status">Loading WhatsApp activity…</p>}
        {result && <>
          <div className="ws-snapshot">
            <div className="ws-snapshot-lead"><span>New conversations</span><strong>{number(result.conversations)}</strong><small>Started in the selected period</small></div>
            <div className="ws-snapshot-orders"><span>Attributed orders</span><strong>{result.orders ? number(result.orders.reduce((sum, entry) => sum + entry.count, 0)) : "Restricted"}</strong>
              <small>{result.orders ? "Pending, paid & fulfilled" : "Order access is restricted"}</small></div>
          </div>
          <div className="ws-trend-section"><div className="ws-trend-heading"><h3>New conversations by day</h3><span>UTC</span></div><ActivityChart points={points}/></div>
          {result.orders && <div className="ws-order-value"><span>Attributed order value</span>
            {result.orders.length ? <ul>{result.orders.map(entry => <li key={entry.currency}>{explicitMoney(entry.totalCents, entry.currency)}</li>)}</ul> : <strong>No attributed order value</strong>}
          </div>}
        </>}
      </section>
    </div>

    <section className="ws-panel ws-activity" aria-labelledby="recent-heading">
      <div className="ws-panel-heading"><div><span className="ws-section-kicker">03 / Follow through</span><h2 id="recent-heading">Recent activity</h2><p>Messages, orders and approvals linked to WhatsApp conversations</p></div><Link href="/inbox" className="ws-text-link">Go to inbox <span aria-hidden="true">→</span></Link></div>
      {activity.error && <ErrorState error={activity.error} retry={retry}/>}
      {activity.loading && <p className="ws-loading" role="status">Loading recent activity…</p>}
      {recent?.items.length === 0 && <Empty title="No activity yet" description="Messages and linked records will appear here."/>}
      {Boolean(recent?.items.length) && <div className="ws-table-wrap">
        <table className="ws-table"><thead><tr><th scope="col">Customer</th><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Time</th></tr></thead>
          <tbody>{recent?.items.map(item => <tr key={`${item.kind}-${item.id}`}>
            <td><span className="ws-table-person"><Avatar name={item.customer}/>{item.customer}</span></td>
            <td><Link href={activityLinks[item.kind] + encodeURIComponent(item.target)}>{item.event} <span aria-hidden="true">↗</span></Link></td>
            <td><Status value={item.status}/></td><td><Time date={item.time}/></td>
          </tr>)}</tbody>
        </table>
      </div>}
      <div className="ws-activity-foot">Recent activity refreshes every 12 seconds while this page is visible. A recorded reply is not a delivered message.</div>
    </section>
  </div>;
}
