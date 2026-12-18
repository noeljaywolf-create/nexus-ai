/**
 * MCP security regression suite (DB-backed, no live providers).
 * Usage: npm run test:mcp-security
 *
 * Attacks the MCP surface as a hostile client:
 *  - scope enforcement per tool and per resource
 *  - cross-tenant ids passed as tool arguments (tenant comes from the key only)
 *  - injection-shaped / malformed arguments (SQL, extra fields, wrong types)
 *  - session id bound to its key (no session hijack across keys/orgs)
 *  - revoked / expired API keys
 *  - approval-required actions create a request and never execute
 *  - every tool call is audited
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { buildApp } from "../src/app.js";
import { pool } from "../src/db.js";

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

interface Org { orgId: string; userId: string; headers: Record<string, string> }

async function makeOrg(label: string): Promise<Org> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/register", payload: { organizationName: `Mcp ${label} ${stamp}`, fullName: `Mcp ${label}`, email: `mcp-${label}-${stamp}@mcp.test`, password: "TestPassword123!" } });
  assert.equal(res.statusCode, 201, res.body);
  const body = res.json();
  orgIds.push(body.memberships[0].organizationId);
  userIds.push(body.user.id);
  return { orgId: body.memberships[0].organizationId, userId: body.user.id, headers: { authorization: `Bearer ${body.accessToken}`, "x-org-id": body.memberships[0].organizationId } };
}

async function makeKey(org: Org, scopes: string[]): Promise<{ token: string; id: string }> {
  const res = await app.inject({ method: "POST", url: "/api/v1/api-keys", headers: org.headers, payload: { name: `mcp-${stamp}-${randomUUID().slice(0, 8)}`, scopes } });
  assert.equal(res.statusCode, 201, res.body);
  return { token: res.json().token as string, id: res.json().apiKey.id as string };
}

interface Mcp { rpc: (method: string, params?: Record<string, unknown>) => Promise<{ statusCode: number; json: any; session: string | undefined }> }

async function mcpClient(key: string): Promise<Mcp> {
  const init = await app.inject({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" }, payload: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } } });
  if (process.env.MCP_DEBUG) console.log("DEBUG init:", init.statusCode, JSON.stringify(init.headers).slice(0, 300));
  const session = init.headers["mcp-session-id"] as string | undefined;
  let counter = 1;
  return {
    async rpc(method, params) {
      counter++;
      const res = await app.inject({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json", ...(session ? { "mcp-session-id": session } : {}) }, payload: { jsonrpc: "2.0", id: counter, method, ...(params ? { params } : {}) } });
      let json: any = null;
      try { json = res.json(); } catch { json = null; }
      return { statusCode: res.statusCode, json, session };
    },
  };
}

try {
  await app.ready();
  const a = await makeOrg("a");
  const b = await makeOrg("b");

  // Data: org A customer/order; org B order (the target of cross-tenant attempts).
  const invB = await app.inject({ method: "POST", url: "/api/v1/inventory", headers: b.headers, payload: { name: `B item ${stamp}`, sku: `B-${stamp}`, unitPriceCents: 700, stockQuantity: 3, trackStock: true, status: "active" } });
  assert.equal(invB.statusCode, 201, invB.body);
  const orderB = await app.inject({ method: "POST", url: "/api/v1/orders", headers: b.headers, payload: { status: "pending", currency: "USD", items: [{ inventoryItemId: invB.json().item.id, quantity: 1, unitPriceCents: 700 }] } });
  assert.equal(orderB.statusCode, 201, orderB.body);
  const orderBId = orderB.json().order.id as string;

  const wideKey = (await makeKey(a, ["campaigns:read", "campaigns:write", "contacts:read", "order:read", "website:read", "org:read", "events:read"])).token;
  const narrowKey = (await makeKey(a, ["contacts:read"])).token;
  const wide = await mcpClient(wideKey);
  const narrow = await mcpClient(narrowKey);

  const init = await wide.rpc("ping");
  check(init.json?.result !== undefined, "MCP JSON-RPC session initializes");

  const tools = await wide.rpc("tools/list");
  const toolNames = (tools.json.result.tools as Array<{ name: string }>).map((t) => t.name);
  check(toolNames.includes("get_system_health") && toolNames.includes("request_approval"), "Tool discovery exposes the platform tools");

  // --- scope enforcement ---
  const outOfScope = await narrow.rpc("tools/call", { name: "list_orders", arguments: {} });
  check(outOfScope.json.result.isError === true && /scope/.test(outOfScope.json.result.content[0].text), "Tool call without the required scope is refused");

  // --- cross-tenant IDOR through tool arguments ---
  const crossOrder = await wide.rpc("tools/call", { name: "get_order", arguments: { orderId: orderBId } });
  const crossText = crossOrder.json.result.content[0].text as string;
  check(crossOrder.json.result.isError === true && !crossText.includes(`B item`), "Cross-tenant order id returns not-found, never the other tenant's order");

  // --- injection-shaped and malformed arguments ---
  const sqli = await wide.rpc("tools/call", { name: "search_contacts", arguments: { search: "' OR 1=1; DROP TABLE contacts;--" } });
  check(sqli.json.result.isError !== true || /invalid/i.test(JSON.stringify(sqli.json.result)), "SQL injection-shaped search runs as data (no server error)");
  const extraField = await wide.rpc("tools/call", { name: "get_order", arguments: { orderId: orderBId, organizationId: b.orgId } });
  check(extraField.json.result.isError === true, "Extra tenant-steering field is rejected by strict argument validation");
  const wrongType = await wide.rpc("tools/call", { name: "list_orders", arguments: { limit: "all" } });
  check(wrongType.json.result.isError === true, "Wrong argument type is rejected before execution");

  // --- resources ---
  const wideResources = await wide.rpc("resources/list");
  const wideUris = (wideResources.json.result.resources as Array<{ uri: string }>).map((r) => r.uri);
  check(wideUris.includes("nexus://organization/overview"), "Resources are listed for a key with their scope");
  const narrowResources = await narrow.rpc("resources/list");
  const narrowUris = (narrowResources.json.result.resources as Array<{ uri: string }>).map((r) => r.uri);
  check(!narrowUris.includes("nexus://organization/overview"), "Resources outside the key's scopes are not listed");
  const unknownResource = await wide.rpc("resources/read", { uri: "nexus://../../organizations/other" });
  check(unknownResource.json.error?.code === -32602, "Path-traversal-shaped resource URI is an unknown resource");
  const orgOverview = await wide.rpc("resources/read", { uri: "nexus://organization/overview" });
  if (!orgOverview.json.result) console.log("DEBUG resource error:", JSON.stringify(orgOverview.json).slice(0, 400));
  const overviewText = orgOverview.json.result.contents[0].text as string;
  check(overviewText.includes(`Mcp a ${stamp}`) && !overviewText.includes(`Mcp b ${stamp}`), "Resource content is the caller's tenant only");
  check(!/eyJ[A-Za-z0-9_-]{10,}|Bearer |secret[^s]*: *"/i.test(overviewText), "Resource content contains no tokens or credential values");

  // --- approval-required action: request only, never execute ---
  const content = await app.inject({ method: "POST", url: "/api/v1/content", headers: a.headers, payload: { channel: "facebook", title: `Mcp governed ${stamp}`, body: "Body" } });
  assert.equal(content.statusCode, 201, content.body);
  const contentId = content.json().item.id as string;
  const requestApproval = await wide.rpc("tools/call", { name: "request_approval", arguments: { actionType: "content.publish", title: "Publish test", resourceType: "content_item", resourceId: contentId } });
  const requestPayload = JSON.parse(requestApproval.json.result.content[0].text);
  check(requestPayload.executed === false && requestPayload.approval?.status === "pending", "request_approval creates a pending approval and executes nothing");
  const contentAfter = await admin.query("SELECT status FROM content_items WHERE id=$1", [contentId]);
  check(contentAfter.rows[0]?.status === "draft", "The governed action did not change the resource (still draft)");

  // --- session binding ---
  check(Boolean(init.session), "Server issued an MCP session id");
  const hijack = await app.inject({ method: "POST", url: "/mcp", headers: { authorization: `Bearer ${narrowKey}`, "content-type": "application/json", accept: "application/json", "mcp-session-id": init.session! }, payload: { jsonrpc: "2.0", id: 9, method: "tools/list" } });
  check(hijack.statusCode === 404, "A session id from another key cannot be reused (404)");

  // --- revocation ---
  const revocableEntry = await makeKey(a, ["contacts:read"]);
  const revocable = await mcpClient(revocableEntry.token);
  const revoke = await app.inject({ method: "DELETE", url: `/api/v1/api-keys/${revocableEntry.id}`, headers: a.headers });
  check(revoke.statusCode === 204, "API key can be revoked");
  const afterRevoke = await revocable.rpc("tools/list");
  check(afterRevoke.statusCode === 401, "Revoked API key is rejected immediately");

  // --- expiry ---
  const expiringEntry = await makeKey(a, ["contacts:read"]);
  const expiring = await mcpClient(expiringEntry.token);
  await admin.query("UPDATE api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1", [expiringEntry.id]);
  const afterExpiry = await expiring.rpc("tools/list");
  check(afterExpiry.statusCode === 401, "Expired API key is rejected");

  // --- audit ---
  const audits = await admin.query("SELECT count(*)::int AS n FROM audit_events WHERE organization_id=$1 AND action IN ('mcp.tool_called','mcp.resource_read')", [a.orgId]);
  check(audits.rows[0].n >= 5, `MCP tool calls and resource reads are audited (${audits.rows[0].n} rows)`);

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
