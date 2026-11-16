import { env } from "../config/env.js";
import { drainWebhookQueue } from "../modules/webhooks/webhook-queue.service.js";
import { drainOutboundQueue } from "../modules/whatsapp/outbound.service.js";
import { drainFollowups } from "../modules/whatsapp/followup.service.js";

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
      const result = await drainWebhookQueue(1);
      const outbound = await drainOutboundQueue(10);
      let followups = 0;
      if (Date.now() - lastFollowup > 60_000) {
        followups = await drainFollowups(20);
        lastFollowup = Date.now();
      }
      if (result.processed + result.retried + result.dead + outbound + followups > 0) {
        console.log(
          `[delivery-worker] inbound=${result.processed} retried=${result.retried} dead=${result.dead} outbound=${outbound} followups=${followups}`,
        );
      }
    } catch (error) {
      console.error(
        "[webhook-worker] drain failed:",
        (error as Error).message,
      );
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
