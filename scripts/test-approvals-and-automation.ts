import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";

assert.equal(env.WHATSAPP_SEND_MODE, "log", "Tests must never send real messages");
assert.equal(env.EMAIL_SEND_MODE, "log", "Tests must never send real emails");

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const orgs: Array<{ orgId: string; userId: string; headers: Record<string, string> }> = [];

function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

async function makeOrg(label: string) {
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      organizationName: `Appr ${label} ${stamp}`,
      fullName: `Appr ${label}`,
      email: `appr-${label}-${stamp}@appr.test`,
      password: "TestPassword123!",
    },
  });
  assert.equal(response.statusCode, 201, response.body);
  const body = response.json();
  const org = { orgId: body.memberships[0].organizationId as string, userId: body.user.id as string, headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId as string } };
  orgs.push(org);
  return org;
}

try {
  await app.ready();
  const a = await makeOrg("a");

  // Second user (admin in org a) — separation of duties: requester cannot self-approve.
  const approverReg = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Appr approver ${stamp}`, fullName: "Approver", email: `appr-approver-${stamp}@appr.test`, password: "TestPassword123!" } });
  assert.equal(approverReg.statusCode, 201, approverReg.body);
  const approverBody = approverReg.json();
  const approverId = approverBody.user.id as string;
  orgs.push({ orgId: approverBody.memberships[0].organizationId as string, userId: approverId, headers: { authorization: `Bearer ${approverBody.accessToken}`, "x-org-id": approverBody.memberships[0].organizationId as string } });
  await admin.query("INSERT INTO memberships (organization_id, user_id, role) VALUES ($1,$2,'admin')", [a.orgId, approverId]);
  const approverLogin = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: `appr-approver-${stamp}@appr.test`, password: "TestPassword123!" } });
  assert.equal(approverLogin.statusCode, 200, approverLogin.body);
  const approverHeaders = { authorization: `Bearer ${approverLogin.json().accessToken}`, "x-org-id": a.orgId };

  // Policy defaults & evaluation
  const evalAds = await app.inject({ method: "POST", url: "/api/v1/automation/evaluate", headers: a.headers, payload: { actionType: "ads.create", spendCents: 5000, title: "Launch ad" } });
  assert.equal(evalAds.statusCode, 200, evalAds.body);
  check(evalAds.json().evaluation.decision === "require_approval", "Ad creation requires approval by default");

  const evalReply = await app.inject({ method: "POST", url: "/api/v1/automation/evaluate", headers: a.headers, payload: { actionType: "conversation.reply", riskLevel: "low" } });
  check(evalReply.json().evaluation.decision === "allow", "Low-risk conversation reply allowed by default");

  // Content: create -> publish requires approval -> approve & execute
  const content = await app.inject({ method: "POST", url: "/api/v1/content", headers: a.headers, payload: { channel: "facebook", title: "Promo", body: "Hello world" } });
  assert.equal(content.statusCode, 201, content.body);
  const contentId = content.json().item.id as string;

  const pub = await app.inject({ method: "POST", url: `/api/v1/content/${contentId}/publish`, headers: a.headers, payload: { mode: "publish_now" } });
  assert.equal(pub.statusCode, 200, pub.body);
  check(pub.json().executed === false && pub.json().approval?.status === "pending", "Publishing content creates pending approval by default");
  const approvalId = pub.json().approval.id as string;

  // Separation of duties applies to non-owner requesters: an admin who
  // requested an action cannot decide it themselves.
  const approverContent = await app.inject({ method: "POST", url: "/api/v1/content", headers: approverHeaders, payload: { channel: "facebook", title: "Admin promo", body: "Admin content" } });
  assert.equal(approverContent.statusCode, 201, approverContent.body);
  const approverPub = await app.inject({ method: "POST", url: `/api/v1/content/${approverContent.json().item.id}/publish`, headers: approverHeaders, payload: { mode: "publish_now" } });
  assert.equal(approverPub.statusCode, 200, approverPub.body);
  const approverApprovalId = approverPub.json().approval.id as string;
  const adminSelfApprove = await app.inject({ method: "POST", url: `/api/v1/approvals/${approverApprovalId}/approve`, headers: approverHeaders, payload: { reason: "Self approve" } });
  check(adminSelfApprove.statusCode === 403, "Non-owner requester cannot self-approve (separation of duties)");
  const ownerDecidesAdmin = await app.inject({ method: "POST", url: `/api/v1/approvals/${approverApprovalId}/reject`, headers: a.headers, payload: { reason: "Owner decides admin request" } });
  assert.equal(ownerDecidesAdmin.statusCode, 200, ownerDecidesAdmin.body);
  check(ownerDecidesAdmin.json().request.status === "rejected", "Owner can decide another member's request");

  // The workspace owner MAY decide their own request (sole-owner workspaces
  // would otherwise deadlock); the decision is audited as self-approval.
  const approved = await app.inject({ method: "POST", url: `/api/v1/approvals/${approvalId}/approve`, headers: a.headers, payload: { reason: "Owner self approve" } });
  assert.equal(approved.statusCode, 200, approved.body);
  check(approved.json().request.status === "executed", "Approving executes gated content publish (scaffold)");
  check(approved.json().result?.item?.status === "recorded", "Approved scaffold publish is recorded, not claimed published");

  // Local drafts cannot claim Meta delivery via historical scaffold actions.
  const plan = await app.inject({ method: "POST", url: "/api/v1/ads/plans", headers: a.headers, payload: { name: "Local Leads", provider: "meta", dailyBudgetCents: 2000 } });
  assert.equal(plan.statusCode, 201, plan.body);
  const planId = plan.json().plan.id as string;
  const action = await app.inject({ method: "POST", url: `/api/v1/ads/plans/${planId}/actions`, headers: a.headers, payload: { action: "launch" } });
  assert.equal(action.statusCode, 400, action.body);
  check(action.body.includes("not connected to Meta"), "Fake ad launch is blocked, not approved or marked active");
  const stillDraft = await app.inject({ method: "GET", url: "/api/v1/ads/plans", headers: a.headers });
  check(stillDraft.json().plans.some((p: any) => p.id === planId && p.status === 'draft' && !p.externalCampaignId), "Blocked launch left draft unchanged");

  // Policy can allow auto publish within org rules
  const policy = await app.inject({ method: "PUT", url: "/api/v1/automation/policy", headers: a.headers, payload: { autoPublishContent: true } });
  assert.equal(policy.statusCode, 200, policy.body);
  const content2 = await app.inject({ method: "POST", url: "/api/v1/content", headers: a.headers, payload: { channel: "facebook", title: "Auto", body: "Auto publish" } });
  const pub2 = await app.inject({ method: "POST", url: `/api/v1/content/${content2.json().item.id}/publish`, headers: a.headers, payload: { mode: "publish_now" } });
  check(pub2.json().executed === true && pub2.json().item.status === "recorded", "Policy can auto-allow content publishing (recorded scaffold)");

  // Channels/accounts scaffold
  const ch = await app.inject({ method: "POST", url: "/api/v1/channels/accounts", headers: a.headers, payload: { channel: "messenger", externalId: "page_123", name: "FB Page" } });
  assert.equal(ch.statusCode, 201, ch.body);
  const chList = await app.inject({ method: "GET", url: "/api/v1/channels/accounts", headers: a.headers });
  check(chList.json().accounts.some((x: any) => x.channel === "messenger" && x.externalId === "page_123"), "Channel accounts can be registered (unified Meta scaffold)");

  // Optimization report
  const opt = await app.inject({ method: "GET", url: "/api/v1/optimization/report", headers: a.headers });
  assert.equal(opt.statusCode, 200, opt.body);
  check(opt.json().report && typeof opt.json().report.summary.pendingApprovals === "number", "Optimization report returns closed-loop summary/recommendations");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  const ids = orgs.map((o) => o.orgId);
  const users = orgs.map((o) => o.userId);
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [ids, users]);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [users]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [ids]);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [users]);
  await app.close();
  await pool.end();
  await admin.end();
}
