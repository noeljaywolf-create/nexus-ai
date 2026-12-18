import { timingSafeEqual } from "node:crypto";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { env } from "./config/env.js";
import { parseTrustProxy } from "./config/trust-proxy.js";
import { pool } from "./db.js";
import { AppError } from "./errors.js";
import { metaWebhookRoutes } from "./modules/channels/meta.webhook.js";
import { mcpRoutes } from "./modules/mcp/mcp.routes.js";
import { whatsappWebhookRoutes } from "./modules/whatsapp/whatsapp.webhook.js";
import { registerRoutes } from "./routes/index.js";

export function buildApp(): FastifyInstance {
  // Off by default: trusting X-Forwarded-* when the API is directly
  // reachable would let clients spoof request.ip (rate-limit bypass and
  // forged audit addresses). Behind a proxy, set TRUST_PROXY explicitly.
  const trustProxy = parseTrustProxy(env.TRUST_PROXY);

  const app = Fastify({
    logger: {
      level: env.NODE_ENV === "production" ? "info" : "debug",
      serializers: {
        // Webhook handshakes carry verify tokens in query parameters. Never log them.
        req(request) {
          return { method: request.method, url: request.url.split("?")[0] ?? "",
            host: request.headers.host ?? "", remoteAddress: request.ip };
        },
      },
    },
    trustProxy,
  });

  app.log.info({ trustProxy }, "reverse-proxy trust configured");

  const configuredOrigins = new Set(
    [env.APP_PUBLIC_URL, ...env.CORS_ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)]
      .map((s) => { try { return new URL(s).origin; } catch { return ""; } })
      .filter(Boolean),
  );
  void app.register(cors, {
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);

      const isLocalOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      if (isLocalOrigin) {
        // Localhost origins are convenient in development, but allowing them with
        // credentials in production is unsafe. Permit them only outside production
        // or when explicitly allowlisted via CORS_ALLOWED_ORIGINS/APP_PUBLIC_URL.
        if (env.NODE_ENV !== "production" || configuredOrigins.has(origin)) return cb(null, true);
        return cb(null, false);
      }

      if (configuredOrigins.has(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-org-id", "Idempotency-Key"],
  });

  // Capture the exact bytes of JSON bodies. The WhatsApp webhook verifies
  // Meta's X-Hub-Signature-256 over the RAW body; re-serializing parsed JSON
  // would change key order/whitespace and break the HMAC.
  app.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (request, body, done) => {
      const raw = Buffer.isBuffer(body) ? body : Buffer.from(body);
      request.rawBody = raw;

      const text = raw.toString("utf8");
      if (text.trim().length === 0) {
        done(null, undefined);
        return;
      }

      try {
        done(null, JSON.parse(text));
      } catch (error) {
        // A bare SyntaxError has no statusCode, so Fastify would treat it as a
        // 500 and log it as a server fault. Malformed client JSON is a 400.
        const parseError = error as Error & { statusCode?: number };
        parseError.statusCode = 400;
        done(parseError, undefined);
      }
    },
  );

  // Security headers (no dependency): the API returns JSON only, so a
  // restrictive CSP and frame denial are safe. HSTS is meaningful only over
  // HTTPS (public deployments behind TLS); harmless otherwise.
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    reply.header("permissions-policy", "camera=(), microphone=(), geolocation=()");
    if (env.APP_PUBLIC_URL.startsWith("https://")) {
      reply.header("strict-transport-security", "max-age=31536000; includeSubDomains");
    }
    return payload;
  });

  // Centralized error handling: consistent JSON error shape.
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: "Validation failed",
        details: error.issues.map((i) => ({
          field: i.path.join("."),
          message: i.message,
        })),
      });
    }

    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({
        error: error.message,
        code: error.code,
      });
    }

    // Respect Fastify's own 4xx errors (invalid JSON, payload too large,
    // unsupported media type) instead of masking them as 500s.
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (typeof statusCode === "number" && statusCode >= 400 && statusCode < 500) {
      return reply
        .code(statusCode)
        .send({ error: error instanceof Error ? error.message : "Bad request" });
    }

    // Pool exhaustion is a temporary capacity condition, not a server fault:
    // answer honestly with a retryable 503 instead of a 500.
    const message = error instanceof Error ? error.message : "";
    if (/timeout exceeded when trying to connect|Connection terminated due to connection timeout/i.test(message)) {
      request.log.error({ err: error, event: "db_pool_exhausted" }, "database pool exhausted");
      return reply.code(503).send({ error: "The service is temporarily busy. Please retry in a few seconds.", code: "SERVICE_BUSY" });
    }

    // Never leak internal error details to clients.
    request.log.error(error);
    return reply.code(500).send({ error: "Internal server error" });
  });

  app.get("/", async () => ({
    message: "Welcome to NEXUS AI",
    status: "running",
  }));

  app.get("/health", async (_request, reply) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pool.query("SELECT 1"),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Database health check timed out")), 3000);
        }),
      ]);
      return reply.code(200).send({
        ok: true,
        service: "NEXUS AI API",
      });
    } catch {
      return reply.code(503).send({
        ok: false,
        service: "NEXUS AI API",
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  });

  // Development-only endpoint. Never enable in production.
  const devApiKey = env.DEV_API_KEY;
  if (devApiKey && env.NODE_ENV !== "production") {
    app.get("/dev/organizations", async (request, reply) => {
      const supplied = Buffer.from(String(request.headers["x-dev-api-key"] ?? ""));
      const expected = Buffer.from(devApiKey);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return reply.code(401).send({ error: "Unauthorized" });
      }
      const result = await pool.query(
        "SELECT id, name, email FROM organizations LIMIT 20",
      );
      return { success: true, organizations: result.rows };
    });
  }

  void app.register(registerRoutes, { prefix: "/api/v1" });

  // Channel/integration surfaces live at the root because they are called
  // by machines (Meta, MCP clients), not by the tenant web app.
  void app.register(whatsappWebhookRoutes);
  void app.register(metaWebhookRoutes);
  void app.register(mcpRoutes);

  return app;
}
