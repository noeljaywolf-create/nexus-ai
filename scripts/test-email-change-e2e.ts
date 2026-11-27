/** Guarded real HTTP + PostgreSQL. Never targets the application's normal database. */
import assert from "node:assert/strict";

const ownerUrl = process.env.EMAIL_CHANGE_TEST_DATABASE_URL;
const appUrl = process.env.EMAIL_CHANGE_TEST_APP_DATABASE_URL;
if (process.env.EMAIL_CHANGE_TEST_CONFIRM !== "disposable-email-change-db" || !ownerUrl || !appUrl) throw new Error("BLOCKED: explicit disposable email-change database URLs required");
for (const url of [ownerUrl, appUrl]) {
  const parsed = new URL(url);
  if (!["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.pathname !== "/nexus_email_change_test" || parsed.search || parsed.hash) throw new Error("BLOCKED: only local nexus_email_change_test is allowed");
}
if (new URL(ownerUrl).username === new URL(appUrl).username) throw new Error("BLOCKED: restricted app role required");
process.env.DOTENV_CONFIG_PATH = "__email_change_test_no_dotenv_file__";
Object.assign(process.env, {
  NODE_ENV: "test", DATABASE_URL: ownerUrl, APP_DATABASE_URL: appUrl,
  JWT_SECRET: "email-change-test-secret-at-least-32-characters",
  SECRETS_ENCRYPTION_KEY: "77".repeat(32), WHATSAPP_SEND_MODE: "log", EMAIL_SEND_MODE: "log",
  APP_PUBLIC_URL: "http://127.0.0.1:3001", TRUST_PROXY: "false", DEV_API_KEY: "",
});
for (const key of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD", "EMAIL_FROM"]) delete process.env[key];

const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/db.js");
const { drainEmailChangeQueue } = await import("../src/modules/auth/recovery-email.service.js");
const app = buildApp();
const originalFetch = globalThis.fetch;
let origin = "";
globalThis.fetch = async (input, init) => {
  const target = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (target.origin !== origin) throw new Error("External provider/email HTTP blocked");
  return originalFetch(input, init);
};
const password = "CorrectTestPassword123!";
const stamp = Date.now().toString(36);
const oldEmail = `email-old-${stamp}@example.test`;
const newEmail = `email-new-${stamp}@example.test`;
let checks = 0;
async function request(path: string, body?: unknown, accessToken?: string) {
  const res = await fetch(`${origin}/api/v1${path}`, { method: body === undefined ? "GET" : "POST",
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, data: await res.json() };
}
try {
  await app.listen({ host: "127.0.0.1", port: 0 });
  origin = app.listeningOrigin;
  const register = await request("/auth/register", { fullName: "Email Test", organizationName: "Email Test Org", email: oldEmail, password });
  assert.equal(register.status, 201); checks++;
  const token = register.data.accessToken as string;
  const wrong = await request("/auth/email-change/request", { newEmail, currentPassword: "incorrect" }, token);
  assert.equal(wrong.status, 401); checks++;
  const pending = await request("/auth/email-change/request", { newEmail, currentPassword: password }, token);
  assert.equal(pending.status, 200); checks++;
  assert.equal(typeof pending.data.devConfirmToken, "string"); checks++;
  assert.equal((await request("/auth/login", { email: oldEmail, password })).status, 200); checks++;
  assert.equal(await drainEmailChangeQueue(), 1); checks++;
  const confirmed = await request("/auth/email-change/confirm", { token: pending.data.devConfirmToken });
  assert.equal(confirmed.status, 200); checks++;
  assert.equal((await request("/auth/email-change/confirm", { token: pending.data.devConfirmToken })).status, 400); checks++;
  assert.equal((await request("/auth/login", { email: oldEmail, password })).status, 401); checks++;
  assert.equal((await request("/auth/login", { email: newEmail, password })).status, 200); checks++;
  assert.equal((await request("/auth/me", undefined, token)).status, 401); checks++;
  console.log(`PASS: email change real HTTP+restricted PostgreSQL (${checks} assertions), no live mail/provider sends`);
} finally {
  globalThis.fetch = originalFetch;
  await app.close();
  await pool.end();
}
