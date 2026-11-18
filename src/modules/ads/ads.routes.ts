import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { adActionSchema, createAdAccountSchema, createAdPlanSchema } from "./ads.schemas.js";
import { createAdAccount, createAdPlan, getAdInsights, getAdsIntegrationStatus, listAdAccounts, listAdPlans, performAdAction, syncAdsData } from "./ads.service.js";

export async function adsRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/ads/accounts", { preHandler: [requirePermission("campaign:read")] }, async (request) => listAdAccounts(request.orgId!, request.authUser!.id));
  app.post("/ads/accounts", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => reply.code(201).send({ account: await createAdAccount(request.orgId!, request.authUser!.id, createAdAccountSchema.parse(request.body)) }));
  app.get("/ads/plans", { preHandler: [requirePermission("campaign:read")] }, async (request) => listAdPlans(request.orgId!, request.authUser!.id));
  app.post("/ads/plans", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => reply.code(201).send({ plan: await createAdPlan(request.orgId!, request.authUser!.id, createAdPlanSchema.parse(request.body)) }));
  app.post("/ads/plans/:id/actions", { preHandler: [requirePermission("campaign:update")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return performAdAction(request.orgId!, request.authUser!.id, id, adActionSchema.parse(request.body));
  });
  app.get("/ads/plans/:id/insights", { preHandler: [requirePermission("tracking:read")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return getAdInsights(request.orgId!, request.authUser!.id, id);
  });

  app.get("/ads/integrations", { preHandler: [requirePermission("campaign:read")] }, async (request) => {
    return getAdsIntegrationStatus(request.orgId!, request.authUser!.id);
  });

  app.post("/ads/sync", { preHandler: [requirePermission("campaign:create")] }, async (request) => {
    const body = z.object({ provider: z.string().max(50).optional() }).parse(request.body ?? {});
    return syncAdsData(request.orgId!, request.authUser!.id, body.provider);
  });
}