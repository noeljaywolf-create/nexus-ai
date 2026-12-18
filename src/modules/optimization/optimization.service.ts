import { withTenantTransaction } from "../../db.js";
import { getGa4DashboardReport } from "../ads/ga4-reports.service.js";
import { getSearchConsoleReport } from "../ads/search-console.service.js";
import { getMetaAdsReport } from "../ads/meta-insights.service.js";
import { metaAdvisory } from "./meta-advice.js";

export async function getOptimizationReport(organizationId: string, userId: string | null, days = 30, refresh = false, includeExternal = true) {
  const report = await withTenantTransaction(organizationId, userId, async (client) => {
    const campaigns = await client.query(`SELECT c.id, c.name, c.status,
        (SELECT count(*)::int FROM campaign_leads l WHERE l.campaign_id=c.id) AS leads,
        (SELECT count(*)::int FROM campaign_leads l WHERE l.campaign_id=c.id AND l.status='converted') AS converted,
        GREATEST(COALESCE((SELECT SUM(CASE WHEN event_type='converted' THEN COALESCE((metadata->>'valueCents')::bigint,0) WHEN event_type='refunded' THEN -COALESCE((metadata->>'valueCents')::bigint,0) ELSE 0 END) FROM tracking_events t WHERE t.campaign_id=c.id),0),0)::bigint AS revenue_cents,
        COALESCE((SELECT SUM(CASE WHEN event_type='spend' THEN COALESCE((metadata->>'valueCents')::bigint,0) ELSE 0 END) FROM tracking_events t WHERE t.campaign_id=c.id),0)::bigint AS spend_cents
        FROM campaigns c ORDER BY c.updated_at DESC LIMIT 50`);
    const campaignIds = campaigns.rows.map((c: any) => c.id);
    let eventRows: any[] = [];
    if (campaignIds.length > 0) {
      const ev = await client.query(
        `SELECT campaign_id, event_type, count(*)::int AS count,
                COALESCE(SUM(COALESCE((metadata->>'valueCents')::bigint,0)) FILTER (WHERE event_type IN ('converted','spend','refunded')),0)::bigint AS value_cents
         FROM tracking_events WHERE campaign_id = ANY($1::uuid[]) GROUP BY campaign_id, event_type`,
        [campaignIds],
      );
      eventRows = ev.rows;
    }
    const eventsByCampaign = new Map<string, Record<string, { count: number; valueCents: number }>>();
    for (const row of eventRows) {
      const id = row.campaign_id as string;
      const map = eventsByCampaign.get(id) || (eventsByCampaign.set(id, {}), eventsByCampaign.get(id)!);
      map[row.event_type as string] = { count: Number(row.count), valueCents: Number(row.value_cents) };
    }

    // Same paid-status set as the per-currency breakdown, so the aggregate and
    // the breakdown always reconcile (they previously disagreed).
    const orders = await client.query(`SELECT count(*)::int AS total, COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled','completed') THEN total_cents ELSE 0 END),0)::bigint AS paid_cents FROM orders`);
    const ordersByCurrency = await client.query(`SELECT currency, count(*)::int AS total, COALESCE(SUM(CASE WHEN status IN ('paid','fulfilled','completed') THEN total_cents ELSE 0 END),0)::bigint AS paid_cents FROM orders GROUP BY currency ORDER BY total DESC`);
    const convs = await client.query(`SELECT count(*)::int AS open, count(*) FILTER (WHERE status='handoff')::int AS handoff FROM conversations WHERE status IN ('open','pending','handoff')`);
    const attention = await client.query(`SELECT count(*)::int AS pending_approvals FROM approval_requests WHERE status='pending'`);

    // AI containment & response/ops metrics (derived from existing tracked data)
    const msgStats = await client.query(
      `SELECT
         count(*) FILTER (WHERE direction='inbound')::int AS inbound,
         count(*) FILTER (WHERE direction='outbound' AND (sender='ai' OR ai_generated=true))::int AS ai_outbound,
         count(*) FILTER (WHERE direction='outbound' AND sender='agent')::int AS agent_outbound,
         count(*) FILTER (WHERE direction='outbound' AND sender='system')::int AS system_outbound
       FROM messages WHERE created_at >= now() - interval '30 days'`,
    );
    const aiConversations = await client.query(
      `SELECT count(DISTINCT conversation_id)::int AS cnt FROM messages
       WHERE (sender='ai' OR ai_generated=true) AND created_at >= now() - interval '30 days'`,
    );
    const handoffConversations = await client.query(
      `SELECT count(*)::int AS cnt FROM conversations WHERE status='handoff' OR automation_paused=true`,
    );
    const responseTime = await client.query(
      `WITH inbound AS (
         SELECT conversation_id, created_at AS inbound_at,
                ROW_NUMBER() OVER (PARTITION BY conversation_id, date_trunc('hour', created_at) ORDER BY created_at) AS rn
         FROM messages WHERE direction='inbound' AND created_at >= now() - interval '30 days'
       ), first_reply AS (
         SELECT i.conversation_id, i.inbound_at,
                MIN(m.created_at) AS reply_at
         FROM inbound i
         JOIN messages m ON m.conversation_id = i.conversation_id AND m.direction='outbound' AND m.created_at > i.inbound_at AND m.created_at < i.inbound_at + interval '24 hours'
         WHERE i.rn = 1
         GROUP BY i.conversation_id, i.inbound_at
       )
       SELECT count(*)::int AS samples,
              ROUND(AVG(EXTRACT(EPOCH FROM (reply_at - inbound_at))/60.0))::int AS avg_minutes,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (reply_at - inbound_at))/60.0)::int AS median_minutes
       FROM first_reply`,
    );

    const inbound = Number(msgStats.rows[0]?.inbound ?? 0);
    const aiOutbound = Number(msgStats.rows[0]?.ai_outbound ?? 0);
    const agentOutbound = Number(msgStats.rows[0]?.agent_outbound ?? 0);
    const totalOutbound = aiOutbound + agentOutbound + Number(msgStats.rows[0]?.system_outbound ?? 0);
    const aiContainmentRate = totalOutbound > 0 ? Math.round((aiOutbound / totalOutbound) * 1000) / 10 : null;

    const recommendations: Array<{ type: string; priority: string; message: string; entityId?: string; why?: string; impact?: string; suggestedActions?: string[] }> = [];
    for (const c of campaigns.rows) {
      const leads = Number(c.leads), converted = Number(c.converted), spend = Number(c.spend_cents), revenue = Number(c.revenue_cents);
      const rate = leads > 0 ? converted / leads : 0;
      if (spend > 0 && revenue === 0) {
        recommendations.push({
          type: "roi", priority: "high", entityId: c.id,
          message: `Campaign "${c.name}" has internally tracked spend but no attributed revenue recorded.`,
          why: "Source: NEXUS tracking events. Missing revenue may mean incomplete measurement, attribution differences, or no recorded outcomes; this is not a provider billing or profit figure.",
          impact: "Review measurement and outcomes before considering budget changes.",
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
          message: `Campaign "${c.name}" has tracked attributed revenue above twice its recorded spend.`,
          why: "Source: NEXUS tracking events. This is not verified profit or provider-side return; currency, costs, attribution, and refunds need review.",
          impact: "Potential positive signal, not a recommendation to increase spend automatically.",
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
        // A single cross-currency money total is invalid: expose it only when
        // one currency is present, and always provide the per-currency split.
        paidRevenueCents: ordersByCurrency.rows.length <= 1 ? Number(orders.rows[0]?.paid_cents ?? 0) : null,
        paidRevenueByCurrency: ordersByCurrency.rows.map((r: any) => ({ currency: r.currency || "UNKNOWN", paidCents: Number(r.paid_cents) })),
        paidRevenueMixedCurrency: ordersByCurrency.rows.length > 1,
        openConversations: openCount,
        handoffConversations: handoffCount,
        pendingApprovals,
      },
      campaigns: campaigns.rows.map((c: any) => {
        const leads = Number(c.leads), converted = Number(c.converted), spendCents = Number(c.spend_cents), revenueCents = Number(c.revenue_cents);
        return {
          id: c.id, name: c.name, status: c.status, leads, converted, spendCents, revenueCents,
          conversionRate: leads > 0 ? Math.round((converted / leads) * 1000) / 10 : 0,
          roi: spendCents > 0 ? Math.round(((revenueCents - spendCents) / spendCents) * 1000) / 10 : null,
          eventBreakdown: eventsByCampaign.get(c.id) || {},
        };
      }),
      operations: {
        aiContainment: {
          windowDays: 30,
          inboundMessages: inbound,
          aiOutboundMessages: aiOutbound,
          agentOutboundMessages: agentOutbound,
          totalOutboundMessages: totalOutbound,
          aiReplySharePercent: aiContainmentRate,
          conversationsWithAiActivity: Number(aiConversations.rows[0]?.cnt ?? 0),
          conversationsInHandoffOrPaused: Number(handoffConversations.rows[0]?.cnt ?? 0),
        },
        responseTime: {
          windowDays: 30,
          samples: Number(responseTime.rows[0]?.samples ?? 0),
          avgMinutesToFirstReply: responseTime.rows[0]?.avg_minutes == null ? null : Number(responseTime.rows[0].avg_minutes),
          medianMinutesToFirstReply: responseTime.rows[0]?.median_minutes == null ? null : Number(responseTime.rows[0].median_minutes),
        },
      },
      ordersByCurrency: ordersByCurrency.rows.map((r: any) => ({ currency: r.currency || "USD", total: Number(r.total), paidCents: Number(r.paid_cents) })),
      recommendations,
      notes: [
        "Internal campaign advice uses NEXUS tracking events; Meta Ads account advice is shown separately when a live read-only report is available. These sources must not be added together as unique conversions.",
        "Attributed campaign revenue/spend are tracked as value cents in events; confirm currency context per market/account when comparing across regions.",
        "AI containment and response metrics are derived from tracked messages/conversations (last 30 days) and are indicative, not billing-grade guarantees.",
        "Google Analytics (GA4) report data is shown when GA4 is connected with read access (required for GA4 dashboard metrics).",
        "Search Console data (optional) shows Google Search query/page performance and may be delayed; it is not identical to GA4 session data.",
        "Insights are advisory: autonomous optimizations that change spend, budgets, or public publishing remain approval-gated by policy.",
      ],
    };
  });
  if (!includeExternal) return { ...report, ga4: null, searchConsole: null, metaAds: null };
  // Provider HTTP must never hold a tenant DB transaction open. Fetch independently.
  const [ga4Result, searchResult, metaResult] = await Promise.allSettled([
    // Internal summary use: 'summary' detail avoids the ~17-call full GA4 fan-out.
    getGa4DashboardReport(organizationId, userId, days, refresh, "summary"),
    getSearchConsoleReport(organizationId, userId, days),
    getMetaAdsReport(organizationId, userId, days),
  ]);
  const ga4 = ga4Result.status === 'fulfilled' ? ga4Result.value : { connected: undefined, required: true, reportingAvailable: false, message: 'Google Analytics status could not be verified. Retry; a new connection is not automatically required.', reports: {}, errors: ['Google Analytics request failed'] };
  const searchConsole = searchResult.status === 'fulfilled' ? searchResult.value : { connected: undefined, required: false, reportingAvailable: false, message: 'Search Console status could not be verified. Retry; a new connection is not automatically required.', reports: {}, errors: ['Search Console request failed'] };
  const metaAds = metaResult.status === 'fulfilled' ? metaResult.value : null;
  return { ...report, ga4, searchConsole, metaAds, recommendations: [...report.recommendations, ...(metaAds ? metaAdvisory(metaAds) : [])] };
}
