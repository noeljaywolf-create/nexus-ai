/**
 * Migration runner.
 * Usage: npm run migrate
 *
 * Reads sql/migrations/*.sql in filename order, runs each unapplied
 * migration inside a transaction, and records it in schema_migrations.
 * Uses DATABASE_URL (the owner role), NOT APP_DATABASE_URL.
 */
import "dotenv/config";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing — check your .env file.");
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});

async function migrate(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    const dir = path.resolve("sql/migrations");
    const files = (await readdir(dir))
      .filter((f) => f.endsWith(".sql"))
      .sort();

    for (const file of files) {
      const id = file.replace(/\.sql$/, "");
      const { rows } = await client.query(
        "SELECT 1 FROM schema_migrations WHERE id = $1",
        [id],
      );
      if (rows.length > 0) {
        console.log(`skip  ${id} (already applied)`);
        continue;
      }

      // Windows editors may prefix SQL with a UTF-8 BOM, which PostgreSQL
      // treats as a token rather than SQL whitespace.
      const sql = (await readFile(path.join(dir, file), "utf8")).replace(/^\uFEFF/, "");
      console.log(`apply ${id} ...`);
      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("COMMIT");
        console.log(`ok    ${id}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${id} failed: ${(error as Error).message}`);
      }
    }

    console.log("Migrations complete.");
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
