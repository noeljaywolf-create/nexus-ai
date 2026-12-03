"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Avatar, Channel, ErrorState, Status, Time, apiError, displayStatus, explicitMoney } from "@/components/workspace-ui";
import { api } from "@/lib/api";
import { contactLabel, type ConversationDetail } from "./thread";
import type { DemoState } from "./retailer-demo";

export type LinkedOrder = { id: string; status: string; totalCents: number; currency: string; items: { name: string }[] };

export function CustomerPanel({ thread, orders, canManage, signal, refresh, demo, onDemoLink }: {
  thread: ConversationDetail;
  orders: { data: { orders: LinkedOrder[] } | null; error: string | null; loading: boolean };
  canManage: boolean; signal?: AbortSignal; refresh: () => void;
  demo?: DemoState; onDemoLink?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const attempt = useRef<{ body: string; key: string }>();
  const name = contactLabel(thread);
  async function save(work: () => Promise<unknown>, message: string) {
    if (busy || signal?.aborted) return;
    setBusy(true); setNotice(""); setError("");
    try {
      await work();
      if (!signal?.aborted) { setNotice(message); refresh(); }
    } catch (failure) {
      if (!signal?.aborted) setError(apiError(failure));
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  return <div className="ws-customer-body">
    <div className="ws-customer-profile"><Avatar name={name} size="large"/><strong>{name}</strong><Channel/></div>
    <section><h3>Contact</h3>
       <dl>{!demo && <><dt>Phone</dt><dd>{thread.contactPhone || thread.contactWaId || "Unavailable"}</dd></>}
        {thread.customer.email && <><dt>Email</dt><dd>{thread.customer.email}</dd></>}
        <dt>Consent</dt><dd><Status value={thread.customer.consentStatus}/></dd>
         <dt>Assignment</dt><dd>{thread.assignedUserName || "Unassigned"}</dd>
      </dl>
    </section>
    <section><h3>Follow-ups</h3>
      <dl><dt>Next scheduled</dt><dd>{thread.customer.nextFollowUpAt ? <Time date={thread.customer.nextFollowUpAt}/> : "None scheduled"}</dd>
        {thread.customer.lastFollowUpAt && <><dt>Last sent</dt><dd><Time date={thread.customer.lastFollowUpAt}/></dd></>}
      </dl>
    </section>
    {(thread.notes || thread.tags.length > 0) && <section><h3>Conversation context</h3>
      {thread.notes && <p className="ws-customer-note">{thread.notes}</p>}
      {thread.tags.length > 0 && <p>{thread.tags.join(", ")}</p>}
    </section>}
     <section><h3>Linked orders</h3>
       {demo && <p className="ws-demo-label">Demo data only · no inventory reserved, price charged, or order saved to the server.</p>}
      {orders.loading && <p role="status">Loading orders…</p>}
      {orders.error && <ErrorState error={orders.error} retry={refresh}/>}
      {!orders.loading && !orders.error && !orders.data && <p>Order access is restricted.</p>}
      {orders.data?.orders.length === 0 && <p>No linked orders.</p>}
      {error && <ErrorState error={error}/>}
      {notice && <p role="status">{notice}</p>}
       {orders.data?.orders.map(order => <div className="ws-linked-order" key={order.id}>
         {demo ? <strong>{(order.items ?? []).map(item => item.name).join(", ")}</strong> : <Link href={`/orders?orderId=${order.id}`}>{(order.items ?? []).map(item => item.name).join(", ") || `Order ${order.id.slice(0, 8)}`}</Link>}
         <div>{demo ? <small>Price not confirmed</small> : <strong>{explicitMoney(order.totalCents, order.currency)}</strong>}<Status value={order.status}/></div>
        {canManage && <form onSubmit={event => {
          event.preventDefault();
          const status = String(new FormData(event.currentTarget).get("status"));
          if (!status || !window.confirm(`Record this order as ${displayStatus(status).toLowerCase()}?`)) return;
          void save(() => api(`/orders/${order.id}`, { method: "PATCH", body: JSON.stringify({ status }), signal }), "Order updated.");
        }}>
          <select className="ws-control" name="status" aria-label="Order outcome" required defaultValue="">
            <option value="">Update outcome</option>
            {["pending", "paid", "fulfilled", "cancelled", "refunded"].filter(value => value !== order.status && (value !== "pending" || !["paid", "fulfilled"].includes(order.status))).map(value =>
              <option key={value} value={value}>{displayStatus(value)}</option>)}
          </select>
          <button className="ws-control" type="submit" disabled={busy}>Record</button>
        </form>}
       </div>)}
       {demo && demo.stage === 2 && <button className="ws-control ws-primary" type="button" onClick={onDemoLink}>Link sample order · 2 × 5L tins</button>}
      {canManage && <details className="ws-create-order"><summary>Record a draft order</summary>
        <form onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          const orderName = String(data.get("name")).trim();
          if (!orderName) { setError("Enter an item or service description."); return; }
          const body = JSON.stringify({
            conversationId: thread.id, status: "draft", currency: String(data.get("currency")).toUpperCase(),
            items: [{ name: orderName, quantity: 1, unitPriceCents: Number(data.get("amount")) }],
          });
          if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
          const key = attempt.current.key;
          void save(async () => {
            await api("/orders", { method: "POST", body, signal, headers: { "idempotency-key": key } });
            if (!signal?.aborted) { form.reset(); attempt.current = undefined; }
          }, "Draft order recorded.");
        }}>
          <label>Item or service<input className="ws-control" name="name" maxLength={200} required/></label>
          <label>Amount in minor units<input className="ws-control" name="amount" type="number" min={0} max={2000000000} step={1} required/></label>
          <label>Currency code<input className="ws-control" name="currency" defaultValue="USD" pattern="[A-Za-z]{3}" maxLength={3} required/></label>
          <button className="ws-control" type="submit" disabled={busy}>Save draft order</button>
        </form>
      </details>}
    </section>
  </div>;
}
