import { randomUUID } from "node:crypto";
import fs from "node:fs";
import pg from "pg";

const e: Record<string,string> = {};
for (const l of fs.readFileSync(".env","utf8").split(/\r?\n/)) { const m=l.match(/^([^#=]+)=(.*)$/); if(m) e[m[1].trim()]=m[2].trim().replace(/^['"]|['"]$/g,""); }
const admin = new pg.Client({ connectionString: e.DATABASE_URL }); await admin.connect();
const BASE = "http://127.0.0.1:3002/api/v1";
const ORG = "b54dec11-ecc2-45f5-9eaa-4b9d98a47b92";
const stamp = randomUUID();
const reg = await fetch(`${BASE}/auth/register`, { method:"POST", headers:{"content-type":"application/json"}, body: JSON.stringify({ organizationName:`Runtime ${stamp}`, fullName:"Runtime", email:`runtime-${stamp}@runtime.test`, password:"TestPassword123!" }) });
const b = await reg.json() as any;
const org = b.memberships[0].organizationId as string;
const user = b.user.id as string;
await admin.query(`INSERT INTO memberships (organization_id,user_id,role,created_at,updated_at) VALUES ($1,$2,'owner',now(),now()) ON CONFLICT DO NOTHING`,[ORG,user]);
const headers = { authorization:`Bearer ${b.accessToken}`, "x-org-id":ORG };
for (const url of ["/ads/configuration","/ads/meta/accounts","/ads/google/ga4/properties","/conversations/9e4afb71-84ec-468f-ac56-79a030364de2/assist"]) {
  const r = await fetch(`${BASE}${url}`, { headers });
  const text = await r.text();
  console.log(`GET ${url} -> ${r.statusCode ?? r.status} ${r.status===200 ? '' : text.slice(0,180)}`);
}
await admin.query(`DELETE FROM conversation_assist_snapshots WHERE actor_user_id=$1`,[user]);
await admin.query(`DELETE FROM ai_usage_events WHERE user_id=$1`,[user]);
await admin.query(`DELETE FROM audit_events WHERE actor_user_id=$1`,[user]);
await admin.query(`DELETE FROM sessions WHERE user_id=$1`,[user]);
await admin.query(`DELETE FROM memberships WHERE user_id=$1`,[user]);
await admin.query(`DELETE FROM organizations WHERE id=$1`,[org]);
await admin.query(`DELETE FROM users WHERE id=$1`,[user]);
await admin.end();
