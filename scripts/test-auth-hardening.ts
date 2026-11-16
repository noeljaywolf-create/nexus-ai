import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import nodemailer from "nodemailer";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";
import * as auth from "../src/modules/auth/auth.service.js";
import { drainRecoveryEmailQueue } from "../src/modules/auth/recovery-email.service.js";
import { signAccessToken } from "../src/utils/jwt.js";
import { decryptSecret } from "../src/utils/crypto.js";
import { hashToken } from "../src/utils/tokens.js";
import { verifyPassword } from "../src/utils/password.js";

assert.equal(env.EMAIL_SEND_MODE, "log", "Start tests in safe no-email mode");
const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID().replaceAll("-", "");
const email = `auth-${stamp}@hardening.test`;
const originalTransport = nodemailer.createTransport;
const originalNodeEnv = env.NODE_ENV;
const originalFrom = env.EMAIL_FROM;
const triggerName = `auth_fail_${stamp}`;
let userId: string | undefined;
let orgId: string | undefined;
let triggerCreated = false;
let passed = 0;
const check = (condition: unknown, label: string): void => {
  assert.ok(condition, label); passed++; console.log(`  PASS  ${label}`);
};
const me = (token: string) => app.inject({ method: "GET", url: "/api/v1/auth/me", headers: { authorization: `Bearer ${token}` } });
const sessionId = async (refreshToken: string): Promise<string> =>
  (await admin.query("SELECT id FROM sessions WHERE refresh_token_hash = $1", [hashToken(refreshToken)])).rows[0].id as string;
