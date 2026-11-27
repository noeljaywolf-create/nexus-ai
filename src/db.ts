import pg from "pg";
import { appDatabaseUrl } from "./config/env.js";

const { Pool } = pg;

export type DbClient = pg.Pool | pg.PoolClient;

/**
 * Application pool.
 *
 * In production this MUST point at the restricted `nexus_app` role
 * (APP_DATABASE_URL), because the table owner bypasses Row-Level Security.
 * Locally we fall back to DATABASE_URL with a loud warning.
 */
if (!process.env.APP_DATABASE_URL) {
  console.warn(
    "[db] APP_DATABASE_URL is not set — falling back to DATABASE_URL. " +
      "Row-Level Security will NOT be enforced if that role owns the tables.",
  );
}

export const pool = new Pool({
  connectionString: appDatabaseUrl,
  max: 10,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30_000,
});

/** Pre-tenant identity operations must also commit atomically. */
export async function withTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    const committed = await client.query("COMMIT");
    if (committed.command === "ROLLBACK") {
      throw new Error("Transaction was aborted before commit; rolled back");
    }
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

pool.on("error", (error) => {
  console.error("Unexpected database pool error:", error);
});

/**
 * Runs `fn` inside a transaction with tenant context set for RLS.
 *
 * set_config(..., is_local=true) scopes the setting to the current
 * transaction only, so it never leaks to the next request that
 * reuses this pooled connection.
 *
 * IMPORTANT: after COMMIT, PostgreSQL leaves the custom GUC defined
 * but EMPTY (""), not NULL. A later query outside a tenant transaction
 * would then see `current_setting('app.current_org_id', true) = ''`.
 * That is harmless for the RLS policies (they use NULLIF), but we
 * reset it explicitly anyway so a connection is never left carrying
 * stale tenant context.
 */
export async function withTenantTransaction<T>(
  organizationId: string,
  userId: string | null,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [
      organizationId,
    ]);
    // System flows (webhooks, API keys) have no user; only set it when present.
    if (userId !== null) {
      await client.query("SELECT set_config('app.current_user_id', $1, true)", [
        userId,
      ]);
    }
    const result = await fn(client);
    const committed = await client.query("COMMIT");
    if (committed.command === "ROLLBACK") {
      throw new Error("Transaction was aborted before commit; rolled back");
    }
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    // Clear tenant context on the session before returning the connection
    // to the pool, so a later request can never inherit a stale tenant id.
    //
    // Note: RESET clears the VALUE but PostgreSQL keeps the custom GUC
    // placeholder, so current_setting('app.current_org_id', true) then
    // returns '' (empty string) rather than NULL. That is exactly why the
    // RLS policies use NULLIF(current_setting(...), '')::uuid — an empty
    // context must mean "no tenant", not a cast error.
    try {
      await client.query("RESET app.current_org_id; RESET app.current_user_id;");
    } catch {
      // A broken connection is discarded by the pool anyway.
    }
    client.release();
  }
}
