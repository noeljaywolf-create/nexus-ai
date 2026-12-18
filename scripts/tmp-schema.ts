import fs from "node:fs";
import pg from "pg";
const e: Record<string,string> = {};
for (const l of fs.readFileSync(".env","utf8").split(/\r?\n/)) { const m=l.match(/^([^#=]+)=(.*)$/); if(m) e[m[1].trim()]=m[2].trim().replace(/^['"]|['"]$/g,""); }
const c = new pg.Client({ connectionString: e.DATABASE_URL }); await c.connect();
for (const t of ["memberships","sessions","conversation_assist_snapshots","ai_usage_events"]) {
  const r = await c.query(`SELECT column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_name=$1 ORDER BY ordinal_position`,[t]);
  console.log("\n"+t);
  console.log(r.rows.map((x:any)=>`${x.column_name}:${x.data_type}${x.is_nullable==="NO"?"!":""}`).join(", "));
}
await c.end();
