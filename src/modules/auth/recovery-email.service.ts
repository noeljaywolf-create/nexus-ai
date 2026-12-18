import nodemailer from "nodemailer";
import type pg from "pg";
import { env } from "../../config/env.js";
import { pool } from "../../db.js";
import { decryptSecret, encryptSecret } from "../../utils/crypto.js";

interface RecoveryMail {
  to: string;
  resetUrl: string;
}

/** Enqueued together with its reset token; no SMTP call inside a transaction. */
export async function enqueueRecoveryEmail(
  client: pg.PoolClient,
  userId: string,
  resetTokenId: string,
  email: string,
  token: string,
): Promise<void> {
  const url = new URL("/reset-password", env.APP_PUBLIC_URL);
  // Fragments do not reach web-server access logs or HTTP Referer headers.
  url.hash = new URLSearchParams({ token }).toString();
  const payload: RecoveryMail = { to: email, resetUrl: url.toString() };
  await client.query(
    `INSERT INTO auth_email_jobs (user_id, reset_token_id, encrypted_payload)
     VALUES ($1, $2, $3)`, [userId, resetTokenId, encryptSecret(JSON.stringify(payload))],
  );
}

/** Password updates invalidate all outstanding recovery links and queued mail. */
export async function invalidateRecovery(client: pg.PoolClient, userId: string): Promise<void> {
  await client.query("UPDATE password_reset_tokens SET used_at = now() WHERE user_id = $1 AND used_at IS NULL", [userId]);
  await client.query(
    `UPDATE auth_email_jobs SET status = 'cancelled', encrypted_payload = NULL,
       lease_token = NULL, leased_until = NULL
     WHERE user_id = $1 AND status IN ('pending', 'processing', 'retry')`, [userId],
  );
}

async function deliver(id: string, payload: RecoveryMail): Promise<void> {
  if (env.EMAIL_SEND_MODE === "log") {
    console.log(`[recovery-email:log] job=${id} (no network; link omitted)`);
    return;
  }
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST!, port: env.SMTP_PORT, secure: env.SMTP_SECURE,
    requireTLS: !env.SMTP_SECURE,
    tls: { rejectUnauthorized: true },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
    ...(env.SMTP_USER && env.SMTP_PASSWORD ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } } : {}),
  });
  try {
    await transport.sendMail({
      from: env.EMAIL_FROM!, to: payload.to,
      messageId: `<recovery-${id}@nexus.invalid>`,
      subject: "Reset your NEXUS AI password",
      text: `A password reset was requested for your account.\n\n${payload.resetUrl}\n\nThis link expires 15 minutes after the request. If you did not request this, ignore this email.`,
      disableFileAccess: true, disableUrlAccess: true,
    });
  } finally {
    transport.close();
  }
}

