import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "../errors.js";
import { pool } from "../db.js";

/**
 * Shared fixed-window rate limiter backed by Postgres (`rate_limit_buckets`),
 * so limits hold across API instances. Used for paid AI operations where
 * per-workspace ceilings matter. Fails closed (503) if the store is
 * unavailable rather than letting unbounded provider spend through.
 */
export function dbRateLimit(options: {
  max: number;
  windowMs: number;
  key?: (request: FastifyRequest) => string | string[] | undefined;
  /** Also enforce a per-IP bucket alongside the custom key (auth endpoints). */
  alsoIp?: boolean;
}) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const routeId = request.routeOptions?.url ?? request.url ?? "unknown";
    const extra = options.key?.(request);
    const extraKey = typeof extra === "string" && extra.length > 0 ? extra : Array.isArray(extra) && extra.length > 0 ? extra.join("|") : `ip:${request.ip}`;
    const bucketKeys = [extraKey];
    if (options.alsoIp) {
      const ipKey = `${routeId}|ip:${request.ip}`;
      if (!bucketKeys.includes(ipKey)) bucketKeys.unshift(ipKey);
    }
    for (const bucketKey of bucketKeys.map((k) => (k.startsWith(`${routeId}|`) ? k : `${routeId}|${k}`))) {
      await consumeBucket(bucketKey, request, reply, options, routeId);
    }
  };
}

async function consumeBucket(bucketKey: string, request: FastifyRequest, reply: FastifyReply, options: { max: number; windowMs: number }, routeId: string): Promise<void> {
    const now = Date.now();
    const windowStart = new Date(Math.floor(now / options.windowMs) * options.windowMs);
    let count: number;
    try {
      const { rows } = await pool.query<{ request_count: number }>(
        `INSERT INTO rate_limit_buckets (bucket_key, window_start, request_count)
         VALUES ($1, $2, 1)
         ON CONFLICT (bucket_key, window_start)
         DO UPDATE SET request_count = rate_limit_buckets.request_count + 1
         RETURNING request_count`,
        [bucketKey, windowStart],
      );
      count = Number(rows[0]?.request_count ?? 0);
      if (count === 1) {
        await pool.query(`DELETE FROM rate_limit_buckets WHERE window_start < $1`, [new Date(now - 2 * options.windowMs)]).catch(() => undefined);
      }
    } catch {
      request.log.error({ event: "rate_limit_store_unavailable", route: routeId }, "rate limit store unavailable");
      throw new AppError(503, "Rate limiting is temporarily unavailable; please retry shortly.", "RATE_LIMIT_UNAVAILABLE");
    }
    if (count > options.max) {
      const retryAfterSeconds = Math.max(1, Math.ceil((windowStart.getTime() + options.windowMs - now) / 1000));
      reply.header("retry-after", String(retryAfterSeconds));
      request.log.warn({ event: "rate_limit_exceeded", route: routeId, keyType: "db" }, "rate limit exceeded");
      throw new AppError(429, "Too many requests. Please try again later.", "RATE_LIMITED");
    }
}
