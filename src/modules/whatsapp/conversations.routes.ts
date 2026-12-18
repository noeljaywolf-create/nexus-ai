import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { notFound } from "../../errors.js";
import { resolveStoredMediaPath } from "./whatsapp.media.js";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { dbRateLimit } from "../../middleware/db-rate-limit.js";
import * as conversationsService from "./conversations.service.js";
import {
  assistReplySchema,
  conversationMessagesQuerySchema,
  handoffSchema,
  listConversationsQuerySchema,
  mediaSchema,
  replySchema,
  resumeSchema,
  templateSchema,
  updateConversationSchema,
} from "./whatsapp.schemas.js";

const conversationIdParamsSchema = z.object({ id: z.uuid() });
const conversationMediaParamsSchema = z.object({ id: z.uuid(), mediaId: z.uuid() });

export async function conversationRoutes(app: FastifyInstance): Promise<void> {
  const assistLimit = dbRateLimit({ max: 30, windowMs: 60_000, key: (request: any) => (typeof request?.orgId === "string" && request.orgId ? `org:${request.orgId}` : undefined) });
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.post("/conversations/:id/read", { preHandler: [requirePermission("conversation:read")] }, async request => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const { through } = z.object({ through: z.iso.datetime() }).parse(request.body);
    return conversationsService.markConversationRead(request.orgId!, request.authUser!.id, id, through);
  });

  app.get(
    "/conversations",
    { preHandler: [requirePermission("conversation:read")] },
    async (request, reply) => {
      const query = listConversationsQuerySchema.parse(request.query);
      const result = await conversationsService.listConversations(
        request.orgId as string,
        request.authUser!.id,
        query,
      );
      return reply.send(result);
    },
  );

  app.get(
    "/conversations/:id",
    { preHandler: [requirePermission("conversation:read")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const query = conversationMessagesQuerySchema.parse(request.query ?? {});
      const conversation = await conversationsService.getConversation(
        request.orgId as string,
        request.authUser!.id,
        id,
        query,
      );
      return reply.send({ conversation });
    },
  );

  app.get(
    "/conversations/:id/assist",
    { preHandler: [requirePermission("conversation:read"), requirePermission("ai:use"), assistLimit] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const result = await conversationsService.getConversationAssist(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.send(result);
    },
  );

  app.get(
    "/conversations/:id/orders",
    { preHandler: [requirePermission("conversation:read"), requirePermission("order:read")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const result = await conversationsService.listConversationOrders(request.orgId as string, request.authUser!.id, id);
      return reply.send(result);
    },
  );

  app.patch(
    "/conversations/:id",
    { preHandler: [requirePermission("conversation:write")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const input = updateConversationSchema.parse(request.body);
      const conversation = await conversationsService.updateConversation(request.orgId as string, request.authUser!.id, id, input);
      return reply.send({ conversation });
    },
  );

  app.get(
    "/conversations/:id/assist/history",
    { preHandler: [requirePermission("conversation:read")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const limit = typeof (request.query as any)?.limit === "string" ? Number((request.query as any).limit) : 20;
      return conversationsService.listConversationAssistHistory(request.orgId as string, request.authUser!.id, id, Number.isFinite(limit) ? limit : 20);
    },
  );

  app.post(
    "/conversations/:id/assist/reply",
    { preHandler: [requirePermission("conversation:write")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const input = assistReplySchema.parse(request.body);
      const idempotencyKey = request.headers["idempotency-key"];
      const result = await conversationsService.sendAssistReply(
        request.orgId as string, request.authUser!.id, id, input.text, input.suggestionIndex,
        typeof idempotencyKey === "string" ? idempotencyKey : undefined,
        input.snapshotId,
      );
      return reply.code(result.replayed ? 200 : 201).send({ message: result.message });
    },
  );

  app.post(
    "/conversations/:id/reply",
    { preHandler: [requirePermission("conversation:write")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const input = replySchema.parse(request.body);
      const idempotencyKey = request.headers["idempotency-key"];
      const result = await conversationsService.replyToConversation(
        request.orgId as string,
        request.authUser!.id,
        id,
        input.text,
        undefined,
        typeof idempotencyKey === "string" ? idempotencyKey : undefined,
      );
      return reply.code(result.replayed ? 200 : 201).send({ message: result.message });
    },
  );

  app.post(
    "/conversations/:id/handoff",
    { preHandler: [requirePermission("conversation:write")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const input = handoffSchema.parse(request.body ?? {});
      const conversation = await conversationsService.handoffConversation(
        request.orgId as string,
        request.authUser!.id,
        id,
        input.reason ?? null,
      );
      return reply.send({ conversation });
    },
  );

  app.post(
    "/conversations/:id/resume",
    { preHandler: [requirePermission("conversation:write")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const input = resumeSchema.parse(request.body ?? {});
      const conversation = await conversationsService.resumeConversation(
        request.orgId as string,
        request.authUser!.id,
        id,
        input.reason ?? null,
      );
      return reply.send({ conversation });
    },
  );

  app.post("/conversations/:id/template", {
    preHandler: [requirePermission("conversation:write")],
  }, async (request, reply) => {
    const { id } = conversationIdParamsSchema.parse(request.params);
    const input = templateSchema.parse(request.body);
    const idempotencyKey = request.headers["idempotency-key"];
    const result = await conversationsService.replyToConversation(
      request.orgId as string, request.authUser!.id, id, `[template:${input.name}]`,
      { kind: "template", input },
      typeof idempotencyKey === "string" ? idempotencyKey : undefined,
    );
    return reply.code(result.replayed ? 200 : 201).send({ message: result.message });
  });

  app.post("/conversations/:id/media", {
    preHandler: [requirePermission("conversation:write")],
  }, async (request, reply) => {
    const { id } = conversationIdParamsSchema.parse(request.params);
    const input = mediaSchema.parse(request.body);
    const idempotencyKey = request.headers["idempotency-key"];
    const result = await conversationsService.replyToConversation(
      request.orgId as string, request.authUser!.id, id, input.caption ?? `[${input.type}]`,
      { kind: "media", input },
      typeof idempotencyKey === "string" ? idempotencyKey : undefined,
    );
    return reply.code(result.replayed ? 200 : 201).send({ message: result.message });
  });

  app.get("/conversations/:id/media/:mediaId", {
    preHandler: [requirePermission("conversation:read")],
  }, async (request, reply) => {
    const { id, mediaId } = conversationMediaParamsSchema.parse(request.params);
    const media = await conversationsService.getConversationMedia(
      request.orgId as string, request.authUser!.id, id, mediaId,
    );
    let bytes: Buffer;
    try {
      bytes = await readFile(resolveStoredMediaPath(media.storagePath));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw notFound("Media file is not available");
      throw error;
    }
    return reply.header("content-disposition", "attachment")
      .header("x-content-type-options", "nosniff")
      .header("cache-control", "private, no-store")
      .type(media.mimeType ?? "application/octet-stream").send(bytes);
  });

  app.post(
    "/conversations/:id/close",
    { preHandler: [requirePermission("conversation:write")] },
    async (request, reply) => {
      const { id } = conversationIdParamsSchema.parse(request.params);
      const conversation = await conversationsService.closeConversation(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.send({ conversation });
    },
  );
}
