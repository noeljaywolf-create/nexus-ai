import { z } from "zod";
import { getAttentionQueue } from "../../operations/attention.service.js";
import { attentionQuerySchema } from "../../operations/attention.schemas.js";
import { getInboxCounts } from "../../operations/workspace-overview.service.js";
import { getSystemHealth } from "../../operations/system-health.service.js";
import { discoverSettings } from "../../settings/settings-discovery.service.js";
import * as campaignService from "../../marketing/campaign.service.js";
import { insightsQuerySchema, listCampaignsQuerySchema } from "../../marketing/campaign.schemas.js";
import * as orderService from "../../orders/orders.service.js";
import { listOrdersQuerySchema } from "../../orders/orders.schemas.js";
import { listApprovalRequests } from "../../approvals/approvals.service.js";
import { getGa4DashboardReport } from "../../ads/ga4-reports.service.js";
import { listWebsiteInspections, getWebsiteInspection } from "../../website/website.service.js";
import { listDomainEvents } from "../../../events/domain-events.js";
import { listInventoryQuerySchema } from "../../inventory/inventory.schemas.js";
import { listInventory } from "../../inventory/inventory.service.js";

/**
 * Unified AI tool registry: the single set of capabilities the internal
 * assistant may invoke. Each tool declares what it touches so orchestration is
 * auditable: required permission, side-effect class, timeout and a strict
 * input schema. Tools call existing service-layer logic only — never raw SQL,
 * never env/secrets, and they are always scoped to the caller's organization
 * (the context is created server-side; the model cannot choose a tenant).
 */

export type ToolSideEffect = "read" | "governed_write";

export interface AssistantToolContext {
  organizationId: string;
  userId: string;
}

