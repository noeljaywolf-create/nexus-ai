# NEXUS AI — MCP Security

Threat model and operating rules for the Model Context Protocol endpoint
(`POST /mcp`). Architecture: `docs/architecture/MCP-ARCHITECTURE.md`.

## 1. Boundaries

```
Internet / AI client
   │ Bearer org API key (hashed at rest, revocable, expirable)
   ▼
Origin allowlist (MCP_ALLOWED_ORIGINS) ─ per-key rate limit (DB, shared)
   ▼
JSON-RPC ─ scope check per tool/resource ─ tenant from key ONLY
   ▼
Service layer (RLS tenant transaction) → curated business data
   ✗ no database access      ✗ no env/secrets      ✗ no approval bypass
```

## 2. Controls implemented

- **Authentication**: org API key; revoked/expired keys rejected.
- **Authorization**: per-tool and per-resource scopes (`apiKeyHasScope`),
  narrow by design (`website:read` ≠ `order:manage`).
- **Tenant isolation**: organization comes from the key; arguments are
  validated UUIDs; RLS makes cross-tenant ids indistinguishable from missing.
- **Session binding**: `Mcp-Session-Id` bound to key id + org; wrong binding 404.
- **CSRF/DNS rebinding**: `Origin` must be allowlisted when sent.
- **Rate limiting**: 240 req/min per key in Postgres (shared across instances).
- **Input validation**: zod per tool; MCP JSON schemas are documentation only,
  never trusted.
- **Output redaction**: settings/integrations expose identifiers and
  “configured” flags, never secrets; no tool returns credentials.
- **Audit**: `mcp.tool_called` / `mcp.resource_read` in the tenant audit trail
  with key id and request id.
- **Approval integrity**: `request_approval` runs the same policy evaluation as
  humans; it can only *create* a request. Publishing, broadcasts, budget and
  settings changes remain human decisions.
- **Error hygiene**: AppError messages only; other failures are generic.

## 3. Key management

- Create one key per client/integration, minimal scopes, short expiry where
  possible (`POST /api/v1/api-keys` as a user session).
- Rotate on suspicion; revocation is immediate (auth checks the DB row).
- Never put keys in prompts, logs, URLs or browser storage.

## 4. Operating checklist

1. Keep `MCP_ALLOWED_ORIGINS` to the exact client origins (empty = only
   origin-less clients such as server-to-server).
2. Grant the smallest scope set; `website:read`/`org:read` are read-only.
3. Prefer read scopes; write scopes (`campaigns:write`, `conversations:write`,
   `order:manage`) only for trusted automation.
4. Monitor audit for `mcp.tool_called` with `ok:false` spikes.
5. Treat tool output as untrusted content in the client (prompt-injection
   defence belongs in the client; NEXUS never places instructions in data).

## 5. Known limitations

- No OAuth per-user consent flow; keys are org-level.
- Sessions are process-local (sticky routing needed on multi-instance).
- No resource subscriptions/notifications.
