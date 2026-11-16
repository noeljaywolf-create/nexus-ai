import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { testAiSchema, updateAiConfigSchema } from "./ai.schemas.js";
import * as aiService from "./ai.service.js";

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/ai/config", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const config = await aiService.getAiConfig(request.orgId as string, request.authUser!.id);
    return reply.send({ config });
  });

  app.get("/ai/capabilities", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const config = await aiService.getAiConfig(request.orgId as string, request.authUser!.id);
    return reply.send({ capabilities: config.capabilities });
  });

  app.put("/ai/config", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const input = updateAiConfigSchema.parse(request.body);
    const config = await aiService.updateAiConfig(request.orgId as string, request.authUser!.id, input);
    return reply.send({ config });
  });

  app.post("/ai/test", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const input = testAiSchema.parse(request.body);
    const decision = await aiService.testAi(request.orgId as string, request.authUser!.id, input.message, input.capability);
    return reply.send({ decision });
  });
}
