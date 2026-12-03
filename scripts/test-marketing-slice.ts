/**
 * End-to-end tests for the WhatsApp → AI → marketing → third-party slice.
 *
 * Usage (local DB):
 *   $env:DATABASE_URL='postgres://postgres:YOUR_TEST_PASSWORD@localhost:5432/nexus_ai_test'
 *   npm run test:marketing-slice
 *
 * Covers:
 *   - Meta webhook HMAC verification + rejection
 *   - inbound persistence, contact/conversation creation, referral attribution
 *   - AI reply (deterministic fallback), lead qualification, tracking events
 *   - conversation list/messages, human reply, handoff, close
 *   - campaign CRUD + stats
 *   - API keys: create, scoped /track ingestion, idempotency, revocation
 *   - MCP JSON-RPC: initialize, tools/list, tools/call, scope + tenant isolation
 */
import { createHash, createHmac } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { env } from "../src/config/env.js";
import { pool } from "../src/db.js";
import { drainWebhookQueue } from "../src/modules/webhooks/webhook-queue.service.js";
import { drainOutboundQueue } from "../src/modules/whatsapp/outbound.service.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string): void {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}`);
  }
}

function json<T>(response: { body: string }): T {
  return JSON.parse(response.body) as T;
}

const adminPool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 1,
});

const app = buildApp();
await app.ready();

console.log("Marketing / WhatsApp / MCP slice tests\n");

if (env.WHATSAPP_SEND_MODE !== "log") {
  console.error("Refusing to run: WHATSAPP_SEND_MODE must be 'log'.");
  process.exit(1);
}
if (!env.WHATSAPP_APP_SECRET) {
  console.error("Refusing to run: WHATSAPP_APP_SECRET is not set.");
  process.exit(1);
}

const stamp = Date.now();

interface OrgFixture {
  token: string;
  userId: string;
  orgId: string;
  email: string;
}

async function makeOrg(label: string): Promise<OrgFixture> {
  const email = `slice-${label}-${stamp}@slice.test`;
  const response = await app.inject({
    method: "POST",
    url: "/api/v1/auth/register",
    payload: {
      organizationName: `Slice ${label} ${stamp}`,
      fullName: `Slice ${label}`,
      email,
      password: "TestPassword123!",
    },
  });
  const body = json<{
    accessToken: string;
    user: { id: string };
    memberships: { organizationId: string }[];
  }>(response);
  if (!body?.memberships?.[0]) {
    throw new Error(
      `register failed (${response.statusCode}): ${response.body.slice(0, 300)}`,
    );
  }
  return {
    token: body.accessToken,
    userId: body.user.id,
    orgId: body.memberships[0].organizationId,
    email,
  };
}

function authHeaders(org: OrgFixture): Record<string, string> {
  return {
    authorization: `Bearer ${org.token}`,
    "x-org-id": org.orgId,
  };
}

const orgA = await makeOrg("a");
const orgB = await makeOrg("b");

/* ------------------------------------------------------------------ */
/* 1. Campaign + channel setup                                         */
/* ------------------------------------------------------------------ */

const externalRef = `wa-ref-${stamp}`;
const campaignResponse = await app.inject({
  method: "POST",
  url: "/api/v1/campaigns",
  headers: authHeaders(orgA),
  payload: {
    name: `Spring launch ${stamp}`,
    goal: "Book product demos",
    externalRef,
    status: "active",
    budgetCents: 50000,
  },
});
const campaign = json<{ campaign: { id: string } }>(campaignResponse).campaign;
assert(
  campaignResponse.statusCode === 201 && Boolean(campaign?.id),
  "Campaign created",
);

const phoneNumberId = `pn-${stamp}`;
const accountResponse = await app.inject({
  method: "POST",
  url: "/api/v1/whatsapp/accounts",
  headers: authHeaders(orgA),
  payload: {
    phoneNumberId,
    wabaId: `waba-${stamp}`,
    displayPhone: "+15550001111",
    accessToken: "EAAG-test-token-not-real",
  },
});
assert(
  accountResponse.statusCode === 201,
  "WhatsApp account connected",
);

const encryptedTokenRow = await adminPool.query(
  "SELECT access_token_encrypted FROM whatsapp_accounts WHERE phone_number_id = $1",
  [phoneNumberId],
);
const encryptedToken = encryptedTokenRow.rows[0]?.access_token_encrypted as
  | string
  | undefined;
assert(
  Boolean(
    encryptedToken?.startsWith("v1:") &&
      !encryptedToken.includes("EAAG-test-token-not-real"),
  ),
  "WhatsApp access token is encrypted at rest (no plaintext)",
);

