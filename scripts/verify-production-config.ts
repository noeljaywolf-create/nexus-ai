/**
 * Production configuration verification. Usage: npm run verify:config
 *
 * Checks the ACTUAL running configuration (no assumptions):
 *  - database role separation: runtime pool must not be superuser/BYPASSRLS/table owner
 *  - RLS enforcement under the runtime role (no context = no rows)
 *  - TRUST_PROXY, APP_PUBLIC_URL scheme
 *  - browser session cookie flags (HttpOnly/SameSite/Secure)
 *  - CORS allowlist behaviour (allowed vs foreign origin)
 *  - security headers on responses
 * Prints PASS/WARN per item and exits non-zero on a hard failure.
 */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const stamp = randomUUID();
let failures = 0;
function report(ok: boolean | null, label: string, detail = ""): void {
  const tag = ok === null ? "WARN" : ok ? "PASS" : "FAIL";
  if (ok === false) failures++;
  console.log(`  ${tag}  ${label}${detail ? ` — ${detail}` : ""}`);
}

try {
  await app.ready();

  // --- database roles ---
  const roles = await admin.query(`SELECT current_user AS owner`);
  const appRole = await pool.query("SELECT current_user AS role, current_setting('is_superuser') AS superuser");
  const appName = String(appRole.rows[0]?.role ?? "");
  const ownerName = String(roles.rows[0]?.owner ?? "");
  const roleFlags = await admin.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1", [appName]);
  const tableOwner = await admin.query("SELECT tableowner FROM pg_tables WHERE tablename = 'customers'");
  report(appName !== ownerName, "Runtime DB role differs from the owner/migration role", `${appName} vs ${ownerName}`);
  report(roleFlags.rows[0]?.rolsuper !== true && appRole.rows[0]?.superuser !== "on", "Runtime role is not a superuser");
  report(roleFlags.rows[0]?.rolbypassrls !== true, "Runtime role cannot BYPASSRLS");
  report(tableOwner.rows[0]?.tableowner !== appName, "Runtime role does not own tenant tables");

  // --- RLS under the runtime role ---
  const noContext = await pool.query("SELECT count(*)::int AS n FROM customers");
  report(noContext.rows[0]?.n === 0, "Without tenant context the runtime role sees zero customer rows (RLS)");

  // --- proxy / public URL ---
  report(true, "TRUST_PROXY setting", env.TRUST_PROXY);
  const publicUrl = new URL(env.APP_PUBLIC_URL);
  report(publicUrl.protocol === "https:" || ["localhost", "127.0.0.1"].includes(publicUrl.hostname), "APP_PUBLIC_URL is HTTPS (or strictly local)", env.APP_PUBLIC_URL);

  // --- browser cookie flags (real login response) ---
  const reg = await app.inject({ method: "POST", url: "/api/v1/auth/browser/register", headers: { origin: publicUrl.origin }, payload: { organizationName: `Cfg ${stamp}`, fullName: "Cfg User", email: `cfg-${stamp}@cfg.test`, password: "TestPassword123!" } });
  const setCookie = [reg.headers["set-cookie"] ?? ""].flat().join("\n");
  report(/HttpOnly/i.test(setCookie), "Session cookies are HttpOnly");
  report(/SameSite=Lax|SameSite=Strict/i.test(setCookie), "Session cookies set SameSite");
  report(publicUrl.protocol !== "https:" || /Secure/i.test(setCookie), "Session cookies are Secure when the public URL is HTTPS");
  if (reg.statusCode === 201) {
    await admin.query("DELETE FROM sessions WHERE user_id = $1", [reg.json().user.id]);
    await admin.query("DELETE FROM memberships WHERE user_id = $1", [reg.json().user.id]);
    await admin.query("DELETE FROM organizations WHERE id = $1", [reg.json().memberships[0].organizationId]).catch(() => undefined);
    await admin.query("DELETE FROM users WHERE id = $1", [reg.json().user.id]);
  }

  // --- CORS ---
  const allowed = await app.inject({ method: "OPTIONS", url: "/api/v1/customers", headers: { origin: publicUrl.origin, "access-control-request-method": "GET" } });
  report(allowed.headers["access-control-allow-origin"] === publicUrl.origin, "CORS allows the configured public origin");
  const foreign = await app.inject({ method: "OPTIONS", url: "/api/v1/customers", headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
  report(foreign.headers["access-control-allow-origin"] !== "https://evil.example", "CORS refuses a foreign origin");

  // --- security headers ---
  const root = await app.inject({ method: "GET", url: "/" });
  report(root.headers["x-content-type-options"] === "nosniff" && root.headers["x-frame-options"] === "DENY", "Security headers present (nosniff, frame denial)");

  console.log(failures ? `\n${failures} configuration check(s) FAILED` : "\nAll configuration checks passed");
  if (failures) process.exitCode = 1;
} finally {
  await app.close();
  await pool.end();
  await admin.end();
}
