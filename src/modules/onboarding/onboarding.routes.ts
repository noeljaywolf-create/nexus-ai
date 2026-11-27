import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { profiles, simulateProfile } from "./onboarding.model.js";
import { getOnboardingReadiness } from "./onboarding.service.js";

const selection = z.object({ profile: z.enum(["retail", "service", "general"]) }).strict();

export async function onboardingRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);
  // Setup details are administrative; samples are harmless but use the same clear RBAC boundary.
  app.addHook("preHandler", requirePermission("ai:manage"));
  app.addHook("onSend", async (_request, reply) => { reply.header("Cache-Control", "no-store"); });
  app.get("/onboarding/profiles", async () => ({ profiles }));
  app.get("/onboarding/readiness", async request => {
    const { profile } = selection.parse(request.query);
    return { readiness: await getOnboardingReadiness(request.orgId!, request.authUser!.id, profile) };
  });
  app.post("/onboarding/simulate", async request => {
    const { profile } = selection.parse(request.body);
    return { simulation: simulateProfile(profile) };
  });
}
