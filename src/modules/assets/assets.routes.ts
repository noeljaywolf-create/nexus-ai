import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { createAssetSchema, listAssetsQuerySchema } from "./assets.schemas.js";
import { createAsset, deleteAsset, listAssets } from "./assets.service.js";

export async function assetRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/assets", { preHandler: [requirePermission("campaign:read")] }, async (request) => {
    const q = listAssetsQuerySchema.parse(request.query ?? {});
    return listAssets(request.orgId!, request.authUser!.id, { kind: q.kind, limit: q.limit });
  });

  // Register/upload an asset (https URL or data URL). Enables "bring your own content".
  app.post("/assets", { preHandler: [requirePermission("campaign:create")] }, async (request, reply) => {
    const input = createAssetSchema.parse(request.body);
    return reply.code(201).send({ item: await createAsset(request.orgId!, request.authUser!.id, input) });
  });

  app.delete("/assets/:id", { preHandler: [requirePermission("campaign:delete")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return deleteAsset(request.orgId!, request.authUser!.id, id);
  });
}
