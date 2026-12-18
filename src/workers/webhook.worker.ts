import { env } from "../config/env.js";
import { drainWebhookQueue } from "../modules/webhooks/webhook-queue.service.js";
import { drainOutboundQueue } from "../modules/whatsapp/outbound.service.js";
import { drainFollowups } from "../modules/whatsapp/followup.service.js";
import { drainWebsiteInspections } from "../modules/website/website.service.js";
import { drainDomainEvents, ensureDeliveriesForConsumer, registerEventConsumer } from "../events/domain-events.js";

/**
 * Drains are awaited to completion: abandoning a drain via Promise.race
 * leaves it processing past its lease while the next tick starts another
 * drain in the same process. Per-job provider timeouts already bound the
 * work; each loop's `running` flag prevents same-process overlap.
 */

function logDrainError(label: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(`[webhook-worker] ${label} failed`, {
    message: err.message,
    stack: err.stack,
  });
}

function startLoop(name: string, intervalMs: number, run: () => Promise<void>): () => Promise<void> {
  let running = false;
  let active: Promise<void> | undefined;
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      await run();
    } catch (error) {
      logDrainError(name, error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => {
    if (!running) active = tick();
  }, intervalMs);
  timer.unref();
  active = tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}

/**
 * Separate drain loops per workload. Previously one sequential tick drained
 * inbound webhooks (each up to a 60 s LLM call) before outbound sends, so a
 * slow AI tenant delayed critical messaging for everyone on the instance by
 * minutes per tick. Independent loops mean inbound LLM latency can no longer
 * starve outbound, follow-up, or approval-triggered jobs.
 *
 * Safe on every API instance: queues use SKIP LOCKED and renewable leases;
 * processing is at-least-once with deduplication downstream.
 */
export function startWebhookWorker(): () => Promise<void> {
  const stops: Array<() => Promise<void>> = [];

  stops.push(startLoop("webhook-queue.drain", env.WEBHOOK_WORKER_INTERVAL_MS, async () => {
    const result = await drainWebhookQueue(1);
    if (result.processed + result.retried + result.dead > 0) {
      console.log(`[delivery-worker] inbound=${result.processed} retried=${result.retried} dead=${result.dead}`);
    }
  }));

  stops.push(startLoop("outbound.drain", env.WEBHOOK_WORKER_INTERVAL_MS, async () => {
    const outbound = await drainOutboundQueue(10);
    if (outbound > 0) console.log(`[delivery-worker] outbound=${outbound}`);
  }));

  let lastFollowup = 0;
  stops.push(startLoop("followups.drain", 10_000, async () => {
    if (Date.now() - lastFollowup < 60_000) return;
    lastFollowup = Date.now();
    const followups = await drainFollowups(20);
    if (followups > 0) console.log(`[delivery-worker] followups=${followups}`);
  }));

  // Website inspections are long-running (bounded crawl): own loop so they
  // never delay messaging or approvals.
  stops.push(startLoop("website.inspection.drain", 15_000, async () => {
    const inspected = await drainWebsiteInspections(1);
    if (inspected > 0) console.log(`[delivery-worker] website_inspections=${inspected}`);
  }));

  // Domain-event delivery. The baseline consumer records durable delivery of
  // the event stream (retries/dead-lettering visible in operations/health);
  // additional consumers register here with their own handler and name.
  registerEventConsumer("event-ledger", async (delivery) => {
    if (typeof delivery.payload !== "object") throw new Error("Malformed event payload");
  });
  const ledgerReady = ensureDeliveriesForConsumer("event-ledger").catch((error: unknown) => {
    console.error("[domain-events] could not backfill ledger deliveries", error instanceof Error ? error.message : error);
    return 0;
  });
  stops.push(startLoop("domain-events.drain", 5_000, async () => {
    await ledgerReady;
    const result = await drainDomainEvents("event-ledger", 20);
    if (result.processed + result.failed > 0) console.log(`[delivery-worker] domain_events processed=${result.processed} failed=${result.failed}`);
  }));

  return async () => {
    await Promise.allSettled(stops.map((stop) => stop()));
  };
}