/** Retryable, leased queue. Tests use log mode; no real mail is sent. */
export async function drainRecoveryEmailQueue(limit = 10): Promise<number> {
  // Erase encrypted links as soon as they expire or are consumed, even if the
  // job is in backoff and would otherwise not be claimed again yet.
  await pool.query(
    `UPDATE auth_email_jobs j SET status = 'cancelled', encrypted_payload = NULL,
       lease_token = NULL, leased_until = NULL
     FROM password_reset_tokens t WHERE t.id = j.reset_token_id
       AND j.status IN ('pending', 'processing', 'retry') AND (t.used_at IS NOT NULL OR t.expires_at <= now())`,
  );
  await pool.query(
    `UPDATE auth_email_jobs SET status = 'failed', encrypted_payload = NULL,
       lease_token = NULL, leased_until = NULL, last_error = 'Delivery attempt limit reached'
     WHERE status = 'processing' AND leased_until < now() AND attempts >= max_attempts`,
  );
  let count = 0;
  while (count < limit) {
    const claimed = await pool.query(
      `UPDATE auth_email_jobs SET status = 'processing', attempts = attempts + 1,
         lease_token = gen_random_uuid(), leased_until = now() + interval '2 minutes'
       WHERE id = (SELECT id FROM auth_email_jobs
         WHERE ((status IN ('pending', 'retry') AND next_attempt_at <= now())
           OR (status = 'processing' AND leased_until < now())) AND attempts < max_attempts
         ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
    );
    const job = claimed.rows[0];
    if (!job) break;
    count++;
    try {
      const valid = await pool.query(
        `SELECT t.id FROM password_reset_tokens t JOIN auth_email_jobs j ON j.reset_token_id = t.id
         WHERE j.id = $1 AND j.lease_token = $2 AND j.status = 'processing'
           AND t.used_at IS NULL AND t.expires_at > now()`, [job.id, job.lease_token],
      );
      if (!valid.rows[0]) {
        await pool.query(
          `UPDATE auth_email_jobs SET status = 'cancelled', encrypted_payload = NULL,
             lease_token = NULL, leased_until = NULL, last_error = 'Token invalid or expired'
           WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
          [job.id, job.lease_token],
        );
        continue;
      }
      const payload = JSON.parse(decryptSecret(job.encrypted_payload as string)) as RecoveryMail;
      await deliver(job.id as string, payload);
      await pool.query(
        `UPDATE auth_email_jobs SET status = 'sent', sent_at = now(), encrypted_payload = NULL,
           lease_token = NULL, leased_until = NULL, last_error = NULL
         WHERE id = $1 AND lease_token = $2 AND status = 'processing'`, [job.id, job.lease_token],
      );
    } catch {
      // Never persist provider errors: SMTP errors can echo recipients or mail
      // contents, including the reset credential. Use a fixed diagnostic code.
      const failed = (job.attempts as number) >= (job.max_attempts as number);
      await pool.query(
        `UPDATE auth_email_jobs SET status = $3, last_error = 'RECOVERY_EMAIL_DELIVERY_FAILED',
           encrypted_payload = CASE WHEN $3 = 'failed' THEN NULL ELSE encrypted_payload END,
           lease_token = NULL, leased_until = NULL,
           next_attempt_at = now() + make_interval(secs => $4)
         WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
        [job.id, job.lease_token, failed ? "failed" : "retry", Math.min(300, 2 ** Math.min(job.attempts as number, 8))],
      );
    }
  }
  return count;
}

/** A separate queue keeps account-change links out of password-reset jobs. */
export async function enqueueEmailChange(
  client: pg.PoolClient, userId: string, tokenId: string, newEmail: string, token: string,
): Promise<void> {
  const url = new URL("/confirm-email", env.APP_PUBLIC_URL);
  url.hash = new URLSearchParams({ token }).toString();
  await client.query(
    `INSERT INTO email_change_jobs (user_id, change_token_id, encrypted_payload) VALUES ($1,$2,$3)`,
    [userId, tokenId, encryptSecret(JSON.stringify({ to: newEmail, confirmUrl: url.toString() }))],
  );
}

export async function cancelEmailChanges(client: pg.PoolClient, userId: string): Promise<void> {
  await client.query("UPDATE email_change_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL", [userId]);
  await client.query(
    `UPDATE email_change_jobs SET status='cancelled', encrypted_payload=NULL, lease_token=NULL, leased_until=NULL
      WHERE user_id=$1 AND status IN ('pending','processing','retry')`, [userId],
  );
}

/** Uses the same leased/retry semantics as password recovery; never logs addresses or tokens. */
export async function drainEmailChangeQueue(limit = 10): Promise<number> {
  await pool.query(
    `UPDATE email_change_jobs j SET status='cancelled', encrypted_payload=NULL, lease_token=NULL, leased_until=NULL
     FROM email_change_tokens t WHERE t.id=j.change_token_id AND j.status IN ('pending','processing','retry')
       AND (t.used_at IS NOT NULL OR t.expires_at<=now())`,
  );
  // Same dead-lease sweep as the recovery queue: a crash at max attempts must
  // not leave the job in 'processing' forever (claim requires attempts<max).
  await pool.query(
    `UPDATE email_change_jobs SET status = 'failed', encrypted_payload = NULL,
       lease_token = NULL, leased_until = NULL, last_error = 'Delivery attempt limit reached'
     WHERE status = 'processing' AND leased_until < now() AND attempts >= max_attempts`,
  );
  let count = 0;
  while (count < limit) {
    const { rows } = await pool.query(
      `UPDATE email_change_jobs SET status='processing', attempts=attempts+1,
        lease_token=gen_random_uuid(), leased_until=now()+interval '2 minutes'
       WHERE id=(SELECT id FROM email_change_jobs WHERE
         ((status IN ('pending','retry') AND next_attempt_at<=now()) OR (status='processing' AND leased_until<now()))
         AND attempts<max_attempts ORDER BY next_attempt_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`,
    );
    const job = rows[0];
    if (!job) break;
    count++;
    try {
      const valid = await pool.query(
        `SELECT t.id FROM email_change_tokens t JOIN email_change_jobs j ON j.change_token_id=t.id
         WHERE j.id=$1 AND j.lease_token=$2 AND j.status='processing'
           AND t.used_at IS NULL AND t.expires_at>now()`, [job.id, job.lease_token],
      );
      if (!valid.rows[0]) {
        await pool.query(
          `UPDATE email_change_jobs SET status='cancelled', encrypted_payload=NULL,
             lease_token=NULL, leased_until=NULL, last_error='Token invalid or expired'
           WHERE id=$1 AND lease_token=$2 AND status='processing'`,
          [job.id, job.lease_token],
        );
        continue;
      }
      const payload = JSON.parse(decryptSecret(job.encrypted_payload as string)) as { to: string; confirmUrl: string };
      if (env.EMAIL_SEND_MODE === "log") {
        console.log(`[email-change:log] job=${job.id} (no network; link omitted)`);
      } else {
        const transport = nodemailer.createTransport({
          host: env.SMTP_HOST!, port: env.SMTP_PORT, secure: env.SMTP_SECURE,
          requireTLS: !env.SMTP_SECURE, tls: { rejectUnauthorized: true },
          connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000,
          ...(env.SMTP_USER && env.SMTP_PASSWORD ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } } : {}),
        });
        try {
          await transport.sendMail({ from: env.EMAIL_FROM!, to: payload.to,
            messageId: `<email-change-${job.id}@nexus.invalid>`, subject: "Confirm your NEXUS AI email address",
            text: `Confirm this new address for your NEXUS AI account:\n\n${payload.confirmUrl}\n\nThis link expires in 15 minutes. If you did not request this change, ignore it.`,
            disableFileAccess: true, disableUrlAccess: true });
        } finally { transport.close(); }
      }
      await pool.query(
        `UPDATE email_change_jobs SET status='sent', sent_at=now(), encrypted_payload=NULL,
         lease_token=NULL, leased_until=NULL, last_error=NULL WHERE id=$1 AND lease_token=$2 AND status='processing'`,
        [job.id, job.lease_token],
      );
    } catch {
      const failed = job.attempts >= job.max_attempts;
      await pool.query(
        `UPDATE email_change_jobs SET status=$3, last_error='EMAIL_CHANGE_DELIVERY_FAILED',
         encrypted_payload=CASE WHEN $3='failed' THEN NULL ELSE encrypted_payload END,
         lease_token=NULL, leased_until=NULL, next_attempt_at=now()+make_interval(secs => $4)
         WHERE id=$1 AND lease_token=$2 AND status='processing'`,
        [job.id, job.lease_token, failed ? "failed" : "retry", Math.min(300, 2 ** Math.min(job.attempts as number, 8))],
      );
    }
  }
  return count;
}
