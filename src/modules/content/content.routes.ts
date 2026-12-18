import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { dbRateLimit } from "../../middleware/db-rate-limit.js";
import { createContentSchema, generateContentSchema, generateImageSchema, generateVideoSchema, publishContentSchema } from "./content.schemas.js";
import { createContent, generateContent, generateImageContent, generateVideoContent, listContent, requestPublishContent } from "./content.service.js";

export async function contentRoutes(app: FastifyInstance): Promise<void> {
  const generateLimit = dbRateLimit({ max: 20, windowMs: 60_000, key: (request: any) => (typeof request?.orgId === "string" && request.orgId ? `org:${request.orgId}` : undefined) });
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/content", { preHandler: [requirePermission("campaign:read")] }, async (request) => listContent(request.orgId!, request.authUser!.id));
  app.post("/content", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => reply.code(201).send({ item: await createContent(request.orgId!, request.authUser!.id, createContentSchema.parse(request.body)) }));
  app.post("/content/generate", { preHandler: [requirePermission("campaign:create"), generateLimit] }, async (request, reply) => reply.code(201).send(await generateContent(request.orgId!, request.authUser!.id, generateContentSchema.parse(request.body))));
  app.post("/content/generate-image", { preHandler: [requirePermission("campaign:create"), generateLimit] }, async (request, reply) => reply.code(201).send(await generateImageContent(request.orgId!, request.authUser!.id, generateImageSchema.parse(request.body))));
  app.post("/content/generate-video", { preHandler: [requirePermission("campaign:create"), generateLimit] }, async (request, reply) => reply.code(201).send(await generateVideoContent(request.orgId!, request.authUser!.id, generateVideoSchema.parse(request.body))));
  app.post("/content/:id/publish", { preHandler: [requirePermission("campaign:update")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const opts = publishContentSchema.parse(request.body ?? {});
    return requestPublishContent(request.orgId!, request.authUser!.id, id, opts);
  });
}
