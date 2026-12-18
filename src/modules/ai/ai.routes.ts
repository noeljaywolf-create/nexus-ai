import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { testAiSchema, updateAiConfigSchema } from "./ai.schemas.js";
import * as aiService from "./ai.service.js";
import { PROVIDER_CATALOGUE } from "../../config/provider-catalogue.js";
import { dbRateLimit } from "../../middleware/db-rate-limit.js";
import { auditContext } from "../audit/audit.service.js";
import { askAssistant } from "./assistant.service.js";
import { z } from 'zod';

const orgKey = (request: any) => (typeof request?.orgId === "string" && request.orgId ? `org:${request.orgId}` : undefined);

export async function aiRoutes(app: FastifyInstance): Promise<void> {
  // Per-workspace ceilings on paid/provider-spending operations (in-process fixed window).
  const aiTestLimit = dbRateLimit({ max: 10, windowMs: 60_000, key: orgKey });
  const aiActivateLimit = dbRateLimit({ max: 10, windowMs: 60_000, key: orgKey });
  app.addHook("preHandler", requireAuth);
  app.addHook("preHandler", requireOrgMembership);

  app.get("/ai/config", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const config = await aiService.getAiConfig(request.orgId as string, request.authUser!.id);
    return reply.send({ config });
  });

  // Developer-configured provider routes. Tenants pick from this catalogue;
  // base URLs/models come from here, never from tenant-typed text.
  app.get("/ai/provider-catalogue", { preHandler: [requirePermission("ai:manage")] }, async (_request, reply) => {
    return reply.send({
      providers: PROVIDER_CATALOGUE,
      defaultProviderId: aiService.deploymentDefaultProviderId(),
    });
  });

  app.get("/ai/usage", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const usage = await aiService.getAiUsageSummary(request.orgId as string, request.authUser!.id);
    return reply.send({ usage });
  });

  app.get("/ai/capabilities", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const config = await aiService.getAiConfig(request.orgId as string, request.authUser!.id);
    return reply.send({ capabilities: config.capabilities });
  });

  app.put("/ai/config", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const input = updateAiConfigSchema.parse(request.body);
    const config = await aiService.updateAiConfig(request.orgId as string, request.authUser!.id, input, auditContext(request));
    return reply.send({ config });
  });
  app.post('/ai/auto-reply', {preHandler:[requirePermission('ai:manage'), aiActivateLimit]}, async(request,reply)=>{
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(request.body);
    reply.header('Cache-Control','no-store');
    return aiService.setAiAutoReply(request.orgId!,request.authUser!.id,enabled,auditContext(request));
  });

  // Internal platform assistant: retrieves via the tool registry (tenant-scoped
  // reads only) and explains with a numeric grounding guard. Never takes
  // consequential actions; those stay in the approvals flow.
  app.post("/ai/assistant", { preHandler: [requirePermission("ai:use"), aiTestLimit] }, async (request, reply) => {
    const { question } = z.object({ question: z.string().trim().min(3).max(1000) }).strict().parse(request.body);
    reply.header("Cache-Control", "no-store");
    const answer = await askAssistant(request.orgId!, request.authUser!.id, question, auditContext(request));
    return reply.send(answer);
  });

  app.post("/ai/test", { preHandler: [requirePermission("ai:manage"), aiTestLimit] }, async (request, reply) => {
    const input = testAiSchema.parse(request.body);
    const decision = await aiService.testAi(request.orgId as string, request.authUser!.id, input.message, input.capability, auditContext(request));
    return reply.send({ decision });
  });

  // Detect locally-available AI runtimes (e.g. Ollama) so the UI can offer one-click setup.
  // No external AI/provider keys required.
  app.get("/ai/local-availability", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    // Prefer the exact loopback URL that operators allowlist for AI outbound calls.
    const candidates = ["http://127.0.0.1:11434", "http://localhost:11434"];
    const result: { ollama: { available: boolean; baseUrl: string | null; models: string[] } } = {
      ollama: { available: false, baseUrl: null, models: [] },
    };
    for (const baseUrl of candidates) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 1200);
        const res = await fetch(`${baseUrl}/api/tags`, { signal: controller.signal });
        clearTimeout(timeout);
        if (!res.ok) continue;
        const data: any = await res.json().catch(() => null);
        const models = Array.isArray(data?.models)
          ? data.models.map((m: any) => m?.name || m?.model).filter((x: any) => typeof x === "string")
          : [];
        result.ollama = { available: true, baseUrl, models };
        break;
      } catch {
        // not available, try next
      }
    }
    await aiService.recordLocalAvailabilityCheck(request.orgId as string, request.authUser!.id, result.ollama.available, auditContext(request));
    return reply.send(result);
  });
}
