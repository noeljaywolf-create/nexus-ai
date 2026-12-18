import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import { enqueueWebhook, hashPayload } from "../webhooks/webhook-queue.service.js";
import { pool } from "../../db.js";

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
    let enqueueOrgId: string | null = null;
    try {
      const bodyRec = request.body as { object?: string; entry?: Array<{ id?: string }> } | null;
      const entryId = String(bodyRec?.entry?.[0]?.id ?? "");
      if (entryId) {
        const channel = bodyRec?.object === "instagram" ? "instagram" : "messenger";
        const resolved = await pool.query("SELECT channel_account_org($1, $2) AS organization_id", [channel, entryId]);
        enqueueOrgId = (resolved.rows[0]?.organization_id as string | undefined) ?? null;
      }
    } catch { enqueueOrgId = null; }
    const enqueued = await enqueueWebhook("meta", payloadHash, request.body, enqueueOrgId);
    return reply.code(200).send({ received: true, duplicate: enqueued.duplicate });
  });
}