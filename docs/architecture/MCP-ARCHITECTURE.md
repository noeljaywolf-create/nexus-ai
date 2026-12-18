# NEXUS AI — MCP Architecture

The Model Context Protocol server that exposes authorized NEXUS capabilities
to external AI clients. Implementation: `src/modules/mcp/mcp.routes.ts`.

## 1. Transport and protocol

- **Streamable HTTP** at `POST /mcp` (JSON response, or SSE when the client
  sends `Accept: text/event-stream`), `DELETE /mcp` ends a session,
  `GET /mcp` is 405 (no server-initiated notifications).
- JSON-RPC 2.0 envelope validation; notifications return `202` without a body;
  unknown methods return `-32601`.
- Sessions: `Mcp-Session-Id` header, process-local bounded map (10k cap,
  1-hour sliding expiry), bound to the API key id **and** organization; a
  session id from another key/tenant is `404`.
- Supported protocol versions: `2025-06-18` (default), `2025-03-26`,
  `2024-11-05`.
- Methods: `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`,
  `resources/read`, `prompts/list`, `prompts/get`.

## 2. Authentication and tenancy

```
authorization: Bearer <org API key>  → authenticateApiKey (hash lookup, revoked/expired rejected)
                                     → request.apiKey {id, organizationId, scopes}
Origin header (if present) must be in MCP_ALLOWED_ORIGINS   (DNS-rebinding guard)
per-key DB rate limit (240/min shared across instances)
```

- Every tool/resource reads the tenant **only** from `request.apiKey`,
  never from arguments. Tool inputs are UUIDs/strings validated by zod; a
  cross-tenant id simply returns “not found” under RLS.
- Scopes are checked per tool/resource (`apiKeyHasScope`), so a key can be
  read-only or narrow (e.g. `website:read` without `order:manage`).

## 3. Tools (business operations, not HTTP endpoint mirrors)

Existing: campaigns (list/create/update/stats/insights/compare), attention
queue, leads, contacts search, conversations (list/get/assist/reply),
tracking event ingestion, orders (list/get/create/update).

Added for platform intelligence:
`get_system_health`, `get_settings`, `get_connected_integrations`,
`get_pending_approvals`, `get_marketing_insights`, `get_website_analytics`,
`inspect_website`, `get_website_health_report`, `get_recent_business_events`,
`request_approval`.

`request_approval` is a **governed write**: it evaluates automation policy
server-side (blocked actions are refused), creates an approval request only,
and never executes the action. Publishing, broadcasts, budget changes and
settings changes always require a human decision in NEXUS.

## 4. Resources (read-only, redacted)

| URI | Content | Scope |
|---|---|---|
| `nexus://organization/overview` | identity, role counts, budget | org:read |
| `nexus://organization/configuration` | settings discovery (secrets redacted) | org:read |
| `nexus://integrations/active` | providers + credential fields *configured* | org:read |
| `nexus://operations/alerts` | actionable health alerts | org:read |
| `nexus://marketing/overview` | 30-day marketing report | campaigns:read |
| `nexus://website/overview` | latest crawl + GA4 availability | website:read |
| `nexus://crm/overview` | attention queue | conversations:read |
| `nexus://events/recent` | latest domain events | events:read |

Resources are listed only when the key holds their scope; each read is
audited and bounded (filters/pagination inside the payloads).

## 5. Prompts

`business_review` (optional `focus`): instructs the client model to read the
resource set first, separate verified facts from hypotheses, and never invent
metrics for unavailable resources.

## 6. Audit and errors

- `mcp.tool_called` / `mcp.resource_read` audit rows per operation
  (tenant-scoped, metadata only: tool/uri, key id, request id, ok flag).
- Tool errors: `AppError` messages are returned (intentional, client-safe);
  everything else becomes a generic message. Stack traces never leave the server.

## 7. Security boundaries

- No database access is exposed to MCP clients: only curated tools/resources
  through the service layer.
- No secrets or tokens are ever returned; settings expose configured/not.
- Approval policies cannot be bypassed from MCP.
- Rate limiting, session binding and origin validation close the common SSRF/
  CSRF/rebinding routes for remote MCP.

## 8. Known limitations

- Sessions are process-local: a multi-instance deployment requires sticky
  routing for a session (stateless mode without a session header also works).
- No server-initiated notifications/subscriptions (`subscribe:false`).
- OAuth-based MCP authorization (per-user consent) is not implemented yet;
  authentication is organization API keys.
