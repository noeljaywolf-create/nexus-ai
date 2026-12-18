import { randomUUID } from "node:crypto";
import fs from "node:fs";
import pg from "pg";
import { buildApp } from "../src/app.js";

const e: Record<string,string> = {};
for (const l of fs.readFileSync(".env","utf8").split(/\r?\n/)) { const m=l.match(/^([^#=]+)=(.*)$/); if(m) e[m[1].trim()]=m[2].trim().replace(/^['"]|['"]$/g,""); }
const admin = new pg.Client({ connectionString: e.DATABASE_URL }); await admin.connect();
const ORG = "b54dec11-ecc2-45f5-9eaa-4b9d98a47b92";
const CONV = "9e4afb71-84ec-468f-ac56-79a030364de2";

const app = buildApp(); await app.ready();
const stamp = randomUUID();
const reg = await app.inject({ method:"POST", url:"/api/v1/auth/register", payload:{ organizationName:`Repro ${stamp}`, fullName:"Repro", email:`repro-${stamp}@repro.test`, password:"TestPassword123!" } });
const b = reg.json() as any;
const token = b.accessToken as string;
const tempUser = b.user.id as string;
const tempOrg = b.memberships[0].organizationId as string;
const headers = { authorization:`Bearer ${token}`, "x-org-id": ORG };
await admin.query(`INSERT INTO memberships (organization_id,user_id,role,created_at,updated_at) VALUES ($1,$2,'owner',now(),now()) ON CONFLICT DO NOTHING`,[ORG,tempUser]);

const calls: Array<[string,string,unknown?]> = [
  ["GET", `/api/v1/conversations/${CONV}/assist`],
  ["GET", `/api/v1/conversations/${CONV}/assist/history`],
  ["GET", `/api/v1/conversations/${CONV}`],
  ["GET", "/api/v1/conversations?limit=5"],
  ["POST", "/api/v1/ai/assistant", { question:"How is my business performing?" }],
  ["GET", "/api/v1/ai/config"],
  ["GET", "/api/v1/settings/discovery"],
  ["GET", "/api/v1/analytics/overview"],
  ["GET", "/api/v1/integrations"],
  ["GET", "/api/v1/operations/health"],
];
for (const [method,url,payload] of calls) {
  try {
    const r = await app.inject({ method:method as any, url, headers, payload: payload as any });
    const j = r.json() as any;
    console.log(`${method} ${url} -> ${r.statusCode}${r.statusCode>=500 ? " BODY="+r.body.slice(0,500) : ""}`);
    if (url.endsWith("/assist") && r.statusCode===200) console.log("   assist.provider=",j?.assist?.provider,"fallback=",j?.assist?.fallback,"summaryLen=",String(j?.assist?.summary||"").length);
  } catch (err) { console.log(`${method} ${url} -> THREW ${(err as Error).message}`); }
}

// cleanup
await admin.query(`DELETE FROM conversation_assist_snapshots WHERE actor_user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM ai_usage_events WHERE user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM audit_events WHERE actor_user_id=$1 OR organization_id=$2`,[tempUser,ORG]);
await admin.query(`DELETE FROM sessions WHERE user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM memberships WHERE user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM organizations WHERE id=$1`,[tempOrg]);
await admin.query(`DELETE FROM users WHERE id=$1`,[tempUser]);
await admin.end();
await app.close();