const issue = () => auth.forgotPassword({ email });
const queueState = async (token: string) => (await admin.query(
  `SELECT j.*, t.used_at, t.token_hash FROM auth_email_jobs j JOIN password_reset_tokens t ON t.id = j.reset_token_id WHERE t.token_hash = $1`,
  [hashToken(token)],
)).rows[0];
try {
  await app.ready();
  const registered = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: {
    organizationName: `Auth ${stamp}`, fullName: "Auth Fixture", email, password: "InitialPassword123!",
  } });
  assert.equal(registered.statusCode, 201, registered.body);
  const initial = registered.json();
  userId = initial.user.id as string;
  orgId = initial.memberships[0].organizationId as string;
  const uid = userId;
  check((await me(initial.accessToken)).statusCode === 200, "Valid session authorizes its access JWT");
  const unknown = signAccessToken({ sub: uid, email, sid: randomUUID() });
  check((await me(unknown)).statusCode === 401, "JWT with nonexistent session is rejected");
  const wrongUser = signAccessToken({ sub: randomUUID(), email, sid: await sessionId(initial.refreshToken) });
  check((await me(wrongUser)).statusCode === 401, "JWT cannot use a session belonging to another user");
  const expired = await auth.login({ email, password: "InitialPassword123!" });
  await admin.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE refresh_token_hash = $1", [hashToken(expired.refreshToken)]);
  check((await me(expired.accessToken)).statusCode === 401, "Expired server-side session invalidates a still-unexpired JWT");
  await auth.logout({ refreshToken: initial.refreshToken });
  check((await me(initial.accessToken)).statusCode === 401, "Logout immediately invalidates access JWTs");
  const protectedRoute = await app.inject({ method: "GET", url: "/api/v1/customers",
    headers: { authorization: `Bearer ${initial.accessToken}`, "x-org-id": orgId } });
  check(protectedRoute.statusCode === 401, "Revoked JWT cannot reach tenant-protected routes");

  const rotating = await auth.login({ email, password: "InitialPassword123!" });
  const concurrent = await Promise.allSettled([auth.refresh({ refreshToken: rotating.refreshToken }), auth.refresh({ refreshToken: rotating.refreshToken })]);
  check(concurrent.filter((r) => r.status === "fulfilled").length === 1 && concurrent.filter((r) => r.status === "rejected").length === 1,
    "Concurrent refreshes produce exactly one winner");
  const winner = concurrent.find((r) => r.status === "fulfilled")!;
  assert.equal(winner.status, "fulfilled");
  if (winner.status !== "fulfilled") throw new Error("No winner");
  await auth.logout({ refreshToken: winner.value.refreshToken });
  await assert.rejects(auth.refresh({ refreshToken: winner.value.refreshToken }), { statusCode: 401 });
  check((await me(winner.value.accessToken)).statusCode === 401, "Refresh cannot resurrect a revoked session");

  const current = await auth.login({ email, password: "InitialPassword123!" });
  const other = await auth.login({ email, password: "InitialPassword123!" });
  const outstanding = await issue();
  assert.ok(outstanding.devResetToken);
  await auth.changePassword(uid, await sessionId(current.refreshToken), { currentPassword: "InitialPassword123!", newPassword: "ChangedPassword456!" });
  check((await me(current.accessToken)).statusCode === 200 && (await me(other.accessToken)).statusCode === 401,
    "Password change preserves current session but immediately revokes other access JWTs");
  await assert.rejects(auth.resetPassword({ resetToken: outstanding.devResetToken, newPassword: "ShouldNotWork999!" }), { statusCode: 400 });
  check((await queueState(outstanding.devResetToken)).status === "cancelled", "Password change invalidates outstanding reset links and queued mail");

  // A test-only trigger fails the final audit write for this fixture alone.
  // The earlier token, password, session and queue writes must all roll back.
  await admin.query(`CREATE FUNCTION ${triggerName}() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.actor_user_id = '${uid}'::uuid AND NEW.user_agent = '${stamp}' THEN
      RAISE EXCEPTION 'intentional auth audit failure'; END IF; RETURN NEW; END $$`);
  await admin.query(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION ${triggerName}()`);
  triggerCreated = true;
  const fault = { ipAddress: "127.0.0.1", userAgent: stamp };
  const tokenBefore = (await admin.query("SELECT count(*)::int AS n FROM password_reset_tokens WHERE user_id = $1", [uid])).rows[0].n;
  await assert.rejects(auth.forgotPassword({ email }, fault), /intentional auth audit failure/);
  const tokenAfter = (await admin.query("SELECT count(*)::int AS n FROM password_reset_tokens WHERE user_id = $1", [uid])).rows[0].n;
  check(tokenBefore === tokenAfter, "Recovery request rolls back token and queued email when audit fails");
  const rollbackToken = (await issue()).devResetToken!;
  await assert.rejects(auth.changePassword(uid, await sessionId(current.refreshToken), {
    currentPassword: "ChangedPassword456!", newPassword: "MustRollback789!",
  }, fault), /intentional auth audit failure/);
  let passwordRow = (await admin.query("SELECT password_hash FROM users WHERE id = $1", [uid])).rows[0];
  check(verifyPassword("ChangedPassword456!", passwordRow.password_hash as string) && (await queueState(rollbackToken)).used_at === null,
    "Failed password-change audit rolls back password and reset invalidation");
  await assert.rejects(auth.resetPassword({ resetToken: rollbackToken, newPassword: "MustRollback789!" }, fault), /intentional auth audit failure/);
  passwordRow = (await admin.query("SELECT password_hash FROM users WHERE id = $1", [uid])).rows[0];
  check(verifyPassword("ChangedPassword456!", passwordRow.password_hash as string) && (await queueState(rollbackToken)).used_at === null &&
    (await queueState(rollbackToken)).status === "pending" && (await me(current.accessToken)).statusCode === 200,
    "Failed reset audit rolls back password, consumption, mail cancellation and session revocation");

  const secondToken = (await issue()).devResetToken!;
  const resetRace = await Promise.allSettled([
    auth.resetPassword({ resetToken: rollbackToken, newPassword: "ResetWinnerPassword1!" }),
    auth.resetPassword({ resetToken: secondToken, newPassword: "ResetWinnerPassword2!" }),
  ]);
  check(resetRace.filter((r) => r.status === "fulfilled").length === 1, "Different outstanding reset links cannot both win concurrently");
  check((await me(current.accessToken)).statusCode === 401, "Password reset immediately revokes every access JWT");
  check((await queueState(rollbackToken)).used_at !== null && (await queueState(secondToken)).used_at !== null,
    "Successful reset consumes all outstanding recovery links");
  await assert.rejects(auth.resetPassword({ resetToken: secondToken, newPassword: "ReplayPassword999!" }), { statusCode: 400 });
  check(true, "Reset links remain single-use after concurrent requests");
  const password = resetRace[0]!.status === "fulfilled" ? "ResetWinnerPassword1!" : "ResetWinnerPassword2!";
  const postReset = await auth.login({ email, password });
  check((await me(postReset.accessToken)).statusCode === 200, "New password creates a valid session after reset");

  const raceToken = (await issue()).devResetToken!;
  const loginResetRace = await Promise.allSettled([
    auth.login({ email, password }),
    auth.resetPassword({ resetToken: raceToken, newPassword: "RaceResetPassword123!" }),
  ]);
  assert.equal(loginResetRace[1]!.status, "fulfilled");
  const racedLogin = loginResetRace[0]!;
  check(racedLogin.status === "rejected" || (await me(racedLogin.value.accessToken)).statusCode === 401,
    "Login racing a reset cannot leave an old-password session active");
  const logoutRaceSession = await auth.login({ email, password: "RaceResetPassword123!" });
  const logoutRaceToken = (await issue()).devResetToken!;
  const logoutResetRace = await Promise.allSettled([
    auth.logout({ refreshToken: logoutRaceSession.refreshToken }),
    auth.resetPassword({ resetToken: logoutRaceToken, newPassword: "LogoutResetRacePassword123!" }),
  ]);
  check(logoutResetRace.every((result) => result.status === "fulfilled") && (await me(logoutRaceSession.accessToken)).statusCode === 401,
    "Concurrent logout/reset uses consistent lock order and leaves the session revoked");

  // Production responses do not expose the credential. Delivery stays mocked.
  env.NODE_ENV = "production";
  const prodKnown = await issue();
  const prodMissing = await auth.forgotPassword({ email: `missing-${stamp}@hardening.test` });
  env.NODE_ENV = originalNodeEnv;
  check(JSON.stringify(prodKnown) === '{"ok":true}' && JSON.stringify(prodMissing) === '{"ok":true}',
    "Production recovery responses do not disclose account existence or reset credentials");
  const prodJob = (await admin.query("SELECT * FROM auth_email_jobs WHERE user_id = $1 AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [uid])).rows[0];
  const mail = JSON.parse(decryptSecret(prodJob.encrypted_payload as string));
  const url = new URL(mail.resetUrl as string);
  const plaintext = new URLSearchParams(url.hash.slice(1)).get("token")!;
  check(!(prodJob.encrypted_payload as string).includes(plaintext) && (await queueState(plaintext)).token_hash === hashToken(plaintext) && url.search === "",
    "Email queue encrypts reset links; reset table stores only hashes and URLs keep credentials in fragments");
  check(mail.to === email && url.origin === new URL(env.APP_PUBLIC_URL).origin, "Reset links use configured origin, never a caller-controlled Host header");
  await drainRecoveryEmailQueue();
  check((await queueState(plaintext)).status === "sent" && (await queueState(plaintext)).encrypted_payload === null,
    "Log-mode delivery performs no network and erases the queued credential");

  let smtpSends = 0;
  let lastMessage: Record<string, unknown> = {};
  let lastOptions: Record<string, unknown> = {};
  let failSmtp = false;
  nodemailer.createTransport = ((options: Record<string, unknown>) => {
    lastOptions = options;
    return { sendMail: async (message: Record<string, unknown>) => {
      smtpSends++; lastMessage = message;
      if (failSmtp) throw new Error(`must never persist reset credential ${plaintext}`);
      return { accepted: [email], rejected: [] };
    }, close: () => undefined };
  }) as typeof nodemailer.createTransport;
  env.EMAIL_SEND_MODE = "smtp";
  env.EMAIL_FROM = "noreply@example.test";
  const smtpToken = (await issue()).devResetToken!;
  await Promise.all([drainRecoveryEmailQueue(1), drainRecoveryEmailQueue(1)]);
  check(smtpSends === 1 && (await queueState(smtpToken)).status === "sent", "Concurrent email workers claim a mail job only once");
  check(String(lastMessage.text).includes(smtpToken) && lastMessage.to === email && lastOptions.requireTLS === !env.SMTP_SECURE,
    "SMTP delivery contains the reset link and requires verified TLS");
  failSmtp = true;
  const failedToken = (await issue()).devResetToken!;
  await drainRecoveryEmailQueue();
  let failedJob = await queueState(failedToken);
  check(failedJob.status === "retry" && failedJob.next_attempt_at > new Date() && failedJob.last_error === "RECOVERY_EMAIL_DELIVERY_FAILED",
    "Mail failures schedule backoff without persisting SMTP secrets or message contents");
  await admin.query("UPDATE auth_email_jobs SET next_attempt_at = now(), attempts = max_attempts - 1 WHERE id = $1", [failedJob.id]);
  await drainRecoveryEmailQueue();
  check((await queueState(failedToken)).status === "failed" && (await queueState(failedToken)).encrypted_payload === null,
    "Exhausted email retries stop and erase the credential");
  failSmtp = false;
  const expiredToken = (await issue()).devResetToken!;
  await admin.query("UPDATE password_reset_tokens SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashToken(expiredToken)]);
  const beforeExpiry = smtpSends;
  await drainRecoveryEmailQueue();
  check((await queueState(expiredToken)).status === "cancelled" && smtpSends === beforeExpiry, "Expired recovery links are cancelled without sending mail");
  await assert.rejects(auth.resetPassword({ resetToken: expiredToken, newPassword: "ExpiredLinkPassword123!" }), { statusCode: 400 });
  check(true, "Expired reset credentials cannot change the password");
  const crashedToken = (await issue()).devResetToken!;
  await admin.query("UPDATE auth_email_jobs SET status = 'processing', attempts = 1, leased_until = now() - interval '1 second' WHERE reset_token_id = (SELECT id FROM password_reset_tokens WHERE token_hash = $1)", [hashToken(crashedToken)]);
  await drainRecoveryEmailQueue();
  check((await queueState(crashedToken)).status === "sent" && (await queueState(crashedToken)).attempts === 2,
    "Expired email-worker lease safely recovers the same single-use reset link");

  const configProbe = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", "await import('./src/config/env.ts')"], {
    cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "production", EMAIL_SEND_MODE: "log" },
  });
  check(configProbe.status !== 0 && configProbe.stderr.includes("EMAIL_SEND_MODE"), "Production startup refuses log-only password recovery");
  console.log(`\n${passed} passed, 0 failed`);
} finally {
  nodemailer.createTransport = originalTransport;
  env.EMAIL_SEND_MODE = "log";
  env.NODE_ENV = originalNodeEnv;
  if (originalFrom === undefined) delete env.EMAIL_FROM; else env.EMAIL_FROM = originalFrom;
  if (triggerCreated) await admin.query(`DROP TRIGGER ${triggerName} ON audit_events`);
  await admin.query(`DROP FUNCTION IF EXISTS ${triggerName}()`);
  if (userId) {
    await admin.query("DELETE FROM audit_events WHERE actor_user_id = $1 OR organization_id = $2", [userId, orgId]);
    await admin.query("DELETE FROM memberships WHERE user_id = $1", [userId]);
    await admin.query("DELETE FROM organizations WHERE id = $1", [orgId]);
    await admin.query("DELETE FROM users WHERE id = $1", [userId]);
  }
  await app.close(); await pool.end(); await admin.end();
}
