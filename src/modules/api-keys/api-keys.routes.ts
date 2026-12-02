import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createApiKeySchema, rotateApiKeySchema } from "./api-keys.schemas.js";
import * as apiKeysService from "./api-keys.service.js";
import { API_KEY_SCOPES } from "./scopes.js";

const apiKeyIdParamsSchema = z.object({ id: z.uuid() });

/**
 * Managing keys is a human, org-owner/admin action, so these routes use a
 * normal JWT session. The keys themselves are then used by machines.
 */
export async function apiKeyRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get(
    "/api-keys/scopes",
    { preHandler: [requirePermission("api_key:manage")] },
    async (_request, reply) => reply.send({ scopes: API_KEY_SCOPES }),
  );

  app.get(
    "/api-keys",
    { preHandler: [requirePermission("api_key:manage")] },
    async (request, reply) => {
      const apiKeys = await apiKeysService.listApiKeys(
        request.orgId as string,
        request.authUser!.id,
      );
      return reply.send({ apiKeys });
    },
  );

  app.post(
    "/api-keys",
    { preHandler: [requirePermission("api_key:manage")] },
    async (request, reply) => {
      const input = createApiKeySchema.parse(request.body);
      const result = await apiKeysService.createApiKey(
        request.orgId as string,
        request.authUser!.id,
        input,
      );
      return reply.code(201).send(result);
    },
  );

  app.delete(
    "/api-keys/:id",
    { preHandler: [requirePermission("api_key:manage")] },
    async (request, reply) => {
      const { id } = apiKeyIdParamsSchema.parse(request.params);
      await apiKeysService.revokeApiKey(
        request.orgId as string,
        request.authUser!.id,
        id,
      );
      return reply.code(204).send();
    },
  );

  app.post("/api-keys/:id/rotate", {
    preHandler: [requirePermission("api_key:manage")],
  }, async (request, reply) => {
    const { id } = apiKeyIdParamsSchema.parse(request.params);
    const input = rotateApiKeySchema.parse(request.body ?? {});
    const result = await apiKeysService.rotateApiKey(
      request.orgId as string, request.authUser!.id, id, input.expiresAt,
    );
    return reply.code(201).send(result);
  });
}
