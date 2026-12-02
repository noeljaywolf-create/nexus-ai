import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import { enqueueWebhook, hashPayload } from "../webhooks/webhook-queue.service.js";

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function verifySignature(rawBody: Buffer, signatureHeader: string | undefined): boolean {
  const secret = env.WHATSAPP_APP_SECRET; // Meta app secret (shared across WhatsApp/Messenger/IG in this app)
  if (!secret || !signatureHeader || !signatureHeader.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const provided = Buffer.from(signatureHeader.slice("sha256=".length), "hex");
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

export async function metaWebhookRoutes(app: FastifyInstance): Promise<void> {
  // Verification for Messenger/Instagram (and compatible Meta webhooks)
  app.get("/webhooks/meta", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const verifyToken = env.WHATSAPP_VERIFY_TOKEN; // reuse configured verify token
    const supplied = Buffer.from(query["hub.verify_token"] ?? "");
    const expected = Buffer.from(verifyToken ?? "");
    if (
      query["hub.mode"] === "subscribe" &&
      expected.length > 0 &&
      supplied.length === expected.length &&
      timingSafeEqual(supplied, expected)
    ) {
      return reply.type("text/plain").send(query["hub.challenge"] ?? "");
    }
    return reply.code(403).send({ error: "Verification failed" });
  });

  app.post("/webhooks/meta", async (request, reply) => {
    if (!env.WHATSAPP_APP_SECRET) {
      return reply.code(503).send({ error: "Meta webhook is not configured (app secret required)" });
    }
    const rawBody = request.rawBody;
    if (!rawBody) return reply.code(400).send({ error: "Missing request body" });
    const signature = headerValue(request.headers["x-hub-signature-256"]);
    if (!verifySignature(rawBody, signature)) {
      request.log.warn({ event: "meta.webhook.signature_invalid" }, "invalid Meta webhook signature");
      return reply.code(401).send({ error: "Invalid signature" });
    }

    const payloadHash = hashPayload(rawBody);
    const enqueued = await enqueueWebhook("meta", payloadHash, request.body);
    return reply.code(200).send({ received: true, duplicate: enqueued.duplicate });
  });
}