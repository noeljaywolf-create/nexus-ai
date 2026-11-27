import { env } from "../config/env.js";
import { drainRecoveryEmailQueue, drainEmailChangeQueue } from "../modules/auth/recovery-email.service.js";

export function startRecoveryEmailWorker(): () => Promise<void> {
  let active: Promise<void> | undefined;
  let running = false;
  let stopped = false;
  const tick = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    try {
      await drainRecoveryEmailQueue();
      await drainEmailChangeQueue();
    } catch {
      console.error("[recovery-email] queue drain failed");
    } finally { running = false; }
  };
  const timer = setInterval(() => { if (!running) active = tick(); }, env.WEBHOOK_WORKER_INTERVAL_MS);
  timer.unref();
  active = tick();
  return async () => { stopped = true; clearInterval(timer); await active; };
}