export interface AssistantToolResult {
  tool: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export interface AssistantTool {
  name: string;
  description: string;
  permission: string;
  sideEffect: ToolSideEffect;
  timeoutMs: number;
  input: z.ZodTypeAny;
  execute: (context: AssistantToolContext, input: unknown) => Promise<unknown>;
}

const empty = z.object({}).strict();

export const ASSISTANT_TOOLS: AssistantTool[] = [
  {
    name: "get_attention_queue", description: "Prioritized items needing a person (handoffs, unanswered chats, stale threads, hot leads).",
    permission: "conversation:read", sideEffect: "read", timeoutMs: 8000, input: attentionQuerySchema.partial(),
    execute: (ctx, input) => getAttentionQueue(ctx.organizationId, ctx.userId, attentionQuerySchema.parse({ ...(input as object), limit: (input as { limit?: number }).limit ?? 20 })),
  },
  {
    name: "get_inbox_counts", description: "Inbox queue counts by view (all, mine, unassigned, needs-reply, handoffs, follow-ups).",
    permission: "conversation:read", sideEffect: "read", timeoutMs: 8000, input: empty,
    execute: (ctx) => getInboxCounts(ctx.organizationId, ctx.userId),
  },
  {
    name: "get_marketing_performance", description: "Campaign performance overview ranked by score, with leads/conversions/ROI per campaign and cross-campaign suggestions.",
    permission: "campaign:read", sideEffect: "read", timeoutMs: 10000, input: z.object({ days: z.number().int().min(1).max(90).default(30), limit: z.number().int().min(1).max(20).default(10) }),
    execute: (ctx, input) => { const parsed = input as { days: number; limit: number }; return campaignService.getCampaignsOverview(ctx.organizationId, ctx.userId, insightsQuerySchema.parse({ days: parsed.days, limit: parsed.limit })); },
  },
  {
    name: "list_campaigns", description: "List campaigns with status, goal and budget.",
    permission: "campaign:read", sideEffect: "read", timeoutMs: 8000, input: listCampaignsQuerySchema.partial(),
    execute: (ctx, input) => campaignService.listCampaigns(ctx.organizationId, ctx.userId, listCampaignsQuerySchema.parse(input)),
  },
  {
    name: "get_campaign_insights", description: "One campaign's period stats, trend and recommendations.",
    permission: "campaign:read", sideEffect: "read", timeoutMs: 10000, input: z.object({ campaignId: z.string().uuid(), days: z.number().int().min(1).max(90).default(30) }),
    execute: (ctx, input) => { const parsed = input as { campaignId: string; days: number }; return campaignService.getCampaignInsights(ctx.organizationId, ctx.userId, parsed.campaignId, insightsQuerySchema.parse({ days: parsed.days, limit: 10 })); },
  },
  {
    name: "get_orders", description: "Recent orders with status, totals and currency.",
    permission: "order:read", sideEffect: "read", timeoutMs: 8000, input: listOrdersQuerySchema.partial(),
    execute: (ctx, input) => orderService.listOrders(ctx.organizationId, ctx.userId, listOrdersQuerySchema.parse(input)),
  },
  {
    name: "get_inventory", description: "Inventory items with stock and status.",
    permission: "inventory:read", sideEffect: "read", timeoutMs: 8000, input: listInventoryQuerySchema.partial(),
    execute: (ctx, input) => listInventory(ctx.organizationId, ctx.userId, listInventoryQuerySchema.parse(input)),
  },
  {
    name: "get_pending_approvals", description: "Pending governed actions awaiting a human decision.",
    permission: "approval:read", sideEffect: "read", timeoutMs: 8000, input: z.object({ limit: z.number().int().min(1).max(50).default(10) }),
    execute: (ctx, input) => listApprovalRequests(ctx.organizationId, ctx.userId, "pending", (input as { limit: number }).limit, 0),
  },
  {
    name: "get_system_health", description: "Operational health: queue depths, stuck work, AI budget and actionable alerts.",
    permission: "audit:read", sideEffect: "read", timeoutMs: 8000, input: empty,
    execute: (ctx) => getSystemHealth(ctx.organizationId, ctx.userId),
  },
  {
    name: "get_settings", description: "Redacted settings discovery (org, members, AI, WhatsApp, integrations, automation, budget). Never returns secrets.",
    permission: "audit:read", sideEffect: "read", timeoutMs: 10000, input: z.object({ category: z.enum(["organization", "members", "ai", "whatsapp", "marketing", "automation", "integration", "budget"]).optional() }),
    execute: async (ctx, input) => {
      const discovery = await discoverSettings(ctx.organizationId, ctx.userId);
      const category = (input as { category?: keyof typeof discovery.categories }).category;
      return category ? { generatedAt: discovery.generatedAt, category, settings: discovery.categories[category] } : discovery;
    },
  },
  {
    name: "get_website_analytics", description: "GA4 read-only analytics for the connected property (sessions, users, channels, daily). Distinct from Search Console impressions.",
    permission: "campaign:read", sideEffect: "read", timeoutMs: 15000, input: z.object({ days: z.number().int().min(1).max(90).default(30) }),
    execute: (ctx, input) => getGa4DashboardReport(ctx.organizationId, ctx.userId, (input as { days: number }).days, false, "summary"),
  },
  {
    name: "get_website_health_report", description: "Latest website inspection report (broken links, redirects, metadata, images, tracking).",
    permission: "campaign:read", sideEffect: "read", timeoutMs: 8000, input: empty,
    execute: async (ctx) => {
      const { inspections } = await listWebsiteInspections(ctx.organizationId, ctx.userId, 1);
      if (!inspections[0]) return { inspection: null, pages: [], note: "No website inspection yet." };
      return getWebsiteInspection(ctx.organizationId, ctx.userId, inspections[0].id);
    },
  },
  {
    name: "get_recent_events",
    description: "Recent durable domain events (orders, approvals, conversations).",
    permission: "audit:read", sideEffect: "read", timeoutMs: 8000, input: z.object({ eventType: z.string().max(100).optional(), limit: z.number().int().min(1).max(100).default(30) }),
    execute: (ctx, input) => { const parsed = input as { eventType?: string; limit: number }; return listDomainEvents(ctx.organizationId, ctx.userId, parsed); },
  },
];

export function getAssistantTool(name: string): AssistantTool | undefined {
  return ASSISTANT_TOOLS.find((tool) => tool.name === name);
}

/** Execute one tool with validation and its declared timeout; never throws. */
export async function executeAssistantTool(tool: AssistantTool, context: AssistantToolContext, rawInput: unknown): Promise<AssistantToolResult> {
  let input: unknown;
  try {
    input = tool.input.parse(rawInput ?? {});
  } catch {
    return { tool: tool.name, ok: false, error: "Invalid tool input" };
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${tool.timeoutMs}ms`)), tool.timeoutMs);
    });
    const data = await Promise.race([tool.execute(context, input), timeout]);
    return { tool: tool.name, ok: true, data };
  } catch (error) {
    return { tool: tool.name, ok: false, error: (error instanceof Error ? error.message : "Tool failed").slice(0, 300) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Run tools with bounded parallelism (2 at a time). Each tool opens its own
 * tenant transaction, so unbounded parallelism could borrow more pool
 * connections than a workspace has and starve workers. All are independent
 * reads; every result is settled (one failure never aborts the others).
 */
export async function executeAssistantTools(names: string[], context: AssistantToolContext): Promise<AssistantToolResult[]> {
  const tools = names.map(getAssistantTool).filter((tool): tool is AssistantTool => Boolean(tool));
  const results: AssistantToolResult[] = new Array(tools.length);
  let next = 0;
  const runWorker = async () => {
    while (next < tools.length) {
      const index = next++;
      const tool = tools[index]!;
      try { results[index] = await executeAssistantTool(tool, context, {}); }
      catch { results[index] = { tool: tool.name, ok: false, error: "Tool crashed" }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, tools.length) }, runWorker));
  return results;
}
