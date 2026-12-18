import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { consentSchema, getConsent, updateConsent } from "./consent.service.js";
import { createContact, createContactSchema, searchContacts, searchContactsQuerySchema } from "./contacts.service.js";

import { listOrders } from "../orders/orders.service.js";
import { listOrdersQuerySchema } from "../orders/orders.schemas.js";
import { getContactJourney } from "./contacts.service.js";

export async function contactRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);
  app.get("/contacts", { preHandler: [requirePermission("contact:read")] }, async (request) =>
    searchContacts(request.orgId!, request.authUser!.id, searchContactsQuerySchema.parse(request.query)));
  app.post("/contacts", { preHandler: [requirePermission("customer:create")] }, async (request, reply) =>
    reply.code(201).send({ contact: await createContact(request.orgId!, request.authUser!.id, createContactSchema.parse(request.body)) }));
  app.get("/contacts/:id/orders", { preHandler: [requirePermission("contact:read")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return listOrders(request.orgId!, request.authUser!.id, listOrdersQuerySchema.parse({ contactId: id, limit: 50, offset: 0 }));
  });
  app.get("/contacts/:id/journey", { preHandler: [requirePermission("contact:read")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return { journey: await getContactJourney(request.orgId!, request.authUser!.id, id) };
  });
  app.get("/contacts/:id/consent", { preHandler: [requirePermission("contact:consent")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return { consent: await getConsent(request.orgId!, request.authUser!.id, id) };
  });
  app.patch("/contacts/:id/consent", { preHandler: [requirePermission("contact:consent")] }, async (request) => {
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    return { consent: await updateConsent(request.orgId!, request.authUser!.id, id, consentSchema.parse(request.body)) };
  });
}
