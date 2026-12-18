# NEXUS AI — MCP Security Review

Scope: the MCP server (`src/modules/mcp/mcp.routes.ts`) and the API-key
authentication it depends on. Evidence: code review plus the executable suite
`npm run test:mcp-security` (`scripts/test-mcp-security.ts`, **20/20 passing**).

## 1. Identity and tenant model

| Question | Answer (verified) |
|---|---|
| Who is authenticated? | An organization API key (`api_keys` row): id, organization_id, scopes. MCP is machine-to-machine; there is no per-user MCP session yet (documented limitation). |
| Which organization is active? | The key's `organization_id` only. No header, argument or URI can change it. |
| Are role permissions enforced? | Scopes are the MCP permission model (narrower than user roles by design); every tool/resource declares its scope and is checked per call. |
| Is RLS respected? | Every handler runs through the tenant service layer (`withTenantTransaction`). A cross-tenant id behaves like a missing row (tested). |

## 2. Attacked and verified (20 checks)

- Session initializes; tools/resources are discovered only within the key's scopes.
- Out-of-scope tool call refused with the missing scope named.
- Cross-tenant order id → `Order not found`, never the other tenant's data.
- SQL-injection-shaped search argument runs as data.
- Extra tenant-steering field (`organizationId`) in a tool call → strict validation error.
- Wrong argument type → rejected before execution.
- Path-traversal-shaped resource URI → unknown resource.
- Resource content is the caller's tenant only and contains no token/credential values.
- `request_approval` creates a pending approval and executes nothing (content item stayed `draft`).
- A session id from another key → 404 (sessions are bound to key + org).
- Revoked key rejected immediately; expired key rejected.
- Tool calls and resource reads are audited (6 rows in the run).

## 3. Defect found and fixed in this pass

**High:** `api_keys` is FORCE-RLS (migration 0039), but API-key authentication
runs before tenant context exists (it resolves the tenant). The context-less
lookup could never see a row, so *every* API key and MCP request failed with
401 even for valid keys. Fixed with the controlled SECURITY DEFINER lookup
`api_key_lookup(hash)` + `api_key_touch(id)` (migration 0058), preserving RLS
on the table while allowing the unguessable-hash lookup. Regression-tested by
the MCP suite above. (The service comment claiming "api_keys deliberately has
no RLS" was stale and is corrected.)

## 4. Prompt-injection boundary

MCP tool output is data. NEXUS never puts instructions into tool results, and
the server never lets model text select tools: an AI client may *decide* to
call a tool, but every call is still validated, scoped, tenant-bound and
audited. Consequential operations are approval-only (`request_approval`), so a
successful injection cannot publish, broadcast, change budgets or settings.

## 5. Remaining risks

| Risk | Severity | Note |
|---|---|---|
| API keys are org-level (no per-user identity/consent) | Medium | Roadmap: OAuth-based MCP authorization with per-user consent |
| Sessions are process-local | Low | Sticky routing needed on multi-instance; stateless mode works without a session header |
| No server-initiated notifications/subscriptions | Low | Declared `subscribe:false` honestly |
| Rate limit is fixed-window per key | Low | Shared via Postgres; bursts at window edges possible |
| Tool output is trusted by the *client* model | Medium | Client-side prompt-injection defence is the client's responsibility; we keep data free of instructions and bound outputs |
