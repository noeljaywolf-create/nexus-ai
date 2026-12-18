import "dotenv/config";
import { env } from "./config/env.js";
import { buildApp } from "./app.js";
import { startWebhookWorker } from "./workers/webhook.worker.js";
import { pool } from "./db.js";
import { startRecoveryEmailWorker } from "./workers/recovery-email.worker.js";
import { assertRuntimeDatabaseSecurity } from "./config/startup.js";
import { revokePlatformLiveOnLogStartup } from "./modules/whatsapp/whatsapp.controls.js";

const app = buildApp();
let stopWebhookWorker = async (): Promise<void> => {};
let stopRecoveryEmailWorker = async (): Promise<void> => {};

try {
  const skipDbSecurityCheck =
    ["test", "development"].includes(env.NODE_ENV) && process.env.SKIP_STARTUP_DB_SECURITY_CHECK === "1";
  if (skipDbSecurityCheck) {
    app.log.warn("Skipping startup DB security check (explicit test bypass)");
  } else {
    await assertRuntimeDatabaseSecurity(pool);
  }
  await revokePlatformLiveOnLogStartup();
  if (env.NODE_ENV === "production" && env.WHATSAPP_SEND_MODE !== "live") {
    app.log.warn("WHATSAPP_SEND_MODE is not live; Meta/WhatsApp delivery remains disabled until configured.");
  }
  await app.listen({ port: env.PORT, host: env.HOST });
  if (env.WORKERS_IN_API === "true") {
    stopWebhookWorker = startWebhookWorker();
    stopRecoveryEmailWorker = startRecoveryEmailWorker();
  } else {
    app.log.info("Background workers disabled in the API process (WORKERS_IN_API=false); run node dist/worker.js");
  }
  app.log.info(`NEXUS AI API listening on http://${env.HOST === "0.0.0.0" ? "127.0.0.1" : env.HOST}:${env.PORT}`);
  app.log.info(
    `Webhook worker draining every ${env.WEBHOOK_WORKER_INTERVAL_MS}ms`,
  );
} catch (error) {
  app.log.error({ err: error }, "Startup failed");
  try {
    await Promise.allSettled([stopWebhookWorker(), stopRecoveryEmailWorker()]);
  } catch (stopError) {
    app.log.error({ err: stopError }, "Failed stopping workers during startup cleanup");
  }
  try {
    await app.close();
  } catch (closeError) {
    app.log.error({ err: closeError }, "Failed closing app during startup cleanup");
  }
  try {
    await pool.end();
  } catch (poolError) {
    app.log.error({ err: poolError }, "Failed closing DB pool during startup cleanup");
  }
  process.exit(1);
}

let shuttingDown = false;
let shutdownExitCode = 0;

const shutdown = async (signal: string, exitCode = 0): Promise<void> => {
  if (shuttingDown) {
    app.log.warn({ signal }, "Shutdown already in progress");
    return;
  }
  shuttingDown = true;
  shutdownExitCode = exitCode;
  app.log.info({ signal, exitCode }, "Graceful shutdown started");

  const forceTimer = setTimeout(() => {
    app.log.fatal({ signal, exitCode: shutdownExitCode }, "Graceful shutdown timed out; forcing exit");
    process.exit(shutdownExitCode || 1);
  }, 15_000);
  forceTimer.unref();

  try {
    const workerResults = await Promise.allSettled([stopWebhookWorker(), stopRecoveryEmailWorker()]);
    for (const result of workerResults) {
      if (result.status === "rejected") {
        app.log.error({ err: result.reason }, "Worker stop failed during shutdown");
        shutdownExitCode = shutdownExitCode || 1;
      }
    }

    try {
      await app.close();
    } catch (error) {
      app.log.error({ err: error }, "Failed to close app during shutdown");
      shutdownExitCode = shutdownExitCode || 1;
    }

    try {
      await pool.end();
    } catch (error) {
      app.log.error({ err: error }, "Failed to close DB pool during shutdown");
      shutdownExitCode = shutdownExitCode || 1;
    }
  } catch (error) {
    app.log.error({ err: error }, "Unexpected shutdown failure");
    shutdownExitCode = shutdownExitCode || 1;
  } finally {
    clearTimeout(forceTimer);
    process.exit(shutdownExitCode);
  }
};

const onSignal = (signal: "SIGINT" | "SIGTERM"): void => {
  if (shuttingDown) {
    app.log.fatal({ signal }, "Repeated shutdown signal received; forcing exit");
    process.exit(1);
  }
  void shutdown(signal, 0);
};

process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));

const fatalProcessError = (kind: "unhandledRejection" | "uncaughtException", error: unknown): void => {
  app.log.fatal({ err: error, kind }, "Fatal process error; initiating controlled shutdown");
  if (shuttingDown) {
    app.log.fatal({ kind }, "Fatal process error during shutdown; forcing exit");
    process.exit(1);
    return;
  }
  void shutdown(kind, 1);
};

process.on("unhandledRejection", (reason) => fatalProcessError("unhandledRejection", reason));
process.on("uncaughtException", (error) => fatalProcessError("uncaughtException", error));