const aiConfigResponse = await app.inject({
  method: "PUT",
  url: "/api/v1/ai/config",
  headers: authHeaders(orgA),
   payload: { enabled: true, autoReply: false, provider: "fallback" },
});
assert(
  aiConfigResponse.statusCode === 200 &&
    json<{ config: { hasApiKey: boolean } }>(aiConfigResponse).config
      .hasApiKey === false,
  "AI config saved and secret-free",
);

/* ------------------------------------------------------------------ */
/* 2. Inbound webhook: signature, persistence, attribution, AI reply   */
/* ------------------------------------------------------------------ */

const waId = "15551234567";
const providerMessageId = `wamid.${stamp}`;
const webhookBody = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: `waba-${stamp}`,
      changes: [
        {
          field: "messages",
          value: {
            metadata: {
              phone_number_id: phoneNumberId,
              display_phone_number: "+15550001111",
            },
            contacts: [
              { wa_id: waId, profile: { name: "Ada Lead" } },
            ],
            messages: [
              {
                from: waId,
                id: providerMessageId,
                timestamp: String(Math.floor(Date.now() / 1000)),
                type: "text",
                text: { body: "Hi, I want pricing for your plan" },
                referral: {
                  source_id: externalRef,
                  source_url: `https://ads.example/${stamp}`,
                  headline: "Spring launch",
                },
              },
            ],
          },
        },
      ],
    },
  ],
};
const rawWebhook = JSON.stringify(webhookBody);
const goodSignature = `sha256=${createHmac("sha256", env.WHATSAPP_APP_SECRET!)
  .update(rawWebhook)
  .digest("hex")}`;

const badSignatureResponse = await app.inject({
  method: "POST",
  url: "/webhooks/whatsapp",
  headers: {
    "content-type": "application/json",
    "x-hub-signature-256": goodSignature.slice(0, -1) + (goodSignature.endsWith("0") ? "1" : "0"),
  },
  payload: rawWebhook,
});
assert(
  badSignatureResponse.statusCode === 401,
  "Webhook rejects a forged signature",
);

const webhookResponse = await app.inject({
  method: "POST",
  url: "/webhooks/whatsapp",
  headers: {
    "content-type": "application/json",
    "x-hub-signature-256": goodSignature,
  },
  payload: rawWebhook,
});
assert(
  webhookResponse.statusCode === 200,
  "Webhook accepts a valid Meta signature",
);

// Duplicate delivery must not create a second message/lead.
const duplicateResponse = await app.inject({
  method: "POST",
  url: "/webhooks/whatsapp",
  headers: {
    "content-type": "application/json",
    "x-hub-signature-256": goodSignature,
  },
  payload: rawWebhook,
});
assert(
  duplicateResponse.statusCode === 200,
  "Duplicate webhook delivery is accepted idempotently",
);

await drainWebhookQueue();
await drainOutboundQueue();
const conversationsResponse = await app.inject({
  method: "GET",
  url: "/api/v1/conversations",
  headers: authHeaders(orgA),
});
const conversations = json<{
  conversations: Array<{
    id: string;
    contactName: string | null;
    status: string;
    campaignId: string | null;
    lastMessagePreview: string | null;
  }>;
  total: number;
}>(conversationsResponse);
const conversation = conversations.conversations[0];
assert(
  conversationsResponse.statusCode === 200 && conversations.total === 1,
  "Inbound message created exactly one conversation",
);
assert(
  conversation?.contactName === "Ada Lead" &&
    conversation.campaignId === campaign.id,
  "Conversation is linked to the contact and the referral campaign",
);

const threadResponse = await app.inject({
  method: "GET",
  url: `/api/v1/conversations/${conversation!.id}`,
  headers: authHeaders(orgA),
});
const thread = json<{
  conversation: {
    status: string;
    messages: Array<{
      direction: string;
      sender: string;
      body: string | null;
      status: string;
      aiGenerated: boolean;
    }>;
  };
}>(threadResponse);
assert(
  thread.conversation.messages.length === 2,
  "Inbound + AI reply persisted (no duplicate from retry)",
);
const aiMessage = thread.conversation.messages.find(
  (message) => message.sender === "ai",
);
assert(
   aiMessage?.aiGenerated === true && aiMessage.status === "draft",
   "AI fallback reply was generated as a draft (not auto-sent)",
);
assert(
  Boolean(aiMessage?.body && /pricing|price|product\/service/i.test(aiMessage.body) && aiMessage.body.includes("?")),
  "Rule-based fallback responds to the pricing enquiry with a clarification (not a fixed greeting string)",
);

