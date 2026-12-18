import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError, forbidden } from "../../errors.js";
import { z } from "zod";
import { requireApiKey } from "../../middleware/api-key.js";
import { dbRateLimit } from "../../middleware/db-rate-limit.js";
import { apiKeyHasScope } from "../api-keys/scopes.js";
import {
  searchContacts,
  searchContactsQuerySchema,
} from "../contacts/contacts.service.js";
import * as campaignService from "../marketing/campaign.service.js";
import {
  createCampaignSchema,
  insightsQuerySchema,
  listCampaignsQuerySchema,
  listLeadsQuerySchema,
  updateCampaignSchema,
} from "../marketing/campaign.schemas.js";
import { attentionQuerySchema } from "../operations/attention.schemas.js";
import { getAttentionQueue } from "../operations/attention.service.js";
import { trackingEventSchema } from "../marketing/tracking.schemas.js";
import { ingestTrackingEvent } from "../marketing/tracking.service.js";
import * as orderService from "../orders/orders.service.js";
import { createOrderSchema, listOrdersQuerySchema, updateOrderSchema } from "../orders/orders.schemas.js";
import * as conversationsService from "../whatsapp/conversations.service.js";
import {
  listConversationsQuerySchema,
  replySchema,
} from "../whatsapp/whatsapp.schemas.js";
import { withTenantTransaction } from "../../db.js";
import { recordAudit } from "../audit/audit.service.js";
import { getSystemHealth } from "../operations/system-health.service.js";
import { discoverSettings } from "../settings/settings-discovery.service.js";
import { getGa4DashboardReport } from "../ads/ga4-reports.service.js";
import { getWebsiteInspection, listWebsiteInspections, requestWebsiteInspection } from "../website/website.service.js";
import { listDomainEvents } from "../../events/domain-events.js";
import { listApprovalRequests } from "../approvals/approvals.service.js";
import { getOptimizationReport } from "../optimization/optimization.service.js";

/* ------------------------------------------------------------------ */
/* Minimal JSON-RPC 2.0 types (MCP transport)                          */
/* ------------------------------------------------------------------ */

type JsonRpcId = string | number | null;

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

interface ToolContext {
  organizationId: string;
  apiKeyId: string;
  scopes: string[];
}

interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  scope: string;
  handler: (context: ToolContext, args: unknown) => Promise<unknown>;
}

