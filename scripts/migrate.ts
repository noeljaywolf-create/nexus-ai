/**
 * Migration runner.
 * Usage: npm run migrate
 *
 * Reads sql/migrations/*.sql in filename order, runs each unapplied
 * migration inside a transaction, and records it in schema_migrations.
 * Uses DATABASE_URL (the owner role), NOT APP_DATABASE_URL.
 *
 * Safety: advisory lock prevents concurrent runners; checksums detect
 * mutation of applied migrations; transaction-control keywords are rejected
 * because the runner owns BEGIN/COMMIT.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing — check your .env file.");
}

const LOCK_TIMEOUT_MS = Math.max(1000, Number(process.env.MIGRATE_LOCK_TIMEOUT_MS ?? "30000"));
const MIGRATION_LOCK_ID = 7_041_260_01; // stable app-specific advisory lock key

// Known historical gaps where a migration was applied/effective but did not
// insert its own schema_migrations row. The runner records them only when the
// verification query proves the migration effect is present.
const KNOWN_UNRECORDED_MIGRATIONS: Record<string, { verifySql: string; verifyField: string }> = {
  "0025_ai_capability_configs": {
    verifySql: "SELECT to_regclass('public.ai_capability_configs') IS NOT NULL AS ok",
    verifyField: "ok",
  },
};

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 10_000,
});

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n\r]*/g, " ");
}

export function stripDollarQuoted(sql: string): string {
  let out = "";
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      // Skip single-quoted strings so $$ inside them doesn't fake a dollar quote.
      out += ch;
      i++;
      for (; i < sql.length; i++) {
        out += sql[i];
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i++;
          out += sql[i];
          continue;
        }
        if (sql[i] === "'") break;
      }
      continue;
    }
    if (ch !== "$") {
      out += ch;
      continue;
    }
    const rest = sql.slice(i);
    const m = rest.match(/^\$([A-Za-z_][A-Za-z0-9_]*)?\$/);
    if (!m) {
      out += ch;
      continue;
    }
    const tag = m[0];
    const closeIdx = sql.indexOf(tag, i + tag.length);
    if (closeIdx === -1) {
      // Unclosed dollar quote: leave as-is so we don't hide keywords.
      out += ch;
      continue;
    }
    out += " ";
    i = closeIdx + tag.length - 1;
  }
  return out;
}

export function assertMigrationSqlSafe(id: string, sql: string): void {
  const stripped = stripDollarQuoted(stripSqlComments(sql));
  // BEGIN/COMMIT/ROLLBACK/START TRANSACTION/END TRANSACTION break runner-owned transactions.
  // SAVEPOINT/RELEASE are allowed inside a transaction.
  // Dollar-quoted bodies (DO $$ ... $$, functions, etc.) are masked before scanning
  // so PL/pgSQL BEGIN/END inside them does not trigger a false positive.
  const forbidden = /\b(BEGIN|COMMIT|ROLLBACK|START\s+TRANSACTION|END\s+TRANSACTION)\b/i;
  if (forbidden.test(stripped)) {
    throw new Error(
      `Migration ${id} contains transaction-control keywords; runner owns BEGIN/COMMIT`,
    );
  }
}

async function ensureMigrationsTable(client: pg.PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await client.query(
    `ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS checksum text`,
  );
}

async function reconcileKnownUnrecorded(client: pg.PoolClient): Promise<void> {
  for (const [id, spec] of Object.entries(KNOWN_UNRECORDED_MIGRATIONS)) {
    const existing = await client.query("SELECT 1 FROM schema_migrations WHERE id = $1", [id]);
    if (existing.rowCount && existing.rowCount > 0) continue;
    const verified = await client.query(spec.verifySql);
    if (verified.rows[0]?.[spec.verifyField] === true) {
      console.warn(`record ${id} (effect present, missing schema_migrations row)`);
      await client.query(
        `INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
        [id, null],
      );
    }
  }
}

async function migrate(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`SET lock_timeout = '${LOCK_TIMEOUT_MS}ms'`);
    await client.query(`SET statement_timeout = '0'`);
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    await ensureMigrationsTable(client);
    await reconcileKnownUnrecorded(client);

    const dir = path.resolve("sql/migrations");
    const files = (await readdir(dir))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const id = file.replace(/\.sql$/, "");
      const sql = (await readFile(path.join(dir, file), "utf8")).replace(/^\uFEFF/, "");
      const checksum = sha256(sql);

      const { rows } = await client.query(
        "SELECT checksum FROM schema_migrations WHERE id = $1",
        [id],
      );
      if (rows.length > 0) {
        const stored = rows[0].checksum as string | null;
        if (stored && stored !== checksum) {
          throw new Error(
            `Migration ${id} checksum mismatch; applied migrations are immutable. ` +
              `Create a new forward migration instead of editing ${file}.`,
          );
        }
        if (!stored) {
          await client.query("UPDATE schema_migrations SET checksum = $2 WHERE id = $1 AND checksum IS NULL", [
            id,
            checksum,
          ]);
          console.log(`backfill-checksum ${id}`);
        } else {
          console.log(`skip  ${id} (already applied)`);
        }
        continue;
      }

      assertMigrationSqlSafe(id, sql);
      console.log(`apply ${id} ...`);
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query(
          `INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)
           ON CONFLICT (id) DO UPDATE SET checksum = COALESCE(schema_migrations.checksum, EXCLUDED.checksum)`,
          [id, checksum],
        );
        await client.query("COMMIT");
        console.log(`ok    ${id}`);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw new Error(`Migration ${id} failed: ${(error as Error).message}`);
      }
    }

    console.log("Migrations complete.");
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]).catch(() => undefined);
    client.release();
    await pool.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  migrate().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