const statsResponse = await app.inject({
  method: "GET",
  url: `/api/v1/campaigns/${campaign.id}/stats`,
  headers: authHeaders(orgA),
});
const stats = json<{
  stats: {
    totals: { leads: number; replies: number; qualified: number };
    leads: { byStatus: Record<string, number>; averageScore: number };
    events: Record<string, number>;
  };
}>(statsResponse).stats;
assert(
  stats.totals.leads === 1 &&
    stats.totals.replies === 1 &&
    stats.totals.qualified === 1,
  "Campaign stats track lead → reply → qualified funnel",
);
assert(
  stats.leads.byStatus.qualified >= 1 && stats.leads.averageScore >= 75,
  "Referral lead was qualified with a score",
);

const leadsResponse = await app.inject({
  method: "GET",
  url: `/api/v1/campaigns/${campaign.id}/leads`,
  headers: authHeaders(orgA),
});
const leads = json<{
  leads: Array<{ status: string; score: number; contactName: string | null }>;
}>(leadsResponse);
assert(
  leads.leads[0]?.status === "qualified" &&
    leads.leads[0]?.contactName === "Ada Lead",
  "Lead list exposes the qualified WhatsApp lead",
);

/* ------------------------------------------------------------------ */
/* 3. Human agent actions                                              */
/* ------------------------------------------------------------------ */

const replyResponse = await app.inject({
  method: "POST",
  url: `/api/v1/conversations/${conversation!.id}/reply`,
  headers: authHeaders(orgA),
  payload: { text: "Happy to help — which plan are you considering?" },
});
const agentMessage = json<{
  message: { sender: string; status: string; body: string };
}>(replyResponse).message;
assert(
  replyResponse.statusCode === 201 &&
    agentMessage.sender === "agent" &&
    agentMessage.status === "queued",
  "Human agent reply is durably queued and recorded",
);

const handoffResponse = await app.inject({
  method: "POST",
  url: `/api/v1/conversations/${conversation!.id}/handoff`,
  headers: authHeaders(orgA),
  payload: { reason: "Needs a custom quote" },
});
const handedOff = json<{
  conversation: { status: string; assignedUserId: string | null };
}>(handoffResponse).conversation;
assert(
  handedOff.status === "handoff" && handedOff.assignedUserId === orgA.userId,
  "Conversation handoff assigns the conversation to the agent",
);

const closeResponse = await app.inject({
  method: "POST",
  url: `/api/v1/conversations/${conversation!.id}/close`,
  headers: authHeaders(orgA),
});
assert(
  json<{ conversation: { status: string } }>(closeResponse).conversation
    .status === "closed",
  "Conversation can be closed",
);

/* ------------------------------------------------------------------ */
/* 4. API keys + tracking ingestion                                    */
/* ------------------------------------------------------------------ */

const trackingKeyResponse = await app.inject({
  method: "POST",
  url: "/api/v1/api-keys",
  headers: authHeaders(orgA),
  payload: { name: "Ad platform", scopes: ["tracking:write"] },
});
const trackingKey = json<{
  apiKey: { id: string; keyPrefix: string; scopes: string[] };
  token: string;
}>(trackingKeyResponse);
assert(
  trackingKeyResponse.statusCode === 201 &&
    trackingKey.token.startsWith("nx_") &&
    trackingKey.apiKey.scopes.includes("tracking:write"),
  "API key created with an explicit scope (token returned once)",
);

const storedKeyRow = await adminPool.query(
  "SELECT key_hash FROM api_keys WHERE id = $1",
  [trackingKey.apiKey.id],
);
const expectedKeyHash = createHash("sha256")
  .update(trackingKey.token)
  .digest("hex");
assert(
  storedKeyRow.rows[0]?.key_hash === expectedKeyHash &&
    !String(storedKeyRow.rows[0]?.key_hash).includes(trackingKey.token),
  "API key is stored only as a SHA-256 hash",
);

const readOnlyKeyResponse = await app.inject({
  method: "POST",
  url: "/api/v1/api-keys",
  headers: authHeaders(orgA),
  payload: { name: "MCP read-only", scopes: ["campaigns:read"] },
});
const readOnlyKey = json<{ apiKey: { id: string }; token: string }>(
  readOnlyKeyResponse,
);

