import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { env } from "../../config/env.js";
import { AppError, forbidden } from "../../errors.js";
import { z } from "zod";
import { requireApiKey } from "../../middleware/api-key.js";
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
];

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
    { preHandler: [validateOrigin, requireApiKey] },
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
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "nexus-ai", version: "1.0.0" },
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
          return sendJsonRpc(reply, rpcResult(id, toolText(data)));
        } catch (error) {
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
