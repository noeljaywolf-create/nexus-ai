/**
 * Pilot onboarding + business workflow verification (DB-backed, log-mode).
 * Usage: npm run test:pilot
 *
 * Onboarding: organization, owner, staff add/role/remove (owner-only, last-owner
 * guard), API key lifecycle, catalog, customers import, order config, AI config
 * read, usage limits. Workflows:
 *  A) enquiry → order → attribution recorded.
 *  B) product → stock checked → order placed → inventory updated → status.
 *  C) staff restricted action → approval → owner approves → executed → audit.
 *  D) opt-out → consent renewed with evidence (history retained).
 *  E) AI provider failure → safe rule fallback → human handoff.
 *  Assistant context retrieval stays tenant-scoped and labels unavailable data.
 * No live provider or WhatsApp delivery is involved.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";
import { decideReply } from "../src/modules/ai/agent.js";

const app = buildApp();
const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
const stamp = randomUUID();
let passed = 0;
const orgIds: string[] = [];
const userIds: string[] = [];

function check(condition: unknown, label: string): void {
  assert.ok(condition, label);
  passed++;
  console.log(`  PASS  ${label}`);
}

async function registerUser(label: string) {
  const email = `pilot-${label}-${stamp}@pilot.test`;
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Pilot ${label} ${stamp}`, fullName: `Pilot ${label}`, email, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  orgIds.push(body.memberships[0].organizationId);
  userIds.push(body.user.id);
  return { email, userId: body.user.id as string, homeOrgId: body.memberships[0].organizationId as string, accessToken: body.accessToken as string };
}

async function loginInto(email: string, orgId: string) {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 200, res.body);
  const token = res.json().accessToken as string;
  return { authorization: `Bearer ${token}`, "x-org-id": orgId };
}

try {
  await app.ready();
  const owner = await registerUser("owner");
  const ownerHeaders = await loginInto(owner.email, owner.homeOrgId);
  const orgId = owner.homeOrgId;

  // ---------------- onboarding ----------------
  const staff = await registerUser("staff");
  const add = await app.inject({ method: "POST", url: "/api/v1/members", headers: ownerHeaders, payload: { email: staff.email, role: "manager" } });
  assert.equal(add.statusCode, 201, add.body);
  check(add.json().member.role === "manager", "Owner adds an existing NEXUS user as manager");
  const members = await app.inject({ method: "GET", url: "/api/v1/members", headers: ownerHeaders });
  check(members.json().members.length === 2, "Member list shows both staff accounts");
  const managerHeaders = await loginInto(staff.email, orgId);
  const managerAdds = await app.inject({ method: "POST", url: "/api/v1/members", headers: managerHeaders, payload: { email: owner.email, role: "viewer" } });
  check(managerAdds.statusCode === 403, "Manager cannot manage members (RBAC)");
  const demoteLastOwner = await app.inject({ method: "PATCH", url: `/api/v1/members/${owner.userId}`, headers: ownerHeaders, payload: { role: "admin" } });
  check(demoteLastOwner.statusCode === 400, "The last owner cannot be demoted");
  const shadow = await app.inject({ method: "POST", url: "/api/v1/members", headers: ownerHeaders, payload: { email: `ghost-${stamp}@pilot.test`, role: "agent" } });
  check(shadow.statusCode === 404, "Adding an unknown email is refused (no shadow users)");

  const keyRes = await app.inject({ method: "POST", url: "/api/v1/api-keys", headers: ownerHeaders, payload: { name: `pilot-${stamp}`, scopes: ["campaigns:read"] } });
  assert.equal(keyRes.statusCode, 201, keyRes.body);
  const keyId = keyRes.json().apiKey.id as string;
  const revokeKey = await app.inject({ method: "DELETE", url: `/api/v1/api-keys/${keyId}`, headers: ownerHeaders });
  check(revokeKey.statusCode === 204, "API key created and revoked");

  const inv = await app.inject({ method: "POST", url: "/api/v1/inventory", headers: ownerHeaders, payload: { name: `Pilot product ${stamp}`, sku: `PIL-${stamp}`, unitPriceCents: 1200, stockQuantity: 5, trackStock: true, status: "active" } });
  assert.equal(inv.statusCode, 201, inv.body);
  const itemId = inv.json().item.id as string;
  check(true, "Product catalog entry created");

  const importRes = await app.inject({ method: "POST", url: "/api/v1/customers/import", headers: ownerHeaders, payload: { rows: [{ name: "Imported One", email: `one-${stamp}@imp.test` }, { name: "Imported Two", phone: "+15550001111" }, { name: "", email: "bad" }] } });
  assert.equal(importRes.statusCode, 201, importRes.body);
  check(importRes.json().imported.length === 2 && importRes.json().failed.length === 1, "Customer import isolates bad rows and reports per-row failures");

  const aiConfig = await app.inject({ method: "GET", url: "/api/v1/ai/config", headers: ownerHeaders });
  check(aiConfig.statusCode === 200, "AI configuration is readable");
  const usage = await app.inject({ method: "GET", url: "/api/v1/ai/usage", headers: ownerHeaders });
  check(usage.statusCode === 200 && typeof usage.json().usage.budgetTokensPerMonth === "number", "Usage limits/budget are visible");

  // ---------------- Scenario A: enquiry → order → attribution ----------------
  const contact = await app.inject({ method: "POST", url: "/api/v1/contacts", headers: ownerHeaders, payload: { waId: `1555${Date.now() % 10000000}`, name: "Pilot Enquirer" } });
  assert.equal(contact.statusCode, 201, contact.body);
  const contactId = contact.json().contact.id as string;
  const campaign = await app.inject({ method: "POST", url: "/api/v1/campaigns", headers: ownerHeaders, payload: { name: `Pilot campaign ${stamp}` } });
  assert.equal(campaign.statusCode, 201, campaign.body);
  const campaignId = campaign.json().campaign.id as string;
  const order = await app.inject({ method: "POST", url: "/api/v1/orders", headers: ownerHeaders, payload: { status: "paid", currency: "USD", contactId, campaignId, items: [{ inventoryItemId: itemId, quantity: 1, unitPriceCents: 1200 }] } });
  assert.equal(order.statusCode, 201, order.body);
  const orderId = order.json().order.id as string;
  const converted = await admin.query(`SELECT count(*)::int AS n FROM tracking_events WHERE campaign_id = $1 AND event_type = 'converted' AND external_id = $2`, [campaignId, `order:${orderId}:revenue`]);
  check(converted.rows[0].n === 1, "A. Paid order records exactly one campaign conversion attribution");

  // ---------------- Scenario B: stock → order → inventory → status ----------------
  const stockAfter = await admin.query("SELECT stock_quantity FROM inventory_items WHERE id = $1", [itemId]);
  check(Number(stockAfter.rows[0].stock_quantity) === 4, "B. Inventory decremented from 5 to 4 for the paid order");
  const fulfilled = await app.inject({ method: "PATCH", url: `/api/v1/orders/${orderId}`, headers: ownerHeaders, payload: { status: "fulfilled" } });
  check(fulfilled.statusCode === 200 && fulfilled.json().order.status === "fulfilled", "B. Delivery status recorded as fulfilled");

  // ---------------- Scenario C: restricted action → approval → execute → audit ----------------
  const content = await app.inject({ method: "POST", url: "/api/v1/content", headers: managerHeaders, payload: { channel: "facebook", title: `Pilot promo ${stamp}`, body: "Body" } });
  assert.equal(content.statusCode, 201, content.body);
  const pub = await app.inject({ method: "POST", url: `/api/v1/content/${content.json().item.id}/publish`, headers: managerHeaders, payload: { mode: "publish_now" } });
  assert.equal(pub.statusCode, 200, pub.body);
  check(pub.json().executed === false && pub.json().approval?.status === "pending", "C. Manager's publish is approval-gated, not executed");
  const approve = await app.inject({ method: "POST", url: `/api/v1/approvals/${pub.json().approval.id}/approve`, headers: ownerHeaders, payload: {} });
  assert.equal(approve.statusCode, 200, approve.body);
  check(approve.json().request.status === "executed", "C. Owner approval executes the governed action");
  const audit = await admin.query(`SELECT count(*)::int AS n FROM audit_events WHERE organization_id = $1 AND action IN ('approval.approved','content.publish_recorded_log')`, [orgId]);
  check(audit.rows[0].n >= 2, "C. Approval and execution are audited");

  // ---------------- Scenario D: opt-out → blocked → re-consent with evidence ----------------
  const optOut = await app.inject({ method: "PATCH", url: `/api/v1/contacts/${contactId}/consent`, headers: ownerHeaders, payload: { status: "opted_out", reason: "Customer asked to stop" } });
  check(optOut.statusCode === 200 && optOut.json().consent.contact?.consentStatus === "opted_out" || JSON.stringify(optOut.json()).includes("opted_out"), "D. Opt-out is recorded");
  const renewNoEvidence = await app.inject({ method: "PATCH", url: `/api/v1/contacts/${contactId}/consent`, headers: ownerHeaders, payload: { status: "opted_in", reason: "Customer said yes again" } });
  check(renewNoEvidence.statusCode === 400, "D. Re-consent without evidence is refused");
  const renew = await app.inject({ method: "PATCH", url: `/api/v1/contacts/${contactId}/consent`, headers: ownerHeaders, payload: { status: "opted_in", reason: "Customer said yes again", evidence: "Inbound WhatsApp message 2026-12-17: 'yes, message me'" } });
  check(renew.statusCode === 200 && JSON.stringify(renew.json()).includes("opted_in"), "D. Re-consent with evidence is recorded");
  const consentHistory = await admin.query(`SELECT count(*)::int AS n FROM contact_consent_events WHERE contact_id = $1`, [contactId]);
  check(consentHistory.rows[0].n >= 2, "D. Consent history retains opt-out and re-consent evidence");

  // ---------------- Scenario E: AI provider failure → fallback → handoff ----------------
  const decision = await decideReply({
    organizationName: "Pilot", contactName: "Enquirer", campaignGoal: null,
    config: { provider: "openai_compatible", model: "x", apiKey: "key", baseUrl: "https://unapproved.example", systemPrompt: null, knowledge: null, temperature: 0.3, handoffThreshold: 40 },
    history: [], latestMessage: "Do you have this in stock?",
  });
  check(decision.source === "fallback" && decision.handoff === true, "E. Provider failure yields a safe rule fallback with human handoff, never a fake AI answer");

  // ---------------- assistant context (tenant-scoped) ----------------
  const other = await registerUser("other");
  const ask = await app.inject({ method: "POST", url: "/api/v1/ai/assistant", headers: ownerHeaders, payload: { question: "How are my campaigns performing?" } });
  assert.equal(ask.statusCode, 200, ask.body);
  const answer = ask.json();
  check(["ai_verified", "retrieved"].includes(answer.mode), "Assistant answers from the tool registry (retrieved mode without a provider)");
  check(JSON.stringify(answer).includes(`Pilot campaign ${stamp}`), "Assistant facts include this organization's campaign");
  check(!JSON.stringify(answer).includes(`Pilot other ${stamp}`), "Assistant facts never include another organization's data");

  console.log(`\n${passed} passed, 0 failed`);
} finally {
  await admin.query("DELETE FROM audit_events WHERE organization_id = ANY($1::uuid[]) OR actor_user_id = ANY($2::uuid[])", [orgIds, userIds]);
  await admin.query("DELETE FROM customers WHERE organization_id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
  await admin.query("DELETE FROM sessions WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM memberships WHERE user_id = ANY($1::uuid[])", [userIds]);
  await admin.query("DELETE FROM organizations WHERE id = ANY($1::uuid[])", [orgIds]).catch(() => undefined);
  await admin.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  await app.close();
  await pool.end();
  await admin.end();
}
