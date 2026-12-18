# NEXUS AI — System Communication Architecture

How modules talk to each other, what owns what, and how failures are contained.
Companion: `docs/backend-audit-2026-12-16.md`,
`docs/production-hardening-2026-12-16.md`.

## 1. Module map (verified)

```
                    ┌─────────────────────────────────────────────┐
  Browser (web) ───►│ Fastify app  src/app.ts                     │
  ngrok tunnel      │  /api/v1/*  (JWT or browser cookie+CSRF)     │
                    │  /mcp       (org API key, JSON-RPC)          │
                    │  /webhooks/* (Meta/WhatsApp, HMAC)           │
                    └───────────────┬─────────────────────────────┘
                                    │ requireAuth → requireOrgMembership(X-Org-Id)
                                    │ → requirePermission(role)   [src/middleware]
                                    ▼
        ┌──────────────── tenant-scoped service layer ────────────────┐
        │ auth · contacts · customers · whatsapp(conversations,        │
        │ outbound, inbound, media, followups, templates) · marketing │
        │ (campaigns, broadcast, tracking) · orders · inventory ·     │
        │ sales(quotes) · approvals(+executor) · ai(agent, assist,    │
        │ budget, tools, assistant) · ads(GA4, Meta, Google) ·        │
        │ optimization · operations(attention, command-center,       │
        │ health) · learning · intelligence · content · assets ·     │
        │ channels · onboarding · settings-discovery · website ·     │
        │ api-keys · audit · mcp                                   │
        └───────────────┬──────────────────────────────┬─────────────┘
                        │ withTenantTransaction(org)    │ external HTTPS
                        ▼                               ▼
             PostgreSQL (RLS, FORCE RLS)      GA4 · Meta · Google · LLM ·
             + webhook/outbound/approval      WhatsApp · SMTP
               /domain-event queues
                        ▲
                        │ SKIP LOCKED claims (+ definer claim functions)
             ┌──────────┴───────────┐
             │ workers/webhook.worker│  independent loops: inbound,
             │  (in-process)        │  outbound, followups, website,
             └──────────────────────┘  domain-events
```

Ownership rules:
- **Tenant data**: every table is RLS-protected (`organization_id =
  NULLIF(current_setting('app.current_org_id'),'')::uuid`). Services only
  reach data through `withTenantTransaction` (`src/db.ts`); no module reads
  another tenant's rows.
- **Identifiers**: the org always comes from the authenticated request
  (`X-Org-Id` validated against `memberships`, or the MCP API key), never
  from a body/query field.
- **External providers**: only the owning module calls its provider (ads →
  Meta/Google/GA4; whatsapp → Meta Cloud API; ai/llm → configured LLM).

## 2. Event architecture (durable, Postgres-only)

`sql/migrations/0054_domain_events.sql`, `src/events/domain-events.ts`.

- **Transactional outbox**: `emitDomainEvent(client, …)` runs inside the
  business transaction (orders, approvals, inbound conversations…). An event
  exists iff its business change committed (regression-tested with a forced
  rollback).
- **Envelope**: `event_type` (closed union, versioned `event_version`),
  `aggregate_type/aggregate_id`, `payload` (jsonb), `correlation_id`,
  `actor_user_id`, `occurred_at`, optional `replayed_from_id`.
- **Delivery**: `domain_event_deliveries` keyed `(event_id, consumer)` →
  exactly-once *processing per consumer* (idempotent completion). Consumers
  are registered in-process (`registerEventConsumer`); the worker claims via
  the SECURITY DEFINER `domain_event_claim()` (RLS-safe cross-tenant claim),
  retries with exponential backoff, and dead-letters after 5 attempts. A
  lease-expired row at max attempts is swept to `dead` (never stuck).
- **Replay**: `POST /api/v1/events/:id/replay` (owner-only) *copies* the event;
  history is immutable.
- **Reads**: `GET /api/v1/events` (tenant-scoped) and MCP resource
  `nexus://events/recent`.
- **Why not Kafka/RabbitMQ**: Postgres already provides the durability,
  ordering and tenant isolation needed at this scale; no measurable
  requirement justified a second infrastructure dependency.

## 3. Communication patterns

| Pattern | Mechanism | Example |
|---|---|---|
| Module → module request | direct service function call in-process | inbox drafts a reply via `conversations.service` |
| Domain event | outbox table + consumer deliveries | `order.created` for downstream consumers |
| Background job | queue table + `SKIP LOCKED` lease + worker loop | webhook processing, outbound send, follow-ups, website inspections |
| Notifications | UI reads queue/health state; no push channel yet | Dashboard attention queue |
| AI tool invocation | `src/modules/ai/tools/registry.ts` (permission, side-effect, timeout, zod input) | assistant reads campaign performance |
| Integration callback | webhook routes verify HMAC/verify token then enqueue | Meta/WhatsApp inbound |

## 4. Known coupling & gaps (honest)

- The webhook worker is in-process with the API (separate loops, not a
  separate deployable). Scaling beyond one instance is safe (leases), but a
  dedicated worker deployment is still the next step for isolation.
- `whatsapp.inbound.ts` is the largest orchestration unit; the LLM call is
  already outside the DB transaction (snapshot → call → persist).
- Domain-event consumers are a framework: the baseline `event-ledger`
  consumer records delivery; product consumers are added as features need
  them.
- Some analytics totals are all-time while period fields say 30 days in
  legacy surfaces (fixed where verified; mixed-currency totals are now
  flagged per currency).
