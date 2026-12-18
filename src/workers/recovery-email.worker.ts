import { env } from "../config/env.js";
import { drainRecoveryEmailQueue, drainEmailChangeQueue } from "../modules/auth/recovery-email.service.js";

// Drains are awaited to completion — never raced against a timer. A race
// would abandon the drain while it keeps claiming/sending jobs, overlapping
// the next tick and racing pool shutdown (duplicate reset emails). Each send
// is bounded by SMTP connection/socket timeouts in the mailer instead.

function logDrainError(label: string, error: unknown): void {
  const err = error instanceof Error ? error : new Error(String(error));
  console.error(`[recovery-email] ${label} failed`, { message: err.message, stack: err.stack });
}

export function startRecoveryEmailWorker(): () => Promise<void> {
  let active: Promise<void> | undefined;
  let running = false;
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      try {
        await drainRecoveryEmailQueue();
      } catch (error) {
        logDrainError("recovery-email.drain", error);
      }
      try {
        await drainEmailChangeQueue();
      } catch (error) {
        logDrainError("email-change.drain", error);
      }
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => {
    if (!running) active = tick();
  }, env.WEBHOOK_WORKER_INTERVAL_MS);
  timer.unref();
  active = tick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
