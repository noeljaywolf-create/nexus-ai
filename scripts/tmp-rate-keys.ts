import fs from "node:fs";
import pg from "pg";
const e: Record<string,string> = {};
for (const l of fs.readFileSync(".env","utf8").split(/\r?\n/)) { const m=l.match(/^([^#=]+)=(.*)$/); if(m) e[m[1].trim()]=m[2].trim().replace(/^['"]|['"]$/g,""); }
const c = new pg.Client({ connectionString: e.DATABASE_URL }); await c.connect();
const r = await c.query("SELECT bucket_key, request_count, window_start FROM rate_limit_buckets ORDER BY window_start DESC LIMIT 20");
console.log(r.rows);
await c.end();
