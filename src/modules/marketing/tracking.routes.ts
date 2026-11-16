import type { FastifyInstance } from "fastify";
import { requireApiKey, requireScope } from "../../middleware/api-key.js";
import { trackingEventSchema } from "./tracking.schemas.js";
import * as trackingService from "./tracking.service.js";

/**
 * Server-to-server tracking ingestion.
 *
 * Authenticated with an org-scoped API key (never a browser JWT) so a
 * landing page, ad platform, or external AI agent can post conversions
 * without holding a user session. The key determines the tenant, so the
 * body cannot target another organization.
 */
export async function trackingRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/track",
    {
      preHandler: [requireApiKey, requireScope("tracking:write")],
    },
    async (request, reply) => {
      const input = trackingEventSchema.parse(request.body);
      const result = await trackingService.ingestTrackingEvent(
        request.apiKey!.organizationId,
        input,
      );
      return reply.code(result.duplicate ? 200 : 201).send(result);
    },
  );
}
