import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import {
  enqueueWebhook,
  hashPayload,
} from "../webhooks/webhook-queue.service.js";

function headerValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function verifySignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
): boolean {
  if (!env.WHATSAPP_APP_SECRET || !signatureHeader) return false;
  if (!signatureHeader.startsWith("sha256=")) return false;

  const expected = createHmac("sha256", env.WHATSAPP_APP_SECRET)
    .update(rawBody)
    .digest();
  const provided = Buffer.from(
    signatureHeader.slice("sha256=".length),
    "hex",
  );

  return (
    expected.length === provided.length &&
    timingSafeEqual(expected, provided)
  );
}

export async function whatsappWebhookRoutes(
  app: FastifyInstance,
): Promise<void> {
  /**
   * Meta webhook verification handshake.
   * GET /webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
   */
  app.get("/webhooks/whatsapp", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;

    if (
      query["hub.mode"] === "subscribe" &&
      env.WHATSAPP_VERIFY_TOKEN &&
      query["hub.verify_token"] === env.WHATSAPP_VERIFY_TOKEN
    ) {
      return reply
        .type("text/plain")
        .send(query["hub.challenge"] ?? "");
    }

    return reply.code(403).send({ error: "Verification failed" });
  });

  /**
   * Inbound messages and delivery statuses.
   * Unauthenticated by design — authenticity comes from the HMAC signature
   * over the raw body, using the Meta app secret.
   */
  app.post("/webhooks/whatsapp", async (request, reply) => {
    if (!env.WHATSAPP_APP_SECRET) {
      return reply
        .code(503)
        .send({ error: "WhatsApp webhook is not configured" });
    }

    const rawBody = request.rawBody;
    if (!rawBody) {
      return reply.code(400).send({ error: "Missing request body" });
    }

    const signature = headerValue(request.headers["x-hub-signature-256"]);
    if (!verifySignature(rawBody, signature)) {
      return reply.code(401).send({ error: "Invalid signature" });
    }

    // Persist first, acknowledge fast. Meta retries non-2xx deliveries, and
    // slow LLM calls inside the request would otherwise trigger duplicates.
    // The unique payload hash makes those retries idempotent.
    const payloadHash = hashPayload(rawBody);
    const enqueued = await enqueueWebhook("whatsapp", payloadHash, request.body);

    return reply
      .code(200)
      .send({ received: true, duplicate: enqueued.duplicate });
  });
}
