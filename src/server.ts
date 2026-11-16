import "dotenv/config";
import { env } from "./config/env.js";
import { buildApp } from "./app.js";
import { startWebhookWorker } from "./workers/webhook.worker.js";
import { pool } from "./db.js";
import { startRecoveryEmailWorker } from "./workers/recovery-email.worker.js";
import { assertRuntimeDatabaseSecurity } from "./config/startup.js";

const app = buildApp();
let stopWebhookWorker = async (): Promise<void> => {};
let stopRecoveryEmailWorker = async (): Promise<void> => {};

try {
  if (env.NODE_ENV === "production") await assertRuntimeDatabaseSecurity(pool);
  await app.listen({ port: env.PORT, host: "127.0.0.1" });
  stopWebhookWorker = startWebhookWorker();
  stopRecoveryEmailWorker = startRecoveryEmailWorker();
  app.log.info(`NEXUS AI API listening on http://127.0.0.1:${env.PORT}`);
  app.log.info(
    `Webhook worker draining every ${env.WEBHOOK_WORKER_INTERVAL_MS}ms`,
  );
} catch (error) {
  await Promise.all([stopWebhookWorker(), stopRecoveryEmailWorker()]);
  app.log.error(error);
  await app.close();
  await pool.end();
  process.exit(1);
}

const shutdown = async (): Promise<void> => {
  await Promise.all([stopWebhookWorker(), stopRecoveryEmailWorker()]);
  await app.close();
  await pool.end();
};

process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
