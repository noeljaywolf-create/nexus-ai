import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../../middleware/auth.js";
import { requirePermission } from "../../../middleware/rbac.js";
import { createWhatsappTemplateSchema, listWhatsappTemplatesQuerySchema, updateWhatsappTemplateSchema } from "./whatsapp-templates.schemas.js";
import { createWhatsappTemplate, deleteWhatsappTemplate, listWhatsappTemplates, updateWhatsappTemplate } from "./whatsapp-templates.service.js";

export async function whatsappTemplateRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/whatsapp/templates", { preHandler: [requirePermission("whatsapp:manage")] }, async (request) => {
    const q = listWhatsappTemplatesQuerySchema.parse(request.query ?? {});
    return listWhatsappTemplates(request.orgId!, request.authUser!.id, {
      ...(q.status !== undefined ? { status: q.status } : {}),
      ...(q.search !== undefined ? { search: q.search } : {}),
      ...(q.limit !== undefined ? { limit: q.limit } : {}),
    });
  });

  app.post("/whatsapp/templates", { preHandler: [requirePermission("whatsapp:manage")] }, async (request, reply) => {
    const input = createWhatsappTemplateSchema.parse(request.body);
    return reply.code(201).send({ item: await createWhatsappTemplate(request.orgId!, request.authUser!.id, input) });
  });

  app.patch("/whatsapp/templates/:id", { preHandler: [requirePermission("whatsapp:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    const input = updateWhatsappTemplateSchema.parse(request.body);
    return { item: await updateWhatsappTemplate(request.orgId!, request.authUser!.id, id, input) };
  });

  app.delete("/whatsapp/templates/:id", { preHandler: [requirePermission("whatsapp:manage")] }, async (request) => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return deleteWhatsappTemplate(request.orgId!, request.authUser!.id, id);
  });
}
