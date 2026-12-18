import { randomUUID } from "node:crypto";
import fs from "node:fs";
import pg from "pg";
import { buildApp } from "../src/app.js";

const e: Record<string,string> = {};
for (const l of fs.readFileSync(".env","utf8").split(/\r?\n/)) { const m=l.match(/^([^#=]+)=(.*)$/); if(m) e[m[1].trim()]=m[2].trim().replace(/^['"]|['"]$/g,""); }
const admin = new pg.Client({ connectionString: e.DATABASE_URL }); await admin.connect();
const ORG = "b54dec11-ecc2-45f5-9eaa-4b9d98a47b92";
const app = buildApp(); await app.ready();
const stamp = randomUUID();
const reg = await app.inject({ method:"POST", url:"/api/v1/auth/register", payload:{ organizationName:`Sweep ${stamp}`, fullName:"Sweep", email:`sweep-${stamp}@sweep.test`, password:"TestPassword123!" } });
const b = reg.json() as any;
const tempUser = b.user.id as string;
const tempOrg = b.memberships[0].organizationId as string;
const headers = { authorization:`Bearer ${b.accessToken}`, "x-org-id": ORG };
await admin.query(`INSERT INTO memberships (organization_id,user_id,role,created_at,updated_at) VALUES ($1,$2,'owner',now(),now()) ON CONFLICT DO NOTHING`,[ORG,tempUser]);

const gets = [
  "/api/v1/onboarding/readiness","/api/v1/onboarding/profiles",
  "/api/v1/operations/inbox-counts","/api/v1/operations/command-center","/api/v1/operations/whatsapp-performance","/api/v1/operations/workspace-activity","/api/v1/operations/health","/api/v1/operations/attention","/api/v1/operations/exceptions",
  "/api/v1/optimization/report","/api/v1/orders","/api/v1/approvals","/api/v1/assets",
  "/api/v1/ads/configuration","/api/v1/ads/integrations","/api/v1/ads/accounts","/api/v1/ads/plans","/api/v1/ads/meta/accounts","/api/v1/ads/meta/report","/api/v1/ads/google/ga4/properties","/api/v1/ads/google/search-console/sites","/api/v1/ads/google/search-console/report","/api/v1/ads/google/ads/accounts","/api/v1/ads/google/ads/reporting-status","/api/v1/ads/google/bigquery/status",
  "/api/v1/analytics/ga4","/api/v1/analytics/search-console",
  "/api/v1/ai/config","/api/v1/ai/capabilities","/api/v1/ai/provider-catalogue","/api/v1/ai/usage","/api/v1/ai/local-availability",
  "/api/v1/customers","/api/v1/contacts","/api/v1/content","/api/v1/conversations","/api/v1/campaigns","/api/v1/campaigns/overview","/api/v1/inventory","/api/v1/intelligence/items","/api/v1/sales/opportunities","/api/v1/sales/quotes",
  "/api/v1/website/inspections","/api/v1/whatsapp/controls","/api/v1/whatsapp/delivery-mode","/api/v1/whatsapp/setup","/api/v1/whatsapp/accounts","/api/v1/whatsapp/health","/api/v1/whatsapp/reply-templates","/api/v1/whatsapp/templates",
  "/api/v1/members","/api/v1/events","/api/v1/learning/feedback","/api/v1/learning/knowledge","/api/v1/channels/accounts","/api/v1/automation/policy",
];
const posts: Array<[string,unknown]> = [
  ["/api/v1/ai/assistant",{question:"How is my business performing?"}],
  ["/api/v1/analytics/ai-summary",{}],
  ["/api/v1/ai/test",{}],
  ["/api/v1/onboarding/simulate",{}],
];
for (const url of gets) {
  try { const r = await app.inject({ method:"GET", url, headers }); console.log(`GET ${url} -> ${r.statusCode}${r.statusCode>=500?" BODY="+r.body.slice(0,300):""}`); }
  catch (err) { console.log(`GET ${url} -> THREW ${(err as Error).message}`); }
}
for (const [url,payload] of posts) {
  try { const r = await app.inject({ method:"POST", url, headers, payload:payload as any }); console.log(`POST ${url} -> ${r.statusCode}${r.statusCode>=500?" BODY="+r.body.slice(0,300):""}`); }
  catch (err) { console.log(`POST ${url} -> THREW ${(err as Error).message}`); }
}
await admin.query(`DELETE FROM conversation_assist_snapshots WHERE actor_user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM ai_usage_events WHERE user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM audit_events WHERE actor_user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM sessions WHERE user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM memberships WHERE user_id=$1`,[tempUser]);
await admin.query(`DELETE FROM organizations WHERE id=$1`,[tempOrg]);
await admin.query(`DELETE FROM users WHERE id=$1`,[tempUser]);
await admin.end(); await app.close();
