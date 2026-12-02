import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { campaignBroadcastSchema } from "./broadcast.schemas.js";
import { requestCampaignBroadcast } from "./broadcast.service.js";
import {
  createCampaignSchema,
  insightsQuerySchema,
  listCampaignsQuerySchema,
  listLeadsQuerySchema,
  updateCampaignSchema,
} from "./campaign.schemas.js";
import * as campaignService from "./campaign.service.js";

const campaignIdParamsSchema = z.object({ id: z.uuid() });

export async function campaignRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get(
    "/campaigns",
    { preHandler: [requirePermission("campaign:read")] },
    async (request, reply) => {
      const query = listCampaignsQuerySchema.parse(request.query);
      const result = await campaignService.listCampaigns(
        request.orgId as string,
        request.authUser!.id,
        query,
      );
      return reply.send(result);
    },
  );

  app.post(
    "/campaigns",
    { preHandler: [requirePermission("campaign:create")] },
    async (request, reply) => {
      const input = createCampaignSchema.parse(request.body);
      const campaign = await campaignService.createCampaign(
        request.orgId as string,
        request.authUser!.id,
        input,
      );
      return reply.code(201).send({ campaign });
    },
  );

  app.get(
    "/campaigns/overview",
    { preHandler: [requirePermission("tracking:read")] },
    async (request, reply) => {
      const query = insightsQuerySchema.parse(request.query);
      const overview = await campaignService.getCampaignsOverview(
        request.orgId as string,
        request.authUser!.id,
        query,
      );
      return reply.send({ overview });
    },
  );

  app.get(
    "/campaigns/:id",
    { preHandler: [requirePermission("campaign:read")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      const campaign = await campaignService.getCampaign(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.send({ campaign });
    },
  );

  app.patch(
    "/campaigns/:id",
    { preHandler: [requirePermission("campaign:update")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      const input = updateCampaignSchema.parse(request.body);
      const campaign = await campaignService.updateCampaign(
        request.orgId as string,
        request.authUser!.id,
        id,
        input,
      );
      return reply.send({ campaign });
    },
  );

  app.delete(
    "/campaigns/:id",
    { preHandler: [requirePermission("campaign:delete")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      await campaignService.deleteCampaign(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.code(204).send();
    },
  );

  app.get(
    "/campaigns/:id/stats",
    { preHandler: [requirePermission("tracking:read")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      const stats = await campaignService.getCampaignStats(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.send({ stats });
    },
  );

  app.get(
    "/campaigns/:id/leads",
    { preHandler: [requirePermission("campaign:read")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      const query = listLeadsQuerySchema.parse(request.query);
      const result = await campaignService.listLeads(
        request.orgId as string,
        request.authUser!.id,
        id,
        query,
      );
      return reply.send(result);
    },
  );

  app.get(
    "/campaigns/:id/insights",
    { preHandler: [requirePermission("tracking:read")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      const query = insightsQuerySchema.parse(request.query);
      const insights = await campaignService.getCampaignInsights(
        request.orgId as string,
        request.authUser!.id,
        id,
        query,
      );
      return reply.send({ insights });
    },
  );

  app.post(
    "/campaigns/:id/broadcast",
    { preHandler: [requirePermission("campaign:update")] },
    async (request, reply) => {
      const { id } = campaignIdParamsSchema.parse(request.params);
      const input = campaignBroadcastSchema.parse(request.body);
      if (input.dryRun) {
        const { buildBroadcastPlan } = await import("./broadcast.service.js");
        const plan = await buildBroadcastPlan(request.orgId as string, request.authUser!.id, id, input);
        return reply.send({ preview: plan.preview, dryRun: true });
      }
      const result = await requestCampaignBroadcast(request.orgId as string, request.authUser!.id, id, input);
      return reply.code(result.executed ? 201 : 200).send(result);
    },
  );
}
