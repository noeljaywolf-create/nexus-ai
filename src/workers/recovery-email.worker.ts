import { env } from "../config/env.js";
import { drainRecoveryEmailQueue, drainEmailChangeQueue } from "../modules/auth/recovery-email.service.js";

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
        await withDrainTimeout("recovery-email.drain", drainRecoveryEmailQueue());
      } catch (error) {
        logDrainError("recovery-email.drain", error);
      }
      try {
        await withDrainTimeout("email-change.drain", drainEmailChangeQueue());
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