const clickId = `click-${stamp}`;
const trackResponse = await app.inject({
  method: "POST",
  url: "/api/v1/track",
  headers: { authorization: `Bearer ${trackingKey.token}` },
  payload: {
    eventType: "click",
    externalRef,
    externalId: clickId,
    waId,
    metadata: { ad: "spring-launch" },
  },
});
const tracked = json<{
  event: { campaignId: string | null; eventType: string } | null;
  duplicate: boolean;
}>(trackResponse);
assert(
  trackResponse.statusCode === 201 &&
    tracked.event?.campaignId === campaign.id &&
    tracked.duplicate === false,
  "Tracking event attributed to the campaign by external ref",
);

const duplicateTrackResponse = await app.inject({
  method: "POST",
  url: "/api/v1/track",
  headers: { authorization: `Bearer ${trackingKey.token}` },
  payload: {
    eventType: "click",
    externalRef,
    externalId: clickId,
  },
});
assert(
  duplicateTrackResponse.statusCode === 200 &&
    json<{ duplicate: boolean }>(duplicateTrackResponse).duplicate === true,
  "Repeated externalId is idempotent (no double counting)",
);

const statsAfterClickResponse = await app.inject({
  method: "GET",
  url: `/api/v1/campaigns/${campaign.id}/stats`,
  headers: authHeaders(orgA),
});
assert(
  json<{ stats: { totals: { clicks: number } } }>(statsAfterClickResponse).stats
    .totals.clicks === 1,
  "Campaign stats count the click exactly once",
);

const wrongScopeResponse = await app.inject({
  method: "POST",
  url: "/api/v1/track",
  headers: { authorization: `Bearer ${readOnlyKey.token}` },
  payload: { eventType: "click", externalRef, externalId: `x-${stamp}` },
});
assert(
  wrongScopeResponse.statusCode === 403,
  "API key without tracking:write is rejected",
);

const invalidKeyResponse = await app.inject({
  method: "POST",
  url: "/api/v1/track",
  headers: { authorization: "Bearer nx_not-a-real-key" },
  payload: { eventType: "click" },
});
assert(
  invalidKeyResponse.statusCode === 401,
  "Unknown API key is rejected",
);

/* ------------------------------------------------------------------ */
/* 5. MCP server                                                       */
/* ------------------------------------------------------------------ */

async function mcp(
  token: string,
  body: Record<string, unknown>,
): Promise<{ statusCode: number; body: string; json: any }> {
  const response = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    payload: JSON.stringify(body),
  });
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    parsed = null;
  }
  return { statusCode: response.statusCode, body: response.body, json: parsed };
}

const mcpReadKeyResponse = await app.inject({
  method: "POST",
  url: "/api/v1/api-keys",
  headers: authHeaders(orgA),
  payload: {
    name: "MCP reader",
    scopes: ["campaigns:read", "conversations:read", "contacts:read"],
  },
});
const mcpReadKey = json<{ apiKey: { id: string }; token: string }>(
  mcpReadKeyResponse,
);

const init = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  },
});
assert(
  init.statusCode === 200 &&
    init.json?.result?.protocolVersion === "2025-06-18" &&
    init.json?.result?.serverInfo?.name === "nexus-ai",
  "MCP initialize negotiates protocol and identifies the server",
);

const initialized = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  method: "notifications/initialized",
});
assert(
  initialized.statusCode === 202,
  "MCP notifications/initialized returns no body",
);

const toolsList = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  id: 2,
  method: "tools/list",
});
const toolNames = (toolsList.json?.result?.tools ?? []).map(
  (tool: { name: string }) => tool.name,
);
assert(
  toolNames.includes("list_campaigns") &&
    toolNames.includes("search_contacts") &&
    toolNames.includes("track_event") &&
    toolNames.includes("send_whatsapp_reply"),
  "MCP exposes marketing, contact, conversation, and tracking tools",
);

const mcpCampaigns = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  id: 3,
  method: "tools/call",
  params: { name: "list_campaigns", arguments: {} },
});
const mcpCampaignsPayload = JSON.parse(
  mcpCampaigns.json?.result?.content?.[0]?.text ?? "{}",
);
assert(
  mcpCampaigns.json?.result?.isError === false &&
    mcpCampaignsPayload.campaigns?.some(
      (item: { id: string }) => item.id === campaign.id,
    ),
  "MCP list_campaigns returns the caller's campaign",
);

const mcpContacts = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  id: 31,
  method: "tools/call",
  params: { name: "search_contacts", arguments: { search: "Ada" } },
});
const mcpContactsPayload = JSON.parse(
  mcpContacts.json?.result?.content?.[0]?.text ?? "{}",
);
assert(
  mcpContactsPayload.contacts?.[0]?.name === "Ada Lead",
  "MCP search_contacts finds the WhatsApp lead",
);

