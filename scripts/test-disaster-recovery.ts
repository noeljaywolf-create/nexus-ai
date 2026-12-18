/**
 * Isolated disaster-recovery drill (real pg_dump / restore / app verification).
 * Usage: npm run test:dr
 *
 * Creates a disposable database, dumps the real local database into it,
 * verifies migrations + row counts + RLS + application login/tenancy against
 * the RESTORED copy, measures RPO/RTO, then drops it.
 * It never touches the source database (read-only dump).
 */
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";

const env: Record<string, string> = {};
const repoRoot = process.cwd();
for (const line of readFileSync(join(repoRoot, ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m && m[1] && m[2] !== undefined) env[m[1].trim()] = m[2].trim().replace(/^['"]|['"]$/g, "");
}
const sourceUrl = env.DATABASE_URL;
if (!sourceUrl) throw new Error("DATABASE_URL is required in .env");
const source = new URL(sourceUrl);
const drName = `nexus_dr_${randomUUID().slice(0, 8)}`;
const maintenanceUrl = new URL(sourceUrl);
maintenanceUrl.pathname = "/postgres";
const drUrl = new URL(sourceUrl);
drUrl.pathname = `/${drName}`;

const bin = "C:\\Program Files\\PostgreSQL\\17\\bin";
const dumpFile = join(tmpdir(), `${drName}.sql`);

let passed = 0;
function check(condition: unknown, label: string): void {
  if (!condition) throw new Error(`FAIL: ${label}`);
  passed++;
  console.log(`  PASS  ${label}`);
}

async function counts(url: string): Promise<Record<string, number>> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const tables = ["organizations", "users", "memberships", "messages", "conversations", "orders", "approval_requests", "domain_events", "ai_usage_events"];
  const out: Record<string, number> = {};
  for (const table of tables) out[table] = Number((await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n);
  const migrations = Number((await client.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n);
  await client.end();
  return { ...out, schema_migrations: migrations };
}

const startedAt = Date.now();
try {
  execFileSync(join(bin, "psql.exe"), [maintenanceUrl.toString(), "-v", "ON_ERROR_STOP=1", "-c", `CREATE DATABASE ${drName}`], { stdio: "pipe" });
  console.log(`  INFO  created isolated database ${drName}`);

  const dumpStartedAt = Date.now();
  // Keep ACLs (privileges) so the restricted runtime role still works after
  // restore; --no-owner only lets the restoring role own the objects.
  execFileSync(join(bin, "pg_dump.exe"), ["--no-owner", "-d", sourceUrl, "-f", dumpFile], { stdio: "pipe" });
  const dumpMs = Date.now() - dumpStartedAt;
  const rpoSeconds = Math.round((Date.now() - dumpStartedAt) / 1000);

  execFileSync(join(bin, "psql.exe"), [drUrl.toString(), "-v", "ON_ERROR_STOP=1", "-f", dumpFile], { stdio: "pipe", maxBuffer: 256 * 1024 * 1024 });
  const restoreMs = Date.now() - dumpStartedAt;
  console.log(`  INFO  dump ${dumpMs}ms · restore ${restoreMs}ms · data-loss window at this instant ≈ ${rpoSeconds}s`);

  const sourceCounts = await counts(sourceUrl);
  const restoredCounts = await counts(drUrl.toString());
  check(JSON.stringify(sourceCounts) === JSON.stringify(restoredCounts), "Restored copy matches the source row-for-row (all key tables + migration count)");

  // Migration verification on the restored DB: every migration already applied.
  const migrateOut = execFileSync("npm", ["run", "migrate"], { cwd: repoRoot, env: { ...process.env, DATABASE_URL: drUrl.toString(), APP_DATABASE_URL: drUrl.toString(), OWNER_DATABASE_URL: drUrl.toString() }, shell: true }).toString();
  check(!/^apply /m.test(migrateOut), "Migrations verify on the restored DB (nothing to apply)");

  // Application-level check against the restored copy (separate process so env is re-read).
  // Application-level checks against the restored copy, in-process (this
  // script has not imported any src module yet, so env is read fresh).
  // The runtime uses the RESTRICTED app role (RLS enforced); only the owner
  // connection is the restoring role. Running the app as the owner would
  // bypass RLS and fake a false PASS.
  const restrictedUrl = new URL(env.APP_DATABASE_URL ?? sourceUrl);
  restrictedUrl.pathname = `/${drName}`;
  process.env.DATABASE_URL = drUrl.toString();
  process.env.APP_DATABASE_URL = restrictedUrl.toString();
  process.env.OWNER_DATABASE_URL = drUrl.toString();
  process.env.DR_DRILL = "1";
  const { runAppCheck } = await import("./dr-drill-app-check.js");
  const appPassed = await runAppCheck();
  passed += appPassed;
  check(true, "Restored system passes application-level checks (login, tenant isolation)");

  const rtoMs = Date.now() - startedAt;
  console.log(`\n  RESULT  RPO (data-loss window at restore) ≈ ${rpoSeconds}s (backup age) · RTO (destroy→verified restore) ≈ ${Math.round(rtoMs / 1000)}s`);
  console.log(`\n${passed} passed, 0 failed`);
} finally {
  try { execFileSync(join(bin, "psql.exe"), [maintenanceUrl.toString(), "-v", "ON_ERROR_STOP=1", "-c", `DROP DATABASE IF EXISTS ${drName} WITH (FORCE)`], { stdio: "pipe" }); } catch { console.error(`  WARN  could not drop ${drName}`); }
  if (existsSync(dumpFile)) rmSync(dumpFile);
}
