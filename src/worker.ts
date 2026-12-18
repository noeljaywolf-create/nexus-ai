import "dotenv/config";
import { env } from "./config/env.js";
import { pool } from "./db.js";
import { startWebhookWorker } from "./workers/webhook.worker.js";
import { startRecoveryEmailWorker } from "./workers/recovery-email.worker.js";

/**
 * Dedicated worker process (no HTTP listener). Deploy alongside the API with
 * WORKERS_IN_API=false so web and worker have independent DB pool budgets
 * (DB_POOL_MAX applies per process). Run: node dist/worker.js
 */
const stopWebhookWorker = startWebhookWorker();
const stopRecoveryEmailWorker = startRecoveryEmailWorker();
console.log(`[worker] started (pool max ${env.DB_POOL_MAX}); webhook interval ${env.WEBHOOK_WORKER_INTERVAL_MS}ms`);

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[worker] ${signal} received; draining`);
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  await Promise.allSettled([stopWebhookWorker(), stopRecoveryEmailWorker()]);
  await pool.end().catch(() => undefined);
  clearTimeout(force);
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => {
  console.error("[worker] unhandled rejection", reason instanceof Error ? reason.message : reason);
  void shutdown("unhandledRejection");
});
process.on("uncaughtException", (error) => {
  console.error("[worker] uncaught exception", error.message);
  void shutdown("uncaughtException");
});
