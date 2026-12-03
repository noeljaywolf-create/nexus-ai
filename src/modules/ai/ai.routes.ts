import type { FastifyInstance } from "fastify";
import { requireAuth, requireOrgMembership } from "../../middleware/auth.js";
import { requirePermission } from "../../middleware/rbac.js";
import { testAiSchema, updateAiConfigSchema } from "./ai.schemas.js";
import * as aiService from "./ai.service.js";
import { z } from 'zod';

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
  app.post('/ai/auto-reply', {preHandler:[requirePermission('ai:manage')]}, async(request,reply)=>{
    const {enabled}=z.object({enabled:z.boolean()}).strict().parse(request.body);
    reply.header('Cache-Control','no-store');
    return aiService.setAiAutoReply(request.orgId!,request.authUser!.id,enabled);
  });

  app.post("/ai/test", { preHandler: [requirePermission("ai:manage")] }, async (request, reply) => {
    const input = testAiSchema.parse(request.body);
    const decision = await aiService.testAi(request.orgId as string, request.authUser!.id, input.message, input.capability);
    return reply.send({ decision });
  });

  // Detect locally-available AI runtimes (e.g. Ollama) so the UI can offer one-click setup.
  // No external AI/provider keys required.
  app.get("/ai/local-availability", { preHandler: [requirePermission("ai:manage")] }, async (_request, reply) => {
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
    return reply.send(result);
  });
}
