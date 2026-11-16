import { withTenantTransaction } from "../../db.js";

export async function getOptimizationReport(organizationId: string, userId: string | null) {
  return withTenantTransaction(organizationId, userId, async (client) => {
    const campaigns = await client.query(`SELECT c.id, c.name, c.status,
        (SELECT count(*)::int FROM campaign_leads l WHERE l.campaign_id=c.id) AS leads,
        (SELECT count(*)::int FROM campaign_leads l WHERE l.campaign_id=c.id AND l.status='converted') AS converted,
        GREATEST(COALESCE((SELECT SUM(CASE WHEN event_type='converted' THEN COALESCE((metadata->>'valueCents')::bigint,0) WHEN event_type='refunded' THEN -COALESCE((metadata->>'valueCents')::bigint,0) ELSE 0 END) FROM tracking_events t WHERE t.campaign_id=c.id),0),0)::bigint AS revenue_cents,
        COALESCE((SELECT SUM(CASE WHEN event_type='spend' THEN COALESCE((metadata->>'valueCents')::bigint,0) ELSE 0 END) FROM tracking_events t WHERE t.campaign_id=c.id),0)::bigint AS spend_cents
        FROM campaigns c ORDER BY c.updated_at DESC LIMIT 50`);
    const orders = await client.query(`SELECT count(*)::int AS total, COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled') THEN total_cents ELSE 0 END),0)::bigint AS paid_cents FROM orders`);
    const convs = await client.query(`SELECT count(*)::int AS open, count(*) FILTER (WHERE status='handoff')::int AS handoff FROM conversations WHERE status IN ('open','pending','handoff')`);
    const attention = await client.query(`SELECT count(*)::int AS pending_approvals FROM approval_requests WHERE status='pending'`);

    const recommendations: Array<{ type: string; priority: string; message: string; entityId?: string; why?: string; impact?: string; suggestedActions?: string[] }> = [];
    for (const c of campaigns.rows) {
      const leads = Number(c.leads), converted = Number(c.converted), spend = Number(c.spend_cents), revenue = Number(c.revenue_cents);
      const rate = leads > 0 ? converted / leads : 0;
      if (spend > 0 && revenue === 0) {
        recommendations.push({
          type: "roi", priority: "high", entityId: c.id,
          message: `Campaign "${c.name}" has spend but no attributed revenue.`,
          why: "Money is being spent without measurable return; this can indicate tracking gaps, weak offer/targeting, or funnel drop-off.",
          impact: "High: continued spend may waste budget without outcomes.",
          suggestedActions: ["Verify conversion/revenue tracking and attribution events", "Review targeting, creative, and offer-market fit", "Improve response speed and qualification flow", "Pause/adjust spend only via approved, policy-gated action"],
        });
      } else if (leads >= 5 && converted === 0) {
        recommendations.push({
          type: "conversion", priority: "medium", entityId: c.id,
          message: `Campaign "${c.name}" has ${leads} leads but no conversions.`,
          why: "Interest is being generated but not closed; bottlenecks may be in follow-up, qualification, pricing clarity, or trust.",
          impact: "Medium: recoverable pipeline if conversion friction is removed.",
          suggestedActions: ["Prioritize fast, helpful follow-up for hot leads", "Clarify offer, pricing, availability, and next step", "Address objections and hand off high-intent cases quickly", "Test a stronger CTA or incentive within policy"],
        });
      } else if (leads >= 10 && rate > 0 && rate < 0.05) {
        recommendations.push({
          type: "conversion_rate", priority: "medium", entityId: c.id,
          message: `Campaign "${c.name}" conversion rate is low (${Math.round(rate * 100)}%).`,
          why: "A low close rate suggests qualification or message-offer mismatch.",
          impact: "Medium: improving conversion compounds value of existing traffic/leads.",
          suggestedActions: ["Tighten audience/lead quality", "Refine qualification questions and routing", "Experiment with messaging/offer variants (approval-gated when required)"],
        });
      } else if (revenue > spend * 2 && spend > 0) {
        recommendations.push({
          type: "scale", priority: "medium", entityId: c.id,
          message: `Campaign "${c.name}" appears ROI-positive (revenue exceeds 2x spend).`,
          why: "Signals efficient performance based on available attributed data.",
          impact: "Positive: opportunity to grow outcomes if margins and capacity allow.",
          suggestedActions: ["Confirm margin/capacity and attribution quality", "Consider cautious scaling within approved budgets/guardrails", "Replicate winning creative/segments while monitoring ROI"],
        });
      }
    }
    const handoffCount = Number(convs.rows[0]?.handoff ?? 0);
    const openCount = Number(convs.rows[0]?.open ?? 0);
    const pendingApprovals = Number(attention.rows[0]?.pending_approvals ?? 0);
    if (handoffCount > 0) recommendations.push({ type: "ops", priority: "high", message: `${handoffCount} handoff conversation(s) pending human attention.`, why: "Unowned or delayed handoffs risk poor experience and lost conversions.", impact: "High: SLA and revenue/retention risk.", suggestedActions: ["Assign owners, review context, and respond promptly", "Resolve issues and explicitly resume AI only when appropriate"] });
    if (openCount >= 15) recommendations.push({ type: "ops", priority: "medium", message: `${openCount} open/pending conversations in queue.`, why: "Volume may outpace response capacity.", impact: "Medium: slower replies can reduce conversion.", suggestedActions: ["Triage by intent/urgency, use AI assist drafts, and prioritize hot leads/handoffs"] });
    if (pendingApprovals > 0) recommendations.push({ type: "approvals", priority: "medium", message: `${pendingApprovals} important action(s) waiting for approval.`, why: "Governed actions (publish/broadcast/ads/spend) pause until reviewed.", impact: "Medium: delays execution of planned work.", suggestedActions: ["Review approval queue, inspect why/impact/preview, then approve & execute or reject with guidance"] });

    return {
      generatedAt: new Date().toISOString(),
      summary: {
        campaigns: campaigns.rows.length,
        orders: Number(orders.rows[0]?.total ?? 0),
        paidRevenueCents: Number(orders.rows[0]?.paid_cents ?? 0),
        openConversations: openCount,
        handoffConversations: handoffCount,
        pendingApprovals,
      },
      campaigns: campaigns.rows.map((c) => {
        const leads = Number(c.leads), converted = Number(c.converted), spendCents = Number(c.spend_cents), revenueCents = Number(c.revenue_cents);
        return { id: c.id, name: c.name, status: c.status, leads, converted, spendCents, revenueCents, conversionRate: leads > 0 ? Math.round((converted / leads) * 1000) / 10 : 0, roi: spendCents > 0 ? Math.round(((revenueCents - spendCents) / spendCents) * 1000) / 10 : null };
      }),
      recommendations,
      notes: [
        "Closed-loop optimization uses internal tracking/orders/conversations now; connect Meta Ads/commerce/channel analytics for richer automated optimization.",
        "Insights are advisory: autonomous optimizations that change spend, budgets, or public publishing remain approval-gated by policy.",
      ],
    };
  });
}