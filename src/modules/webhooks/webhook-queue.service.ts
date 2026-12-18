import { createHash } from "node:crypto";
import { env } from "../../config/env.js";
import { pool } from "../../db.js";
import { processMetaWebhookPayload } from "../channels/meta.inbound.js";
import {
  processWebhookPayload,
  type WhatsAppWebhookPayload,
} from "../whatsapp/whatsapp.inbound.js";

export interface EnqueueResult {
  id: string | null;
  duplicate: boolean;
}

export interface WebhookJob {
  id: string;
  provider: string;
  payload: unknown;
  attempts: number;
  max_attempts: number;
  lease_token: string;
}

export interface QueueBatchResult {
  processed: number;
  retried: number;
  dead: number;
}

export function hashPayload(rawBody: Buffer | string): string {
  return createHash("sha256").update(rawBody).digest("hex");
}

/**
 * Persists a verified webhook before returning 200 to the provider.
 * The unique (provider, payload_hash) key makes provider retries harmless:
 * the same bytes are only ever queued once.
 */
export async function enqueueWebhook(
  provider: string,
  payloadHash: string,
  payload: unknown,
  organizationId?: string | null,
): Promise<EnqueueResult> {
  const inserted = await pool.query(
    `INSERT INTO webhook_events
       (provider, payload_hash, payload, max_attempts, organization_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (provider, payload_hash) DO NOTHING
     RETURNING id`,
    [provider, payloadHash, JSON.stringify(payload), env.WEBHOOK_MAX_ATTEMPTS, organizationId ?? null],
  );

  if (inserted.rows[0]) {
    return { id: inserted.rows[0].id as string, duplicate: false };
  }

  const existing = await pool.query(
    `SELECT id FROM webhook_events WHERE provider = $1 AND payload_hash = $2`,
    [provider, payloadHash],
  );
  return {
    id: (existing.rows[0]?.id as string | undefined) ?? null,
    duplicate: true,
  };
}

/**
 * Atomically claims due jobs with a per-organization fairness cap, so
 * multiple workers/processes can drain the queue without double-processing
 * and one flooding tenant cannot starve the rest.
 */
export async function claimWebhookJobs(
  limit = 10,
): Promise<WebhookJob[]> {
  await pool.query(
    `UPDATE webhook_events SET status = 'dead', last_error = 'Worker lease expired at attempt limit',
       lease_token = NULL, leased_until = NULL
     WHERE status = 'processing' AND leased_until < now() AND attempts >= max_attempts`,
  );
  // Fair claiming: at most perOrgCap jobs per organization per batch, so one
  // flooding tenant cannot starve the shared sequential drain. The outer
  // status recheck makes the UPDATE atomic against concurrent claimers
  // (a row already leased by another worker no longer matches).
  const perOrgCap = Math.max(1, Math.floor(limit / 5));
  const { rows } = await pool.query(
    `UPDATE webhook_events
     SET status = 'processing', attempts = attempts + 1,
         lease_token = gen_random_uuid(), leased_until = now() + interval '2 minutes'
     WHERE id IN (
       SELECT id FROM (
         SELECT id, next_attempt_at,
                ROW_NUMBER() OVER (PARTITION BY COALESCE(organization_id::text, 'unassigned') ORDER BY next_attempt_at, id) AS rn
         FROM webhook_events
         WHERE ((status IN ('pending', 'failed') AND next_attempt_at <= now())
            OR (status = 'processing' AND leased_until < now()))
           AND attempts < max_attempts
       ) due
       WHERE rn <= $2
       ORDER BY next_attempt_at, id
       LIMIT $1
     )
     AND ((status IN ('pending', 'failed') AND next_attempt_at <= now())
          OR (status = 'processing' AND leased_until < now()))
     RETURNING id, provider, payload, attempts, max_attempts, lease_token`,
    [limit, perOrgCap],
  );

  return rows.map((row) => ({
    id: row.id as string,
    provider: row.provider as string,
    payload: row.payload as unknown,
    attempts: row.attempts as number,
    max_attempts: row.max_attempts as number,
    lease_token: row.lease_token as string,
  }));
}