function rpcResult(id: JsonRpcId, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(
  id: JsonRpcId,
  code: number,
  message: string,
): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolText(value: unknown, isError = false): Record<string, unknown> {
  return {
    content: [
      {
        type: "text",
        text:
          typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
    isError,
  };
}

function normalizeArgs(args: unknown): Record<string, unknown> {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) {
    throw new Error("Tool arguments must be an object");
  }
  return args as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/* Tool registry — every tool is tenant-scoped by the API key          */
/* ------------------------------------------------------------------ */

const updateCampaignToolSchema = updateCampaignSchema.extend({
  campaignId: z.uuid(),
});
const listLeadsToolSchema = listLeadsQuerySchema.extend({
  campaignId: z.uuid(),
});
const getConversationToolSchema = z.object({
  conversationId: z.uuid(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: z.string().max(200).optional(),
});
const assistToolSchema = z.object({ conversationId: z.uuid() });
const replyToolSchema = replySchema.extend({ conversationId: z.uuid(), idempotencyKey: z.string().min(1).max(200).optional() });
const statsToolSchema = z.object({ campaignId: z.uuid() });
const insightsToolSchema = z.object({ campaignId: z.uuid(), days: z.number().int().min(1).max(90).optional() });
const overviewToolSchema = z.object({ days: z.number().int().min(1).max(90).optional(), limit: z.number().int().min(1).max(50).optional() });
const attentionToolSchema = z.object({ limit: z.number().int().min(1).max(100).optional() });
const getOrderToolSchema = z.object({ orderId: z.uuid() });
const updateOrderToolSchema = updateOrderSchema.extend({ orderId: z.uuid() });

const TOOLS: ToolDefinition[] = [
  {
    name: "list_campaigns",
    description:
      "List marketing campaigns for this organization, optionally filtered by status or a search term.",
    scope: "campaigns:read",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["draft", "active", "paused", "completed"],
        },
        search: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const query = listCampaignsQuerySchema.parse(normalizeArgs(args));
      return campaignService.listCampaigns(
        context.organizationId,
        null,
        query,
      );
    },
  },
  {
    name: "create_campaign",
    description:
      "Create a marketing campaign. Set externalRef to the value you will use in WhatsApp referral links so inbound leads are attributed automatically.",
    scope: "campaigns:write",
    inputSchema: {
      type: "object",
      required: ["name"],
      properties: {
        name: { type: "string" },
        goal: { type: "string" },
        externalRef: { type: "string" },
        budgetCents: { type: "integer", minimum: 0 },
        startsAt: { type: "string", format: "date-time" },
        endsAt: { type: "string", format: "date-time" },
        status: {
          type: "string",
          enum: ["draft", "active", "paused", "completed"],
        },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const input = createCampaignSchema.parse(normalizeArgs(args));
      return campaignService.createCampaign(
        context.organizationId,
        null,
        input,
      );
    },
  },
  {
    name: "update_campaign",
    description: "Update fields on an existing campaign.",
    scope: "campaigns:write",
    inputSchema: {
      type: "object",
      required: ["campaignId"],
      properties: {
        campaignId: { type: "string", format: "uuid" },
        name: { type: "string" },
        goal: { type: "string" },
        externalRef: { type: "string" },
        budgetCents: { type: "integer", minimum: 0 },
        startsAt: { type: "string", format: "date-time" },
        endsAt: { type: "string", format: "date-time" },
        status: {
          type: "string",
          enum: ["draft", "active", "paused", "completed"],
        },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const { campaignId, ...patch } = updateCampaignToolSchema.parse(
        normalizeArgs(args),
      );
      return campaignService.updateCampaign(
        context.organizationId,
        null,
        campaignId,
        patch,
      );
    },
  },
  {
    name: "get_campaign_stats",
    description:
      "Get funnel totals, event counts, and lead/conversion statistics for one campaign.",
    scope: "campaigns:read",
    inputSchema: {
      type: "object",
      required: ["campaignId"],
      properties: {
        campaignId: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const { campaignId } = statsToolSchema.parse(normalizeArgs(args));
      return campaignService.getCampaignStats(
        context.organizationId,
        null,
        campaignId,
      );
    },
  },
  {
    name: "get_campaign_insights",
    description:
      "Get campaign performance insights: stats, time-series trend, and actionable recommendations for a period.",
    scope: "campaigns:read",
    inputSchema: {
      type: "object",
      required: ["campaignId"],
      properties: {
        campaignId: { type: "string", format: "uuid" },
        days: { type: "integer", minimum: 1, maximum: 90 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const parsed = insightsToolSchema.parse(normalizeArgs(args));
      return campaignService.getCampaignInsights(
        context.organizationId,
        null,
        parsed.campaignId,
        insightsQuerySchema.parse({ days: parsed.days ?? 30, limit: 10 }),
      );
    },
  },
  {
    name: "compare_campaigns",
    description:
      "Compare and rank campaigns by performance, with summary metrics and improvement suggestions.",
    scope: "campaigns:read",
    inputSchema: {
      type: "object",
      properties: {
        days: { type: "integer", minimum: 1, maximum: 90 },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const parsed = overviewToolSchema.parse(normalizeArgs(args));
      return campaignService.getCampaignsOverview(
        context.organizationId,
        null,
        insightsQuerySchema.parse({ days: parsed.days ?? 30, limit: parsed.limit ?? 10 }),
      );
    },
  },
  {
    name: "get_attention_queue",
    description:
      "Get prioritized items that need action now (handoffs, unanswered conversations, hot leads, stale threads, underperforming campaigns) with suggested actions.",
    scope: "conversations:read",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const parsed = attentionToolSchema.parse(normalizeArgs(args));
      return getAttentionQueue(context.organizationId, null, attentionQuerySchema.parse({ limit: parsed.limit ?? 30 }));
    },
  },
  {
    name: "list_leads",
    description:
      "List leads attributed to a campaign, with qualification stage and score.",
    scope: "campaigns:read",
    inputSchema: {
      type: "object",
      required: ["campaignId"],
      properties: {
        campaignId: { type: "string", format: "uuid" },
        status: {
          type: "string",
          enum: [
            "new",
            "contacted",
            "qualified",
            "handoff",
            "converted",
            "lost",
          ],
        },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const { campaignId, ...query } = listLeadsToolSchema.parse(
        normalizeArgs(args),
      );
      return campaignService.listLeads(
        context.organizationId,
        null,
        campaignId,
        query,
      );
    },
  },
  {
    name: "search_contacts",
    description:
      "Search WhatsApp contacts/leads by name, phone, wa_id, or email.",
    scope: "contacts:read",
    inputSchema: {
      type: "object",
      properties: {
        search: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const query = searchContactsQuerySchema.parse(normalizeArgs(args));
      return searchContacts(context.organizationId, null, query);
    },
  },
  {
    name: "list_conversations",
    description:
      "List WhatsApp conversations, newest activity first, with contact and last-message preview.",
    scope: "conversations:read",
    inputSchema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["open", "pending", "handoff", "closed"],
        },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const query = listConversationsQuerySchema.parse(normalizeArgs(args));
      return conversationsService.listConversations(
        context.organizationId,
        null,
        query,
      );
    },
  },
  {
    name: "get_conversation",
    description:
      "Read one conversation with recent messages in newest-first order. Use nextCursor for older messages.",
    scope: "conversations:read",
    inputSchema: {
      type: "object",
      required: ["conversationId"],
      properties: {
        conversationId: { type: "string", format: "uuid" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        cursor: { type: "string" },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const parsed = getConversationToolSchema.parse(normalizeArgs(args));
      return conversationsService.getConversation(
        context.organizationId,
        null,
        parsed.conversationId,
        { limit: parsed.limit ?? 50, cursor: parsed.cursor },
      );
    },
  },
  {
    name: "get_conversation_assist",
    description:
      "Generate agent assist for a conversation: summary, detected intent, next-best action, and suggested replies (LLM-backed with deterministic fallback).",
    scope: "conversations:read",
    inputSchema: {
      type: "object",
      required: ["conversationId"],
      properties: {
        conversationId: { type: "string", format: "uuid" },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const { conversationId } = assistToolSchema.parse(normalizeArgs(args));
      return conversationsService.getConversationAssist(context.organizationId, null, conversationId);
    },
  },
  {
    name: "send_whatsapp_reply",
    description:
      "Durably queue a WhatsApp text reply on an existing conversation as an agent. Returns a queued message; delivery is asynchronous. Provide idempotencyKey to safely retry.",
    scope: "conversations:write",
    inputSchema: {
      type: "object",
      required: ["conversationId", "text"],
      properties: {
        conversationId: { type: "string", format: "uuid" },
        text: { type: "string", minLength: 1, maxLength: 4000 },
        idempotencyKey: { type: "string" },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const parsed = replyToolSchema.parse(normalizeArgs(args));
      return conversationsService.replyToConversation(
        context.organizationId,
        null,
        parsed.conversationId,
        parsed.text,
        undefined,
        parsed.idempotencyKey,
      );
    },
  },
  {
    name: "track_event",
    description:
      "Record a marketing funnel or ROI event (impression, click, lead, reply, qualified, handoff, converted, spend, refunded). Include valueCents for spend/revenue/refund attribution. Pass externalId for idempotency.",
    scope: "tracking:write",
    inputSchema: {
      type: "object",
      required: ["eventType"],
      properties: {
        eventType: {
          type: "string",
          enum: [
            "impression",
            "click",
            "lead",
            "message_sent",
            "reply",
            "qualified",
            "handoff",
            "converted",
            "spend",
            "refunded",
          ],
        },
        campaignId: { type: "string", format: "uuid" },
        externalRef: { type: "string" },
        externalId: { type: "string" },
        contactId: { type: "string", format: "uuid" },
        waId: { type: "string" },
        phone: { type: "string" },
        email: { type: "string", format: "email" },
        contactName: { type: "string" },
        score: { type: "integer", minimum: 0, maximum: 100 },
        valueCents: { type: "integer", minimum: 0, description: "Cost for spend/click/impression, or revenue for converted" },
        currency: { type: "string" },
        occurredAt: { type: "string", format: "date-time" },
        metadata: { type: "object" },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const input = trackingEventSchema.parse(normalizeArgs(args));
      return ingestTrackingEvent(context.organizationId, input);
    },
  },
  {
    name: "list_orders",
    description: "List commerce orders/sales with attribution and line items.",
    scope: "order:read",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["draft", "pending", "paid", "fulfilled", "cancelled", "refunded"] },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        offset: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const query = listOrdersQuerySchema.parse(normalizeArgs(args));
      return orderService.listOrders(context.organizationId, null, query);
    },
  },
  {
    name: "get_order",
    description: "Get a single order with its items and attribution.",
    scope: "order:read",
    inputSchema: {
      type: "object",
      required: ["orderId"],
      properties: { orderId: { type: "string", format: "uuid" } },
      additionalProperties: false,
    },
    async handler(context, args) {
      const { orderId } = getOrderToolSchema.parse(normalizeArgs(args));
      return { order: await orderService.getOrder(context.organizationId, null, orderId) };
    },
  },
  {
    name: "create_order",
    description:
      "Create an order/sale linked to contact/campaign/conversation/lead. Paid/fulfilled orders can attribute conversion revenue and optionally adjust tracked inventory.",
    scope: "order:manage",
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        contactId: { type: ["string", "null"], format: "uuid" },
        campaignId: { type: ["string", "null"], format: "uuid" },
        conversationId: { type: ["string", "null"], format: "uuid" },
        leadId: { type: ["string", "null"], format: "uuid" },
        status: { type: "string", enum: ["draft", "pending", "paid", "fulfilled", "cancelled", "refunded"] },
        currency: { type: "string" },
        externalId: { type: ["string", "null"] },
        notes: { type: ["string", "null"] },
        adjustInventory: { type: "boolean" },
        metadata: { type: "object" },
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              inventoryItemId: { type: "string", format: "uuid" },
              name: { type: "string" },
              sku: { type: ["string", "null"] },
              quantity: { type: "integer", minimum: 1 },
              unitPriceCents: { type: "integer", minimum: 0 },
              metadata: { type: "object" },
            },
          },
        },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const input = createOrderSchema.parse(normalizeArgs(args));
      return { order: await orderService.createOrder(context.organizationId, null, input) };
    },
  },
  {
    name: "update_order",
    description: "Update order status/notes/metadata. Status transitions to paid/fulfilled attribute revenue; cancelling/refunding can restock adjusted inventory.",
    scope: "order:manage",
    inputSchema: {
      type: "object",
      required: ["orderId"],
      properties: {
        orderId: { type: "string", format: "uuid" },
        status: { type: "string", enum: ["draft", "pending", "paid", "fulfilled", "cancelled", "refunded"] },
        notes: { type: ["string", "null"] },
        adjustInventory: { type: "boolean" },
        metadata: { type: "object" },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const { orderId, ...patch } = updateOrderToolSchema.parse(normalizeArgs(args));
      return { order: await orderService.updateOrder(context.organizationId, null, orderId, patch) };
    },
  },
  /* ---------------- platform intelligence (read-only, redacted) ---------------- */
  {
    name: "get_system_health",
    description: "Operational health for this organization: queue depths, stuck work, AI budget utilization (incl. reservations) and actionable alerts.",
    scope: "org:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler(context) { return getSystemHealth(context.organizationId, null); },
  },
  {
    name: "get_settings",
    description: "Discover this organization's settings by category (org, members, AI, WhatsApp, marketing integrations, automation policy, budget). Secrets are ALWAYS redacted: only whether credentials are configured is returned.",
    scope: "org:read",
    inputSchema: { type: "object", properties: { category: { type: "string", enum: ["organization", "members", "ai", "whatsapp", "marketing", "automation", "integration", "budget"] } }, additionalProperties: false },
    async handler(context, args) {
      const { category } = z.object({ category: z.enum(["organization", "members", "ai", "whatsapp", "marketing", "automation", "integration", "budget"]).optional() }).parse(normalizeArgs(args));
      const discovery = await discoverSettings(context.organizationId, null);
      if (!category) return discovery;
      return { generatedAt: discovery.generatedAt, category, settings: discovery.categories[category] };
    },
  },
  {
    name: "get_connected_integrations",
    description: "List connected integrations for this organization with sanitized metadata (provider, public config ids, which credential fields are configured). Never returns tokens.",
    scope: "org:read",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async handler(context) {
      const discovery = await discoverSettings(context.organizationId, null);
      return { integrations: discovery.categories.integration };
    },
  },
  {
    name: "get_pending_approvals",
    description: "List pending approval requests (governed actions waiting for a human) with a bounded page.",
    scope: "org:read",
    inputSchema: { type: "object", properties: { limit: { type: "integer", minimum: 1, maximum: 100 }, offset: { type: "integer", minimum: 0 } }, additionalProperties: false },
    async handler(context, args) {
      const { limit, offset } = z.object({ limit: z.number().int().min(1).max(100).default(20), offset: z.number().int().min(0).default(0) }).parse(normalizeArgs(args));
      return listApprovalRequests(context.organizationId, null, "pending", limit, offset);
    },
  },
  {
    name: "get_marketing_insights",
    description: "Core marketing report from NEXUS records (campaigns, leads, revenue attribution, AI containment, response times, recommendations). Does NOT include external platform data (use get_website_analytics for GA4).",
    scope: "campaigns:read",
    inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 365 } }, additionalProperties: false },
    async handler(context, args) {
      const { days } = z.object({ days: z.number().int().min(1).max(365).default(30) }).parse(normalizeArgs(args));
      const report = await getOptimizationReport(context.organizationId, null, days, false, false);
      return report;
    },
  },
  {
    name: "get_website_analytics",
    description: "GA4 read-only website analytics (sessions, users, channels, daily trend) for the connected property, summary detail. Clearly distinct from Search Console impressions. Returns an honest not-connected state when unavailable.",
    scope: "website:read",
    inputSchema: { type: "object", properties: { days: { type: "integer", minimum: 1, maximum: 365 } }, additionalProperties: false },
    async handler(context, args) {
      const { days } = z.object({ days: z.number().int().min(1).max(365).default(30) }).parse(normalizeArgs(args));
      return getGa4DashboardReport(context.organizationId, null, days, false, "summary");
    },
  },
  {
    name: "inspect_website",
    description: "Queue a bounded, SSRF-safe website inspection (broken links, redirect chains, missing metadata, broken images, tracking presence). Returns the queued inspection; nothing on the website is modified.",
    scope: "website:inspect",
    inputSchema: { type: "object", required: ["url"], properties: { url: { type: "string", description: "http(s) site URL" } }, additionalProperties: false },
    async handler(context, args) {
      const { url } = z.object({ url: z.string().trim().min(4).max(2048) }).parse(normalizeArgs(args));
      return requestWebsiteInspection(context.organizationId, null, { url });
    },
  },
  {
    name: "get_website_health_report",
    description: "Latest website inspection report (or a specific inspection): summary counts, per-URL classifications and issues. Read-only.",
    scope: "website:read",
    inputSchema: { type: "object", properties: { inspectionId: { type: "string", format: "uuid" } }, additionalProperties: false },
    async handler(context, args) {
      const { inspectionId } = z.object({ inspectionId: z.uuid().optional() }).parse(normalizeArgs(args));
      if (inspectionId) return getWebsiteInspection(context.organizationId, null, inspectionId);
      const { inspections } = await listWebsiteInspections(context.organizationId, null, 1);
      const latest = inspections[0];
      if (!latest) return { inspection: null, pages: [], note: "No website inspection yet. Run inspect_website to create one." };
      return getWebsiteInspection(context.organizationId, null, latest.id);
    },
  },
  {
    name: "get_recent_business_events",
    description: "Recent durable domain events for this organization (orders, approvals, inbound conversations, …) with optional type filter.",
    scope: "events:read",
    inputSchema: { type: "object", properties: { eventType: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200 } }, additionalProperties: false },
    async handler(context, args) {
      const parsed = z.object({ eventType: z.string().max(100).optional(), limit: z.number().int().min(1).max(200).default(50) }).parse(normalizeArgs(args));
      return listDomainEvents(context.organizationId, null, parsed);
    },
  },
  {
    name: "request_approval",
    description: "Create a governed approval request for a consequential action (publishing, broadcast, ad or budget changes, settings). The automation policy is evaluated server-side: blocked actions are refused; the action is NOT executed here. Requires a human decision.",
    scope: "campaigns:write",
    inputSchema: {
      type: "object", required: ["actionType", "title"],
      properties: {
        actionType: { type: "string", enum: ["content.publish", "content.schedule", "campaign.broadcast", "ads.create", "ads.manage", "ads.budget_change", "learning.apply", "quote.send"] },
        title: { type: "string", maxLength: 200 },
        reason: { type: "string", maxLength: 1000 },
        riskLevel: { type: "string", enum: ["low", "medium", "high", "critical"] },
        resourceType: { type: "string", maxLength: 100 },
        resourceId: { type: "string", format: "uuid" },
        spendCents: { type: "integer", minimum: 0 },
      },
      additionalProperties: false,
    },
    async handler(context, args) {
      const input = normalizeArgs(args);
      const parsed = z.object({
        actionType: z.enum(["content.publish", "content.schedule", "campaign.broadcast", "ads.create", "ads.manage", "ads.budget_change", "learning.apply", "quote.send"]),
        title: z.string().min(1).max(200), reason: z.string().max(1000).optional(),
        riskLevel: z.enum(["low", "medium", "high", "critical"]).default("high"),
        resourceType: z.string().max(100).optional(), resourceId: z.uuid().optional(), spendCents: z.number().int().min(0).optional(),
      }).parse(input);
      // Same policy gate as the internal approval route: never bypass policy.
      const { evaluateAction, createApprovalRequest } = await import("../approvals/approvals.service.js");
      // Conditional spreads keep exactOptionalPropertyTypes happy (no explicit undefined).
      const common = {
        actionType: parsed.actionType,
        riskLevel: parsed.riskLevel,
        ...(parsed.reason ? { reason: parsed.reason } : {}),
        ...(parsed.resourceType ? { resourceType: parsed.resourceType } : {}),
        ...(parsed.resourceId ? { resourceId: parsed.resourceId } : {}),
        ...(parsed.spendCents !== undefined ? { spendCents: parsed.spendCents } : {}),
      };
      const evaluation = await evaluateAction(context.organizationId, null, { ...common, title: parsed.title, requestedBySource: "ai" });
      if (evaluation.decision === "blocked") throw new AppError(400, evaluation.reason, "POLICY_BLOCKED");
      const request = await createApprovalRequest(context.organizationId, null, {
        ...common, title: parsed.title, reason: parsed.reason ?? evaluation.reason, requestedBySource: "ai",
      });
      return { approval: request, policyDecision: evaluation.decision, executed: false, note: "A human must decide this request; nothing was executed." };
    },
  },
];

/* ------------------------------------------------------------------ */
/* MCP resources: read-oriented, redacted platform overviews           */
/* ------------------------------------------------------------------ */

interface ResourceDefinition { uri: string; name: string; description: string; mimeType: string; scope: string; read: (organizationId: string) => Promise<unknown> }

const RESOURCES: ResourceDefinition[] = [
  { uri: "nexus://organization/overview", name: "Organization overview", description: "Workspace identity, member role counts, AI/WhatsApp/budget summary (redacted).", mimeType: "application/json", scope: "org:read",
    read: async (orgId) => { const d = await discoverSettings(orgId, null); return { organization: d.categories.organization, members: d.categories.members, budget: d.categories.budget, generatedAt: d.generatedAt }; } },
  { uri: "nexus://organization/configuration", name: "Organization configuration", description: "Settings by category; credentials only as configured/not-configured.", mimeType: "application/json", scope: "org:read",
    read: async (orgId) => discoverSettings(orgId, null) },
  { uri: "nexus://integrations/active", name: "Active integrations", description: "Connected providers with sanitized metadata and configured credential field names.", mimeType: "application/json", scope: "org:read",
    read: async (orgId) => { const d = await discoverSettings(orgId, null); return { integrations: d.categories.integration, whatsapp: d.categories.whatsapp }; } },
  { uri: "nexus://operations/alerts", name: "Current operational alerts", description: "Actionable health alerts for this workspace (queues, stuck work, budget).", mimeType: "application/json", scope: "org:read",
    read: async (orgId) => getSystemHealth(orgId, null) },
  { uri: "nexus://marketing/overview", name: "Marketing overview", description: "NEXUS campaign/lead/revenue summary and recommendations for the last 30 days.", mimeType: "application/json", scope: "campaigns:read",
    read: async (orgId) => getOptimizationReport(orgId, null, 30, false, false) },
  { uri: "nexus://website/overview", name: "Website overview", description: "Latest website inspection summary and GA4 availability state.", mimeType: "application/json", scope: "website:read",
    read: async (orgId) => {
      const { inspections } = await listWebsiteInspections(orgId, null, 1);
      let latest: unknown = null;
      if (inspections[0]) latest = await getWebsiteInspection(orgId, null, inspections[0].id);
      const ga4 = await getGa4DashboardReport(orgId, null, 7, false, "summary").catch(() => ({ connected: undefined, reportingAvailable: false, message: "GA4 status could not be verified." }));
      return { latestInspection: latest, ga4: { connected: (ga4 as { connected?: boolean }).connected ?? null, reportingAvailable: (ga4 as { reportingAvailable?: boolean }).reportingAvailable ?? false } };
    } },
  { uri: "nexus://crm/overview", name: "CRM overview", description: "Attention queue and inbox counts (tenant-scoped).", mimeType: "application/json", scope: "conversations:read",
    read: async (orgId) => ({ attention: await getAttentionQueue(orgId, null, attentionQuerySchema.parse({ limit: 30 })) }) },
  { uri: "nexus://events/recent", name: "Recent business events", description: "Latest durable domain events (orders, approvals, conversations).", mimeType: "application/json", scope: "events:read",
    read: async (orgId) => listDomainEvents(orgId, null, { limit: 50 }) },
];

/** Audit one MCP operation inside the tenant (no secrets, bounded metadata). */
async function auditMcp(organizationId: string, action: string, metadata: Record<string, unknown>): Promise<void> {
  await withTenantTransaction(organizationId, null, async (client) => {
    await recordAudit({ organizationId, actorUserId: null, action, resourceType: "mcp", metadata }, client);
  }).catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Transport                                                           */
/* ------------------------------------------------------------------ */

function sendJsonRpc(
  reply: FastifyReply,
  body: Record<string, unknown>,
): FastifyReply {
  const accept = reply.request.headers.accept ?? "";
  const wantsSse = accept.split(",").some((part) => {
    const [type, ...parameters] = part.trim().split(";");
    return type === "text/event-stream" && !parameters.some((p) => /^q=0(?:\.0*)?$/.test(p.trim()));
  });
  if (wantsSse) {
    return reply.code(200).header("cache-control", "no-cache")
      .type("text/event-stream").send(`event: message\ndata: ${JSON.stringify(body)}\n\n`);
  }
  return reply.code(200).send(body);
}

export async function mcpRoutes(app: FastifyInstance): Promise<void> {
  const allowedOrigins = new Set(env.MCP_ALLOWED_ORIGINS.split(",").map((origin) => origin.trim()).filter(Boolean));
  const validateOrigin = async (request: FastifyRequest): Promise<void> => {
    const origin = request.headers.origin;
    if (origin !== undefined && (origin === "null" || !allowedOrigins.has(origin))) {
      throw forbidden("MCP Origin is not allowed");
    }
  };
  // Process-local, bounded sessions. No header remains a supported stateless mode.
  const sessions = new Map<string, { keyId: string; organizationId: string; expires: number }>();
  const sweep = (): void => {
    for (const [id, session] of sessions) if (session.expires <= Date.now()) sessions.delete(id);
  };
  const cleanup = setInterval(sweep, 60_000);
  cleanup.unref();
  app.addHook("onClose", async () => { clearInterval(cleanup); sessions.clear(); });

  // Per-API-key ceiling (shared across instances) against runaway MCP clients.
  const mcpLimit = dbRateLimit({ max: 240, windowMs: 60_000, key: (request) => request.apiKey ? `api_key:${request.apiKey.id}` : undefined });

  app.delete("/mcp", { preHandler: [validateOrigin, requireApiKey] }, async (request, reply) => {
    const id = request.headers["mcp-session-id"];
    const session = typeof id === "string" ? sessions.get(id) : undefined;
    if (!session || session.expires <= Date.now() || session.keyId !== request.apiKey!.id ||
        session.organizationId !== request.apiKey!.organizationId) {
      return reply.code(404).send({ error: "MCP session not found" });
    }
    sessions.delete(id as string);
    return reply.code(204).send();
  });
  // Server-initiated notifications are not supported; POST SSE is supported.
  app.get("/mcp", { preHandler: [validateOrigin, requireApiKey] }, async (_request, reply) =>
    reply.header("allow", "POST, DELETE").code(405).send());

  app.post(
    "/mcp",
    { preHandler: [validateOrigin, requireApiKey, mcpLimit] },
    async (request, reply) => {
      const apiKey = request.apiKey!;
      const body = request.body;
      const sessionId = request.headers["mcp-session-id"];
      if (sessionId !== undefined) {
        const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
        if (!session || session.expires <= Date.now() || session.keyId !== apiKey.id ||
            session.organizationId !== apiKey.organizationId) {
          return reply.code(404).send({ error: "MCP session not found" });
        }
        session.expires = Date.now() + 3_600_000;
      }

      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJsonRpc(reply, rpcError(null, -32600, "Invalid Request"));
      }

      const rpc = body as JsonRpcRequest;
      if (rpc.jsonrpc !== "2.0" || (rpc.id !== undefined && rpc.id !== null &&
          typeof rpc.id !== "string" && typeof rpc.id !== "number")) {
        return sendJsonRpc(reply, rpcError(null, -32600, "Invalid Request"));
      }
      const id: JsonRpcId =
        typeof rpc.id === "string" ||
        typeof rpc.id === "number" ||
        rpc.id === null
          ? rpc.id
          : null;
      const method = typeof rpc.method === "string" ? rpc.method : null;
      const params =
        rpc.params && typeof rpc.params === "object"
          ? (rpc.params as Record<string, unknown>)
          : {};

      // Notifications never receive a JSON-RPC response.
      if (method && rpc.id === undefined) {
        return reply.code(202).send();
      }

      if (!method) {
        return sendJsonRpc(reply, rpcError(id, -32600, "Invalid Request"));
      }

      if (method === "initialize") {
        const requested = params.protocolVersion;
        const supported = ["2025-06-18", "2025-03-26", "2024-11-05"];
        sweep();
        if (sessions.size >= 10_000) return reply.code(503).send({ error: "MCP session capacity reached" });
        const newSessionId = randomUUID();
        sessions.set(newSessionId, { keyId: apiKey.id, organizationId: apiKey.organizationId, expires: Date.now() + 3_600_000 });
        reply.header("Mcp-Session-Id", newSessionId);
        return sendJsonRpc(
          reply,
          rpcResult(id, {
            protocolVersion:
              typeof requested === "string" && supported.includes(requested) ? requested : "2025-06-18",
            capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false }, prompts: { listChanged: false } },
            serverInfo: { name: "nexus-ai", version: "1.1.0" },
          }),
        );
      }

      if (method === "ping") {
        return sendJsonRpc(reply, rpcResult(id, {}));
      }

      if (method === "tools/list") {
        return sendJsonRpc(
          reply,
          rpcResult(id, {
            tools: TOOLS.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
            })),
          }),
        );
      }

      if (method === "resources/list") {
        const visible = RESOURCES.filter((resource) => apiKeyHasScope(apiKey.scopes, resource.scope));
        return sendJsonRpc(reply, rpcResult(id, {
          resources: visible.map((resource) => ({ uri: resource.uri, name: resource.name, description: resource.description, mimeType: resource.mimeType })),
        }));
      }

      if (method === "resources/read") {
        const uri = typeof params.uri === "string" ? params.uri : null;
        const resource = uri ? RESOURCES.find((candidate) => candidate.uri === uri) : undefined;
        if (!resource) return sendJsonRpc(reply, rpcError(id, -32602, "Unknown resource URI"));
        if (!apiKeyHasScope(apiKey.scopes, resource.scope)) {
          return sendJsonRpc(reply, rpcError(id, -32602, `This API key is missing the "${resource.scope}" scope required for ${uri}`));
        }
        try {
          const data = await resource.read(apiKey.organizationId);
          await auditMcp(apiKey.organizationId, "mcp.resource_read", { uri, apiKeyId: apiKey.id, requestId: request.id, ok: true });
          return sendJsonRpc(reply, rpcResult(id, {
            contents: [{ uri, mimeType: resource.mimeType, text: JSON.stringify(data, null, 2) }],
          }));
        } catch (error) {
          await auditMcp(apiKey.organizationId, "mcp.resource_read", { uri, apiKeyId: apiKey.id, requestId: request.id, ok: false });
          const safeMessage = error instanceof AppError ? error.message : "Resource could not be read. Retry or contact support.";
          return sendJsonRpc(reply, rpcError(id, -32603, safeMessage));
        }
      }

      if (method === "prompts/list") {
        return sendJsonRpc(reply, rpcResult(id, {
          prompts: [{
            name: "business_review",
            description: "Structured prompt to review this workspace's health, marketing and website state before advising.",
            arguments: [{ name: "focus", description: "Optional area: marketing, website, operations or crm", required: false }],
          }],
        }));
      }

      if (method === "prompts/get") {
        const name = typeof params.name === "string" ? params.name : null;
        if (name !== "business_review") return sendJsonRpc(reply, rpcError(id, -32602, "Unknown prompt"));
        const args = params.arguments && typeof params.arguments === "object" ? params.arguments as Record<string, unknown> : {};
        const focus = typeof args.focus === "string" ? args.focus.slice(0, 50) : "everything";
        return sendJsonRpc(reply, rpcResult(id, {
          description: "Business review prompt grounded in Nexus AI data",
          messages: [{
            type: "user",
            content: { type: "text", text: `Review this organization's ${focus}. Read nexus://organization/overview, nexus://marketing/overview, nexus://website/overview, nexus://operations/alerts and nexus://crm/overview first. Then: (1) state verified facts with their source resource, (2) separate hypotheses from facts, (3) list the top 3 actions needing a human, (4) never invent metrics when a resource reports data unavailable.` },
          }],
        }));
      }

      if (method === "tools/call") {
        const name = typeof params.name === "string" ? params.name : null;
        if (!name) {
          return sendJsonRpc(
            reply,
            rpcResult(id, toolText("Missing tool name", true)),
          );
        }

        const tool = TOOLS.find((candidate) => candidate.name === name);
        if (!tool) {
          return sendJsonRpc(
            reply,
            rpcResult(id, toolText(`Unknown tool: ${name}`, true)),
          );
        }

        if (!apiKeyHasScope(apiKey.scopes, tool.scope)) {
          return sendJsonRpc(
            reply,
            rpcResult(
              id,
              toolText(
                `This API key is missing the "${tool.scope}" scope required for ${name}`,
                true,
              ),
            ),
          );
        }

        try {
          const data = await tool.handler(
            {
              organizationId: apiKey.organizationId,
              apiKeyId: apiKey.id,
              scopes: apiKey.scopes,
            },
            params.arguments,
          );
          await auditMcp(apiKey.organizationId, "mcp.tool_called", { tool: name, apiKeyId: apiKey.id, requestId: request.id, ok: true });
          return sendJsonRpc(reply, rpcResult(id, toolText(data)));
        } catch (error) {
          await auditMcp(apiKey.organizationId, "mcp.tool_called", { tool: name, apiKeyId: apiKey.id, requestId: request.id, ok: false });
          const err = error as Error & { code?: string; statusCode?: number };
          request.log.warn(
            { tool: name, err: err.message, code: err.code, statusCode: err.statusCode },
            "MCP tool call failed",
          );
          // Never leak internal error details to tool callers. AppErrors carry
          // intentional, client-safe messages; everything else is sanitized.
          const safeMessage =
            error instanceof AppError
              ? `${error.message}${error.code ? ` [${error.code}]` : ""}`
              : "Tool execution failed. Please retry or contact support if the problem persists.";
          return sendJsonRpc(reply, rpcResult(id, toolText(safeMessage, true)));
        }
      }

      return sendJsonRpc(reply, rpcError(id, -32601, "Method not found"));
    },
  );
}
