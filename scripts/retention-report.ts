/**
 * Read-only growth report for high-volume tables. Run periodically:
 *   npx tsx scripts/retention-report.ts
 * Nothing is deleted by this script — it sizes the retention decision.
 */
import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
const q = async (label: string, sql: string) => {
  try { const r = await pool.query(sql); console.log(label, JSON.stringify(r.rows)); }
  catch (e) { console.log(label, "ERR", (e as Error).message); }
};
await q("ai_usage_events by month:", `SELECT to_char(created_at,'YYYY-MM') AS month, count(*)::int AS n FROM ai_usage_events GROUP BY 1 ORDER BY 1 DESC LIMIT 6`);
await q("audit_events total/oldest:", `SELECT count(*)::int AS n, min(created_at) AS oldest FROM audit_events`);
await q("sessions expired retained:", `SELECT count(*)::int AS n FROM sessions WHERE expires_at < now()`);
await q("webhook_events by status:", `SELECT status, count(*)::int AS n FROM webhook_events GROUP BY status ORDER BY status`);
await q("rate_limit_buckets rows:", `SELECT count(*)::int AS n, min(window_start) AS oldest_window FROM rate_limit_buckets`);
await q("messages total:", `SELECT count(*)::int AS n, min(created_at) AS oldest FROM messages`);
await pool.end();