async function markProcessed(job: WebhookJob): Promise<void> {
  const result = await pool.query(
    `UPDATE webhook_events
     SET status = 'processed', processed_at = now(), last_error = NULL,
         lease_token = NULL, leased_until = NULL
     WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
    [job.id, job.lease_token],
  );
  if ((result.rowCount ?? 0) === 0) {
    console.warn("[webhook-queue] markProcessed updated no rows", {
      jobId: job.id,
      provider: job.provider,
      attempts: job.attempts,
    });
  }
}

async function markFailed(
  job: WebhookJob,
  message: string,
  dead: boolean,
): Promise<void> {
  const backoffSeconds = Math.min(300, 2 ** Math.min(job.attempts, 8));

  const result = await pool.query(
    `UPDATE webhook_events
     SET status = $2,
         last_error = $3,
         lease_token = NULL, leased_until = NULL,
         next_attempt_at = now() + make_interval(secs => $4)
     WHERE id = $1 AND lease_token = $5 AND status = 'processing'`,
    [job.id, dead ? "dead" : "failed", message.slice(0, 2000), backoffSeconds, job.lease_token],
  );
  if ((result.rowCount ?? 0) === 0) {
    console.warn("[webhook-queue] markFailed updated no rows", {
      jobId: job.id,
      provider: job.provider,
      attempts: job.attempts,
      targetStatus: dead ? "dead" : "failed",
    });
  }
}

export async function processWebhookQueueBatch(
  limit = 10,
): Promise<QueueBatchResult> {
  const jobs = await claimWebhookJobs(limit);
  const result: QueueBatchResult = { processed: 0, retried: 0, dead: 0 };
  const activeTokens = new Set(jobs.map((job) => job.lease_token));
  const heartbeat = setInterval(() => {
    void (async () => {
      const tokens = [...activeTokens];
      if (tokens.length === 0) return;
      try {
        const result = await pool.query(
          `UPDATE webhook_events SET leased_until = now() + interval '2 minutes'
           WHERE status = 'processing' AND lease_token = ANY($1::uuid[])`,
          [tokens],
        );
        const updated = result.rowCount ?? 0;
        if (updated === 0) {
          console.warn("[webhook-queue] lease heartbeat updated no rows (leases lost?)", {
            active: tokens.length,
          });
        }
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        console.error("[webhook-queue] lease refresh failed", { message: err.message, stack: err.stack });
      }
    })();
  }, 30_000);
  heartbeat.unref();
  try {
  for (const job of jobs) {
    try {
      if (job.provider === "whatsapp") {
        await processWebhookPayload(job.payload as WhatsAppWebhookPayload);
      } else if (job.provider === "meta") {
        await processMetaWebhookPayload(job.payload);
      } else {
        throw new Error(`Unsupported webhook provider: ${job.provider}`);
      }
      await markProcessed(job);
      activeTokens.delete(job.lease_token);
      result.processed += 1;
    } catch (error) {
      const isDead = job.attempts >= job.max_attempts;
      await markFailed(job, (error as Error).message, isDead);
      activeTokens.delete(job.lease_token);
      if (isDead) {
        result.dead += 1;
        console.error(
          `[webhook-queue] job ${job.id} dead after ${job.attempts} attempts:`,
          (error as Error).message,
        );
      } else {
        result.retried += 1;
        console.warn(
          `[webhook-queue] job ${job.id} failed (attempt ${job.attempts}), will retry:`,
          (error as Error).message,
        );
      }
    }
  }
  } finally {
    clearInterval(heartbeat);
  }
  return result;
}

/**
 * Drains currently due jobs. Used by the background worker and directly by
 * tests so they never depend on a timer.
 */
export async function drainWebhookQueue(
  maxBatches = 50,
  batchSize = 10,
): Promise<QueueBatchResult> {
  const total: QueueBatchResult = { processed: 0, retried: 0, dead: 0 };

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const result = await processWebhookQueueBatch(batchSize);
    if (result.processed + result.retried + result.dead === 0) break;
    total.processed += result.processed;
    total.retried += result.retried;
    total.dead += result.dead;
  }

  return total;
}
