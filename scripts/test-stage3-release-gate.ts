import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = process.cwd();
const required = [
  "sql/migrations/0035_google_login_handoffs.sql",
  "docs/STAGING_DEPLOY_RUNBOOK.md",
  "docs/WHATSAPP_LIVE_GATE_CHECKLIST.md",
  "docs/STAGING_SECURITY_OBSERVABILITY.md",
  "docs/STAGING_WHATSAPP_VERIFICATION.md",
];

for (const rel of required) {
  const p = path.join(root, rel);
  assert.ok(existsSync(p), `Missing required Stage 3 artifact: ${rel}`);
}

const migration = readFileSync(path.join(root, "sql/migrations/0035_google_login_handoffs.sql"), "utf8");
assert.match(migration, /google_login_handoffs/i);
assert.match(migration, /0035_google_login_handoffs/);

const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
for (const script of ["build", "test:unit", "test:security-offline"]) {
  assert.ok(pkg.scripts?.[script], `Missing package script: ${script}`);
}

// Offline gate: run the fast security suite. Full build/unit are run separately in CI/release.
const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const offline = spawnSync(npmCmd, ["run", "test:security-offline"], {
  cwd: root,
  stdio: "inherit",
  env: process.env,
  shell: process.platform === "win32",
});
assert.equal(offline.status, 0, `test:security-offline failed (status=${offline.status}, signal=${offline.signal ?? "none"})`);

console.log("PASS Stage 3 release gate artifacts and offline security checks");
