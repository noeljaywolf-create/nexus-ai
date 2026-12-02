import { env } from "../config/env.js";
import { drainWebhookQueue } from "../modules/webhooks/webhook-queue.service.js";
import { drainOutboundQueue } from "../modules/whatsapp/outbound.service.js";
import { drainFollowups } from "../modules/whatsapp/followup.service.js";

const DRAIN_TIMEOUT_MS = 60_000;

async function withDrainTimeout<T>(label: string, promise: Promise<T>, ms = DRAIN_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function logDrainError(label: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(`[webhook-worker] ${label} failed`, {
    message: err.message,
    stack: err.stack,
  });
}

/**
 * In-process drain loop. Safe to run on every API instance: the queue uses
 * SKIP LOCKED and renewable leases prevent concurrent active claims.
 * Processing is at-least-once; inbound message IDs are deduplicated.
 *
 * For higher volume, move this into a dedicated worker process and/or add
 * LISTEN/NOTIFY; the queue table stays the source of truth either way.
 */
export function startWebhookWorker(): () => Promise<void> {
  let running = false;
  let active: Promise<void> | undefined;
  let stopped = false;
  let lastFollowup = 0;

  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      let processed = 0;
      let retried = 0;
      let dead = 0;
      let outbound = 0;
      let followups = 0;

      try {
        const result = await withDrainTimeout("webhook-queue.drain", drainWebhookQueue(1));
        processed = result.processed;
        retried = result.retried;
        dead = result.dead;
      } catch (error) {
        logDrainError("webhook-queue.drain", error);
      }

      try {
        outbound = await withDrainTimeout("outbound.drain", drainOutboundQueue(10));
      } catch (error) {
        logDrainError("outbound.drain", error);
      }

      if (Date.now() - lastFollowup > 60_000) {
        try {
          followups = await withDrainTimeout("followups.drain", drainFollowups(20));
          lastFollowup = Date.now();
        } catch (error) {
          logDrainError("followups.drain", error);
        }
      }

      if (processed + retried + dead + outbound + followups > 0) {
        console.log(
          `[delivery-worker] inbound=${processed} retried=${retried} dead=${dead} outbound=${outbound} followups=${followups}`,
        );
      }
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    if (!running) active = tick();
  }, env.WEBHOOK_WORKER_INTERVAL_MS);
  timer.unref();

  // Kick off immediately so a restart clears any backlog.
  active = tick();

  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
