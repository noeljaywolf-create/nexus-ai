import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log");
assert.equal(env.EMAIL_SEND_MODE, "log");

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const orgs: Array<{ orgId: string; userId: string; headers: Record<string, string> }> = [];

function check(c: unknown, label: string) { assert.ok(c, label); passed++; console.log(`  PASS  ${label}`); }

async function makeOrg(label: string) {
  const r = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `BC ${label} ${stamp}`, fullName: `BC ${label}`, email: `bc-${label}-${stamp}@t.test`, password: "TestPassword123!" } });
  assert.equal(r.statusCode, 201, r.body);
  const b = r.json();
  const org = { orgId: b.memberships[0].organizationId as string, userId: b.user.id as string, headers: { authorization: `Bearer ${b.accessToken}`, "x-org-id": b.memberships[0].organizationId as string } };
  orgs.push(org); return org;
}

try {
  await app.ready();
  const a = await makeOrg("a");
  const acct = await app.inject({ method: "POST", url: "/api/v1/whatsapp/accounts", headers: a.headers, payload: { phoneNumberId: `bc-${stamp}`, displayPhone: "+1555", accessToken: "test-token" } });
  assert.equal(acct.statusCode, 201, acct.body);
  const acctId = acct.json().account.id;
  const camp = await app.inject({ method: "POST", url: "/api/v1/campaigns", headers: a.headers, payload: { name: "BCamp", status: "active" } });
  const campaignId = camp.json().campaign.id;
  await admin.query(`INSERT INTO contacts (organization_id, name, wa_id, phone, consent_status, opt_out) VALUES ($1,'C1','15550001','+1','opted_in',false),($1,'C2','15550002','+2','opted_in',false),($1,'C3','15550003','+3','opted_out',false)`, [a.orgId]);

  const dry = await app.inject({ method: "POST", url: `/api/v1/campaigns/${campaignId}/broadcast`, headers: a.headers, payload: { whatsappAccountId: acctId, template: { name: "hello_world", languageCode: "en_US" }, dryRun: true } });
  assert.equal(dry.statusCode, 200, dry.body);
  check(dry.json().dryRun === true && dry.json().preview.recipientCount === 2, "Broadcast dry run previews eligible opted-in recipients");

  const req = await app.inject({ method: "POST", url: `/api/v1/campaigns/${campaignId}/broadcast`, headers: a.headers, payload: { whatsappAccountId: acctId, template: { name: "hello_world", languageCode: "en_US" } } });
  assert.equal(req.statusCode, 200, req.body);
  check(req.json().executed === false && req.json().approval?.actionType === "campaign.broadcast", "Broadcast requires approval by default with preview");

  const approved = await app.inject({ method: "POST", url: `/api/v1/approvals/${req.json().approval.id}/approve`, headers: a.headers, payload: {} });
  assert.equal(approved.statusCode, 200, approved.body);
  check(approved.json().request.status === "executed" && approved.json().result.queued === 2, "Approved broadcast executes and queues eligible recipients");

  const jobs = await admin.query(`SELECT count(*)::int AS n FROM outbound_jobs WHERE organization_id=$1`, [a.orgId]);
  check(Number(jobs.rows[0].n) >= 2, "Broadcast creates outbound jobs for queued messages");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  const ids = orgs.map((o) => o.orgId); const users = orgs.map((o) => o.userId);
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [ids, users]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [ids]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
  await app.close(); await pool.end(); await admin.end();
}