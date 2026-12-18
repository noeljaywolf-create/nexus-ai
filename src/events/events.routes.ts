import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../middleware/auth.js";
import { requirePermission } from "../middleware/rbac.js";
import { listDomainEvents, replayDomainEvent } from "./domain-events.js";

export async function eventRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/events", { preHandler: [requirePermission("audit:read")] }, async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const q = z.object({ eventType: z.string().max(100).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(request.query ?? {});
    return listDomainEvents(request.orgId!, request.authUser!.id, q);
  });

  // Replay is a governed operation: owner-only ("event:replay" is granted to no
  // role explicitly; the owner "*" wildcard is the only holder).
  app.post("/events/:id/replay", { preHandler: [requirePermission("event:replay")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return { event: await replayDomainEvent(request.orgId!, request.authUser!.id, id) };
  });
}