const mcpStats = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  id: 4,
  method: "tools/call",
  params: {
    name: "get_campaign_stats",
    arguments: { campaignId: campaign.id },
  },
});
const mcpStatsPayload = JSON.parse(
  mcpStats.json?.result?.content?.[0]?.text ?? "{}",
);
assert(
  mcpStatsPayload.totals?.qualified === 1,
  "MCP get_campaign_stats returns funnel data",
);

// Scope enforcement: a read-only key cannot create campaigns.
const mcpDenied = await mcp(mcpReadKey.token, {
  jsonrpc: "2.0",
  id: 5,
  method: "tools/call",
  params: {
    name: "create_campaign",
    arguments: { name: `Denied ${stamp}` },
  },
});
assert(
  mcpDenied.json?.result?.isError === true &&
    String(mcpDenied.json?.result?.content?.[0]?.text).includes("scope"),
  "MCP enforces per-tool API key scopes",
);

// The tracking key can call track_event but not read campaigns.
const mcpTrack = await mcp(trackingKey.token, {
  jsonrpc: "2.0",
  id: 6,
  method: "tools/call",
  params: {
    name: "track_event",
    arguments: {
      eventType: "converted",
      externalRef,
      externalId: `mcp-convert-${stamp}`,
      score: 100,
    },
  },
});
const mcpTrackPayload = JSON.parse(
  mcpTrack.json?.result?.content?.[0]?.text ?? "{}",
);
assert(
  mcpTrackPayload.event?.eventType === "converted" &&
    mcpTrackPayload.duplicate === false,
  "MCP track_event records a conversion through an API key",
);

/* ------------------------------------------------------------------ */
/* 6. Tenant isolation through API keys / MCP                          */
/* ------------------------------------------------------------------ */

const orgBKeyResponse = await app.inject({
  method: "POST",
  url: "/api/v1/api-keys",
  headers: authHeaders(orgB),
  payload: { name: "Org B reader", scopes: ["campaigns:read"] },
});
const orgBKey = json<{ token: string }>(orgBKeyResponse);

const orgBCampaigns = await mcp(orgBKey.token, {
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name: "list_campaigns", arguments: {} },
});
const orgBPayload = JSON.parse(
  orgBCampaigns.json?.result?.content?.[0]?.text ?? "{}",
);
assert(
  orgBPayload.total === 0,
  "Org B API key cannot see Org A campaigns",
);

const orgBStats = await mcp(orgBKey.token, {
  jsonrpc: "2.0",
  id: 8,
  method: "tools/call",
  params: {
    name: "get_campaign_stats",
    arguments: { campaignId: campaign.id },
  },
});
assert(
  orgBStats.json?.result?.isError === true &&
    String(orgBStats.json?.result?.content?.[0]?.text).includes("not found"),
  "Org B MCP key cannot read Org A campaign stats",
);

/* ------------------------------------------------------------------ */
/* 7. Revocation                                                       */
/* ------------------------------------------------------------------ */

const revokeResponse = await app.inject({
  method: "DELETE",
  url: `/api/v1/api-keys/${readOnlyKey.apiKey.id}`,
  headers: authHeaders(orgA),
});
assert(revokeResponse.statusCode === 204, "API key revoked");

const revokedUse = await mcp(readOnlyKey.token, {
  jsonrpc: "2.0",
  id: 9,
  method: "tools/list",
});
assert(revokedUse.statusCode === 401, "Revoked API key is rejected immediately");

/* ------------------------------------------------------------------ */
/* Cleanup                                                             */
/* ------------------------------------------------------------------ */

await adminPool.query(
  `DELETE FROM audit_events
   WHERE organization_id IN ($1, $2)
      OR actor_user_id IN ($3, $4)`,
  [orgA.orgId, orgB.orgId, orgA.userId, orgB.userId],
);
await adminPool.query(
  `DELETE FROM sessions WHERE user_id IN ($1, $2)`,
  [orgA.userId, orgB.userId],
);
await adminPool.query(
  `DELETE FROM memberships WHERE user_id IN ($1, $2)`,
  [orgA.userId, orgB.userId],
);
await adminPool.query(`DELETE FROM organizations WHERE id IN ($1, $2)`, [
  orgA.orgId,
  orgB.orgId,
]);
await adminPool.query(`DELETE FROM users WHERE email LIKE '%@slice.test'`);

await adminPool.query("DELETE FROM webhook_events WHERE payload_hash = $1", [createHash("sha256").update(rawWebhook).digest("hex")]);
await adminPool.end();
await app.close();
await pool.end();

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
