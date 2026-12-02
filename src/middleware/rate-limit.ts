import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "../errors.js";

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Fixed-window in-memory rate limiter.
 *
 * Suitable for a single Node process. When we scale to multiple
 * instances (or add Redis for BullMQ), replace this with a shared
 * store (e.g. Redis INCR+EXPIRE / sliding window) — the interface
 * stays the same. TODO(security): move to shared store before
 * multi-instance production deployment; current limits are per-process only.
 *
 * Usage:
 *   app.post("/auth/login", { preHandler: [rateLimit({ max: 10, windowMs: 60_000 })] }, handler)
 */
export function rateLimit(options: {
  max: number;
  windowMs: number;
  /** Additional keys to enforce (e.g. per-email). Each key gets its own bucket. */
  key?: (request: FastifyRequest) => string | string[] | undefined;
}) {
  const buckets = new Map<string, Bucket>();

  // Periodic cleanup so the Map cannot grow without bound.
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (now > bucket.resetAt) buckets.delete(key);
    }
  }, options.windowMs);
  sweep.unref();

  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const routeId = request.routeOptions?.url ?? request.url ?? "unknown";
    const now = Date.now();
    const keys = [`${request.ip}:${routeId}`];

    const extra = options.key?.(request);
    if (typeof extra === "string" && extra.length > 0) keys.push(extra);
    if (Array.isArray(extra)) {
      for (const k of extra) {
        if (typeof k === "string" && k.length > 0) keys.push(k);
      }
    }

    for (const key of keys) {
      let bucket = buckets.get(key);
      if (!bucket || now > bucket.resetAt) {
        bucket = { count: 0, resetAt: now + options.windowMs };
        buckets.set(key, bucket);
      }
      bucket.count += 1;

      if (bucket.count > options.max) {
        const retryAfterSeconds = Math.ceil((bucket.resetAt - now) / 1000);
        reply.header("retry-after", String(retryAfterSeconds));
        request.log.warn(
          { event: "rate_limit_exceeded", route: routeId, ip: request.ip, keyType: key === keys[0] ? "ip" : "custom" },
          "rate limit exceeded",
        );
        throw new AppError(
          429,
          "Too many requests. Please try again later.",
          "RATE_LIMITED",
        );
      }
    }
  };
}
