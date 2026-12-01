import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createOpportunitySchema, createQuoteSchema, listOpportunitiesQuerySchema, listQuotesQuerySchema, updateOpportunitySchema, updateQuoteSchema } from "./sales.schemas.js";
import * as opportunities from "./opportunities.service.js";
import * as quotes from "./quotes.service.js";

export async function salesRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/sales/opportunities", { preHandler: [requirePermission("sales:read")] }, async (request) => {
    const q = listOpportunitiesQuerySchema.parse(request.query);
    return opportunities.listOpportunities(request.orgId!, request.authUser!.id, q);
  });
  app.post("/sales/opportunities", { preHandler: [requirePermission("sales:manage")] }, async (request, reply) => {
    const input = createOpportunitySchema.parse(request.body);
    const opportunity = await opportunities.createOpportunity(request.orgId!, request.authUser!.id, input);
    return reply.code(201).send({ opportunity });
  });
  app.get("/sales/opportunities/:id", { preHandler: [requirePermission("sales:read")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return { opportunity: await opportunities.getOpportunity(request.orgId!, request.authUser!.id, id) };
  });
  app.patch("/sales/opportunities/:id", { preHandler: [requirePermission("sales:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = updateOpportunitySchema.parse(request.body ?? {});
    return { opportunity: await opportunities.updateOpportunity(request.orgId!, request.authUser!.id, id, input) };
  });

  app.get("/sales/quotes", { preHandler: [requirePermission("sales:read")] }, async (request) => {
    const q = listQuotesQuerySchema.parse(request.query);
    return quotes.listQuotes(request.orgId!, request.authUser!.id, q);
  });
  app.post("/sales/quotes", { preHandler: [requirePermission("sales:manage")] }, async (request, reply) => {
    const input = createQuoteSchema.parse(request.body);
    const quote = await quotes.createQuote(request.orgId!, request.authUser!.id, input);
    return reply.code(201).send({ quote });
  });
  app.get("/sales/quotes/:id", { preHandler: [requirePermission("sales:read")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return { quote: await quotes.getQuote(request.orgId!, request.authUser!.id, id) };
  });
  app.patch("/sales/quotes/:id", { preHandler: [requirePermission("sales:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = updateQuoteSchema.parse(request.body ?? {});
    return { quote: await quotes.updateQuote(request.orgId!, request.authUser!.id, id, input) };
  });
  app.post("/sales/quotes/:id/request-send", { preHandler: [requirePermission("sales:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const body = z.object({ reason: z.string().max(1000).optional() }).parse(request.body ?? {});
    return quotes.requestQuoteSend(request.orgId!, request.authUser!.id, id, body.reason);
  });
}
