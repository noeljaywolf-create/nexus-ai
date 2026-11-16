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
 * store — the interface stays the same.
 *
 * Usage:
 *   app.post("/auth/login", { preHandler: [rateLimit({ max: 10, windowMs: 60_000 })] }, handler)
 */
export function rateLimit(options: { max: number; windowMs: number }) {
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
    const key = `${request.ip}:${routeId}`;
    const now = Date.now();

    let bucket = buckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    if (bucket.count > options.max) {
      const retryAfterSeconds = Math.ceil((bucket.resetAt - now) / 1000);
      reply.header("retry-after", String(retryAfterSeconds));
      throw new AppError(
        429,
        "Too many requests. Please try again later.",
        "RATE_LIMITED",
      );
    }
  };
}
