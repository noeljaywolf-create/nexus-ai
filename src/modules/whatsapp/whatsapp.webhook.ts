import { createHmac, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { env } from "../../config/env.js";
import { z } from "zod";
import { getWhatsappSetup } from "./whatsapp.setup.js";
import { getWhatsappControls } from './whatsapp.controls.js';
import { pool, withTenantTransaction } from "../../db.js";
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
  secret: string | null | undefined = env.WHATSAPP_APP_SECRET,
): boolean {
  if (!secret || !signatureHeader) return false;
  if (!signatureHeader.startsWith("sha256=")) return false;

  const expected = createHmac("sha256", secret)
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
  // Workspace-specific BYO Meta apps never replace another tenant's secrets.
  app.get("/webhooks/whatsapp/:organizationId", async (request, reply) => {
    const { organizationId } = z.object({ organizationId: z.string().uuid() }).parse(request.params);
    const setup = await getWhatsappSetup(organizationId);
    const query = request.query as Record<string, string | undefined>;
    const supplied = Buffer.from(query["hub.verify_token"] ?? "");
    const expected = Buffer.from(setup.verifyToken ?? "");
    if (setup.source !== "workspace" || !expected.length || query["hub.mode"] !== "subscribe" ||
        supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return reply.code(403).send({ error: "Verification failed" });
    }
    return reply.type("text/plain").send(query["hub.challenge"] ?? "");
  });
  app.post("/webhooks/whatsapp/:organizationId", async (request, reply) => {
    const { organizationId } = z.object({ organizationId: z.string().uuid() }).parse(request.params);
    const setup = await getWhatsappSetup(organizationId);
    if (setup.source !== "workspace" || !setup.appSecret) return reply.code(503).send({ error: "WhatsApp webhook is not configured" });
    if (!request.rawBody) return reply.code(400).send({ error: "Missing request body" });
    if (!verifySignature(request.rawBody, headerValue(request.headers["x-hub-signature-256"]), setup.appSecret)) {
      request.log.warn({ event: "whatsapp.webhook.signature_invalid", organizationId, scope: "workspace" }, "invalid WhatsApp webhook signature");
      return reply.code(401).send({ error: "Invalid signature" });
    }
    if (!(await getWhatsappControls(organizationId)).receiveEnabled) {
      return reply.header('Retry-After', '60').code(503).send({error:'WhatsApp receiving is paused in this workspace'});
    }
    const payload = z.object({ entry: z.array(z.object({ changes: z.array(z.object({
      value: z.object({ metadata: z.object({ phone_number_id: z.string() }) }),
    })) })) }).safeParse(request.body);
    if (!payload.success) return reply.code(400).send({ error: "Missing WhatsApp phone metadata" });
    const phoneIds = payload.data.entry.flatMap(e => e.changes.map(c => c.value.metadata.phone_number_id));
    const allowed = await withTenantTransaction(organizationId, null, async (client) => {
      const { rows } = await client.query("SELECT phone_number_id FROM whatsapp_accounts WHERE status='active' AND verified_at IS NOT NULL AND verified_app_id=$1", [setup.appId]);
      const ids = new Set(rows.map(r => r.phone_number_id));
      return phoneIds.length > 0 && phoneIds.every(id => ids.has(id));
    });
    if (!allowed) return reply.code(403).send({ error: "Verify this workspace's WhatsApp account before receiving webhooks" });
    const enqueued = await enqueueWebhook("whatsapp", hashPayload(request.rawBody), request.body, organizationId);
    return reply.send({ received: true, duplicate: enqueued.duplicate });
  });
  /**
   * Meta webhook verification handshake.
   * GET /webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
   */
  app.get("/webhooks/whatsapp", async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const supplied = Buffer.from(query["hub.verify_token"] ?? "");
    const expected = Buffer.from(env.WHATSAPP_VERIFY_TOKEN ?? "");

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
      request.log.warn({ event: "whatsapp.webhook.signature_invalid", scope: "global" }, "invalid WhatsApp webhook signature");
      return reply.code(401).send({ error: "Invalid signature" });
    }

    // The shared server app must never authenticate events for a BYO workspace app.
    const phones = z.object({ entry: z.array(z.object({ changes: z.array(z.object({
      value: z.object({ metadata: z.object({ phone_number_id: z.string() }) }),
    })) })) }).safeParse(request.body);
    if (!phones.success) return reply.code(400).send({ error: "Missing WhatsApp phone metadata" });
    let enqueueOrgId: string | null = null;
    {
      for (const entry of phones.data.entry) for (const change of entry.changes) {
        const resolved = await pool.query("SELECT whatsapp_org_for_phone($1) AS organization_id", [change.value.metadata.phone_number_id]);
        const orgId = resolved.rows[0]?.organization_id as string | undefined;
        if (orgId && !enqueueOrgId) enqueueOrgId = orgId;
        if (orgId && !(await getWhatsappControls(orgId)).receiveEnabled) {
          return reply.header('Retry-After', '60').code(503).send({error:'WhatsApp receiving is paused in this workspace'});
        }
        if (orgId && (await getWhatsappSetup(orgId)).source === "workspace") {
          return reply.code(403).send({ error: "Use the workspace-specific WhatsApp webhook URL" });
        }
      }
    }

    // Persist first, acknowledge fast. Meta retries non-2xx deliveries, and
    // slow LLM calls inside the request would otherwise trigger duplicates.
    // The unique payload hash makes those retries idempotent.
    const payloadHash = hashPayload(rawBody);
    const enqueued = await enqueueWebhook("whatsapp", payloadHash, request.body, enqueueOrgId);

    return reply
      .code(200)
      .send({ received: true, duplicate: enqueued.duplicate });
  });
}
