import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const env: Record<string, string> = {};
for (const line of fs.readFileSync(path.join(process.cwd(), ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m && m[1] && m[2] !== undefined) env[m[1].trim()] = m[2].trim().replace(/^['"]|['"]$/g, "");
}

const client = new pg.Client({ connectionString: env.DATABASE_URL });
await client.connect();
const tables = ["messages", "conversations", "orders", "customers", "tracking_events", "campaign_leads", "approval_requests", "outbound_jobs", "webhook_events", "domain_events"];
for (const table of tables) {
  const idx = await client.query("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = $1 ORDER BY indexname", [table]);
  const size = await client.query("SELECT pg_size_pretty(pg_total_relation_size($1)) AS size", [table]);
  console.log(`\n${table} (${size.rows[0]?.size})`);
  for (const row of idx.rows) console.log(`  ${row.indexname}: ${String(row.indexdef).replace(/^CREATE (UNIQUE )?INDEX [^ ]+ ON public\.[^ ]+ /, "")}`);
}
const seq = await client.query(`SELECT relname, seq_scan, seq_tup_read, idx_scan FROM pg_stat_user_tables WHERE relname = ANY($1::text[]) ORDER BY seq_tup_read DESC`, [tables]);
console.log("\nscan stats (since stats reset):");
for (const r of seq.rows) console.log(`  ${r.relname}: seq_scan=${r.seq_scan} seq_tup_read=${r.seq_tup_read} idx_scan=${r.idx_scan}`);
await client.end();
