"use client";

import Link from "next/link";
import { useState } from "react";
import { AppIcon, type AppIconName } from "@/components/app-icon";
import { Avatar, Channel, Empty, ErrorState, Status, Time, explicitMoney } from "@/components/workspace-ui";
import { attentionQueues, type InboxCounts } from "@/lib/workspace-data";
import { useWorkspaceQuery } from "@/lib/workspace-query";

type Point = { day: string; count: number };
type Performance = { activity: Point[]; conversations: number; orders: { currency: string; count: number; totalCents: string }[] | null };
type Activity = { id: string; customer: string; event: string; status: string; time: string; kind: "conversation" | "order" | "approval"; target: string };

const activityLinks = { conversation: "/inbox?conversationId=", order: "/orders?orderId=", approval: "/approvals?approvalId=" };
const dayLabel = (day: string) => {
  const date = new Date(day);
  if (Number.isNaN(date.getTime())) return day;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", timeZone: "UTC" }).format(date);
};

function Metric({ icon, label, children }: { icon: AppIconName; label: string; children: React.ReactNode }) {
  return <div className="ws-metric"><span><AppIcon name={icon}/>{label}</span><div>{children}</div></div>;
}

function ActivityChart({ points }: { points: Point[] }) {
  const peak = Math.max(0, ...points.map(point => point.count));
  const step = Math.max(1, Math.ceil(peak / 4));
  const ticks = [4, 3, 2, 1, 0].map(value => value * step);
  const dates = [points[0], points[Math.floor(points.length / 2)], points[points.length - 1]];
  if (!peak) return <Empty title="No conversations in this period" description="New WhatsApp conversations will appear here as they arrive." />;
  return <>
    <div className="ws-chart" aria-hidden="true">
      <div className="ws-chart-axis">{ticks.map(tick => <span key={tick}>{tick}</span>)}</div>
      <div className="ws-chart-plot">
        <div className="ws-chart-grid">{ticks.map(tick => <span key={tick}/>)}</div>
        <div className="ws-chart-bars">{points.map(point => <div key={point.day} title={`${dayLabel(point.day)} · ${point.count} new conversations`}><span style={{ height: `${point.count / ticks[0] * 100}%` }} /></div>)}</div>
      </div>
      <div className="ws-chart-dates">{dates.map((point, index) => <span key={index}>{dayLabel(point.day)}</span>)}</div>
    </div>
    <details className="ws-chart-table"><summary>Daily conversation counts</summary>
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
  const result = performance.data;
  const points = result?.activity ?? [];
  const range = points.length ? `${dayLabel(points[0].day)} – ${dayLabel(points[points.length - 1].day)} · UTC` : "UTC days";
  const number = (value: number) => value.toLocaleString();

  return <div className="ws-overview">
    <div className="ws-page-heading"><div><h1>Overview</h1><p>WhatsApp sales and service activity</p></div>
      <Link href="/inbox" className="ws-control ws-primary"><AppIcon name="inbox"/>Open inbox <span aria-hidden="true">→</span></Link>
    </div>
    <div className="ws-overview-grid">
      <section className="ws-panel ws-performance" aria-labelledby="performance-heading">
        <div className="ws-panel-heading"><div><h2 id="performance-heading">WhatsApp performance</h2><p>{range}</p></div>
          <select className="ws-control" aria-label="Performance date range" value={days} onChange={event => setDays(Number(event.target.value))}>
            <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option>
          </select>
        </div>
        {performance.error && <ErrorState error={performance.error} retry={retry}/>}
        {performance.loading && <p className="ws-loading" role="status">Loading WhatsApp performance…</p>}
        {result && <>
          <div className="ws-metric-grid">
            <Metric icon="inbox" label="New conversations">{number(result.conversations)}</Metric>
            <Metric icon="orders" label="Attributed orders">{result.orders ? number(result.orders.reduce((sum, entry) => sum + entry.count, 0)) : "Restricted"}</Metric>
            <Metric icon="sales" label="Attributed order value">{result.orders?.length
              ? <ul className="ws-currency">{result.orders.map(entry => <li key={entry.currency}>{explicitMoney(entry.totalCents, entry.currency)}</li>)}</ul>
              : <small>{result.orders ? "No attributed order value" : "Restricted"}</small>}</Metric>
          </div>
          <div className="ws-chart-section">
            <h3>New conversations by day</h3><p>WhatsApp conversations per UTC day</p>
            <ActivityChart points={points}/>
          </div>
          {result.orders && <p className="ws-panel-foot">Order figures cover pending, paid, and fulfilled orders linked to WhatsApp conversations.</p>}
        </>}
      </section>
      <section className="ws-panel ws-attention" aria-labelledby="attention-heading">
        <div className="ws-panel-heading"><div><h2 id="attention-heading">Needs attention</h2><p>Current workspace queues</p></div><span className="ws-live">Current</span></div>
        {counts.error && <ErrorState error={counts.error} retry={retry}/>}
        <div aria-busy={counts.loading}>
          {attentionQueues.map(queue => <Link key={queue.id} className="ws-queue-row" href={`/inbox?view=${queue.id}`}>
            <span className="ws-queue-icon"><AppIcon name={queue.id === "needs-reply" ? "inbox" : queue.id === "handoffs" ? "contacts" : "approvals"}/></span>
            <span><strong>{queue.label}</strong><small>{queue.description}</small></span>
            <span className="ws-queue-count">{counts.data ? number(counts.data[queue.id]) : "—"}</span><span aria-hidden="true">›</span>
          </Link>)}
        </div>
      </section>
    </div>
    <section className="ws-panel ws-activity" aria-labelledby="recent-heading">
      <div className="ws-panel-heading"><div><h2 id="recent-heading">Recent activity</h2><p>Messages, orders, and approvals linked to WhatsApp</p></div><Channel/></div>
      {activity.error && <ErrorState error={activity.error} retry={retry}/>}
      {activity.loading && <p className="ws-loading" role="status">Loading recent activity…</p>}
      {activity.data?.items.length === 0 && <Empty title="No activity yet" description="Messages and linked records will appear here."/>}
      {Boolean(activity.data?.items.length) && <div className="ws-table-wrap">
        <table className="ws-table"><thead><tr><th scope="col">Customer</th><th scope="col">Event</th><th scope="col">Status</th><th scope="col">Time</th></tr></thead>
          <tbody>{activity.data?.items.map(item => <tr key={`${item.kind}-${item.id}`}>
            <td><span className="ws-table-person"><Avatar name={item.customer}/>{item.customer}</span></td>
            <td><Link href={activityLinks[item.kind] + item.target}>{item.event}</Link></td>
            <td><Status value={item.status}/></td><td><Time date={item.time}/></td>
          </tr>)}</tbody>
        </table>
      </div>}
    </section>
  </div>;
}
