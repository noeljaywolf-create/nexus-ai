# NEXUS AI

Multi-tenant WhatsApp AI CRM / ERP SaaS — API foundation (Node.js + Fastify + PostgreSQL).

## Stack

### WhatsApp setup in the app

After applying migration `0030_whatsapp_setup`, workspace owners/admins can use
**Settings → WhatsApp → Meta app setup** to save their App ID and App Secret.
The secret and generated webhook verify token are encrypted at rest; the App Secret
is never returned to the browser. Blank secret input retains an existing workspace
secret. Changing app settings invalidates prior account verification.

Save the Phone Number ID and access token, then click **Verify connection** on the
saved account. This makes read-only Meta checks even in `WHATSAPP_SEND_MODE=log`;
it never sends a message or changes sending mode. WABA ID is optional: if supplied,
membership is checked; otherwise exact phone access is checked directly.

The setup panel shows a workspace-specific webhook path and verify token. Use a
public HTTPS API origin plus that path in Meta, and subscribe to messages. This
endpoint checks signatures with that workspace's App Secret and accepts only its
verified phone IDs. Server-global credentials remain a legacy fallback. Database
setup does not configure Messenger/Instagram credentials.

No `.env` edits/restart are needed to save these workspace credentials or verify
them. Live sending remains a separate server/deployment policy; existing live-mode
startup requirements still apply. Keep log mode for no-delivery testing. Verification
is not proof that a public webhook is subscribed or messages will be delivered.

Safe regression test (mocked Meta API, no live messages):
`npm run test:whatsapp-setup` with `WHATSAPP_SEND_MODE=log`, `EMAIL_SEND_MODE=log`
and a local test database with migrations applied.

### Runtime stack

- Node.js 24, TypeScript (strict), Fastify 5
- PostgreSQL 17 with Row-Level Security (RLS)
- Zod 4 for validation, `pg` for parameterized SQL, `tsx` for running TS directly

## Setup (from an empty database)

The API deliberately connects to PostgreSQL as a **restricted role** (`nexus_app`)
that does **not** own the tables, because table owners bypass RLS. The owner
role (`DATABASE_URL`) is only used for migrations and one-off admin SQL.

```powershell
# 1. Create the database and the restricted application role
createdb -U postgres nexus_ai
psql -U postgres -d nexus_ai -f sql/setup-app-role.sql

# 2. Create the schema and apply privileges
npm install
npm run migrate

# 3. Configure the environment
Copy-Item .env.example .env
#   - set DATABASE_URL (owner) and APP_DATABASE_URL (nexus_app)
#   - set JWT_SECRET to a random 48-byte hex string
#   - set SECRETS_ENCRYPTION_KEY (32 bytes) and the WHATSAPP_* variables
```

`sql/setup-app-role.sql` must run **before** `npm run migrate`: the migrations
grant privileges to the role, so the role has to exist first.

## Running

```powershell
npm run dev          # start the API on 127.0.0.1:3000
npm run build        # type-check and compile to dist/
```

## Behind a reverse proxy

Fastify resolves `request.ip` from the TCP socket unless `trustProxy` is
enabled. Behind nginx/Cloudflare/a load balancer that means every request
looks like it came from the proxy, so per-IP rate limiting degenerates into
one shared bucket and audit events record the proxy's address instead of the
client's.

Set `TRUST_PROXY` to the proxy peers you actually control:

```dotenv
TRUST_PROXY=loopback     # trust a proxy on the same machine
TRUST_PROXY=127.0.0.1    # trust one specific proxy address
TRUST_PROXY=10.0.0.0/8   # trust a private proxy subnet
```

Hop counts (`TRUST_PROXY=1`) are rejected on purpose: a directly-reachable
client can prepend enough `X-Forwarded-For` hops to look trusted, so name the
proxy address/CIDR instead. Only set this when the API is **not** directly
reachable. The default (`false`) ignores all forwarding headers.


## Testing

```powershell
npm run test:all               # all suites
npm run test:trust-proxy       # reverse-proxy trust parsing (no database)
npm run test:tenant-isolation  # cross-tenant data access must be denied
npm run test:tenant-context    # tenant context never leaks between requests
npm run test:auth-rbac         # authentication, RBAC, sessions, audit trail
npm run test:marketing-slice   # WhatsApp → AI → campaign → API key → MCP
npm run test:next-steps        # routing, windows, queue recovery, key lifecycle, media, MCP SSE
npm run test:outbound-delivery # outbox, ambiguous sends, receipt ordering and dispatch checks
npm run test:auth-hardening    # session enforcement, refresh races, transactional recovery, SMTP queue
npm run test:tenant-boundaries # Meta ownership, SSRF protection, production startup guards
npm run test:conversation-controls # handoff/resume, consent, idempotent sends, cursor pagination
```

The suites are idempotent: they clean up every row they create, so running
them repeatedly leaves the database unchanged.

## Migrations

`sql/migrations/*.sql` are applied in filename order by `scripts/migrate.ts`
and recorded in `schema_migrations`. The runner owns the transaction, so
migration files must not contain their own `BEGIN`/`COMMIT`.

| Migration | Purpose |
| --- | --- |
| `0000_baseline_schema` | Creates the core tables (idempotent, no-op on existing DBs) |
| `0001_identity_and_rls` | Password storage, case-insensitive email, RLS policies |
| `0002_sessions_rbac_audit` | Sessions, password reset tokens, audit log |
| `0003_rls_empty_context_hardening` | `NULLIF` guard for empty tenant context |
| `0004_app_role_privileges` | Table grants for `nexus_app` |
| `0005_whatsapp_ai_marketing` | WhatsApp channel, contacts, conversations, campaigns, tracking, AI config, API keys |
| `0006_routing_queue_keys_media` | Receiving-account routing, service window, durable webhooks, key expiry, media metadata |
| `0007_webhook_leases_account_threads` | Crash-recovery leases and separate conversation threads per business number |
| `0008_outbound_delivery` | Transactional outbound queue, unknown send outcomes, durable delivery receipts with RLS |
| `0009_auth_recovery_email` | Encrypted, leased password-recovery email queue |
| `0010_verified_whatsapp_accounts` | Live account ownership proofs and a verified pre-tenant resolver; pinned auth helper search path |
| `0011_conversation_controls` | Durable automation pause/resume revisions, contact consent events, outbound idempotency, and message cursor index |
| `0012_inventory` | Tenant-scoped inventory catalog (products, pricing, stock) with RLS |
| `0013_tracking_roi` | Tracking ROI extension (`spend` event type, value/cost/revenue metadata) |
| `0014_orders` | Commerce orders/sales with attribution, ROI revenue tracking, and inventory hooks (RLS) |
| `0015_followups` | Scheduled follow-up automation settings/state and discovery helper (RLS-safe) |
| `0016_tracking_refunds` | Tracking event support for `refunded` (revenue reversal) |
| `0017_conversation_productivity` | Conversation productivity fields (`tags`, `notes`) |
| `0018_assist_history` | Persisted agent assist snapshots/history per conversation |
| `0019_sla_policies` | Configurable SLA thresholds for attention/operations queues |

## Tenant isolation model

1. The client sends `Authorization: Bearer <access token>` and `X-Org-Id: <uuid>`.
2. The server verifies the token, then checks the user is a member of that org.
3. The request runs inside `withTenantTransaction()`, which sets
   `app.current_org_id` / `app.current_user_id` on the connection.
4. RLS policies then restrict every row to that tenant — even a bug in the
   application layer cannot return another tenant's data.
5. The context is cleared when the connection returns to the pool.

A request with no (or an invalid) tenant context sees **zero** tenant rows.

## Authentication and password recovery

Every JWT-authenticated request checks the referenced session's user ownership,
revocation, and expiry in PostgreSQL. Logout and password reset therefore deny
subsequent requests immediately, rather than waiting for JWT expiry. Already
authorized, in-flight requests are not cancelled. JWT verification only accepts
HS256 with the expected issuer and validated user/session claims.

Refresh rotation uses a single conditional SQL update: concurrent uses of the
same refresh credential have exactly one winner. A revoked or expired session
cannot be refreshed. Clients should serialize refresh requests and submit the
latest refresh token when logging out; consumed refresh tokens remain invalid.

Password change keeps the authenticated device signed in, revokes other
sessions, and invalidates every outstanding reset link. Password reset revokes
**all** sessions and invalidates all reset links. Token consumption, password
updates, revocation, queued-email cancellation, and audit writes commit in one
transaction. Login and password operations lock the user row consistently so
an old-password login cannot create a surviving session after a reset.

`POST /api/v1/auth/forgot-password` atomically creates a 15-minute single-use
token and queues its email. Production returns only `{ "ok": true }`, including
for unknown addresses. Development/test also returns `devResetToken` for local
testing. Reset tokens are hashed in `password_reset_tokens`; queued links are
AES-GCM encrypted using `SECRETS_ENCRYPTION_KEY`.

### Recovery mail configuration

```dotenv
EMAIL_SEND_MODE=smtp
EMAIL_FROM=noreply@example.com
APP_PUBLIC_URL=https://app.example.com
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=your_smtp_username
SMTP_PASSWORD=your_smtp_password
```

Port 587 requires STARTTLS; port 465 normally uses `SMTP_SECURE=true` for
implicit TLS. Certificate verification stays enabled. Production startup
rejects log-only recovery, missing SMTP host/sender, missing explicit encryption
key, or a non-HTTPS public URL. Credentials are optional only for an SMTP relay
that permits unauthenticated submission; username and password must otherwise
be configured together. No credentials are included in this repository.

`src/server.ts` starts a separate recovery-email worker. The Postgres queue
claims jobs with `SKIP LOCKED`, uses two-minute recovery leases, and retries up
to five attempts with exponential backoff capped at 300 seconds. Expired or
consumed links are cancelled. Encrypted payloads are erased on sent, failed,
or cancelled outcomes; provider errors are replaced with a fixed diagnostic
code so reset credentials cannot leak through SMTP error messages.

Development defaults to `EMAIL_SEND_MODE=log`: no network, and no reset link or
recipient in worker logs. Tests mock SMTP and do not send real email. Monitor
`auth_email_jobs.status`, `attempts`, `next_attempt_at`, `last_error`, and
`leased_until` with an operator connection. This is pre-tenant identity data
without RLS, like sessions; do not expose the queue through tenant APIs.

Reset links point to `${APP_PUBLIC_URL}/reset-password#token=...`, using a
configured origin rather than the request Host. **The frontend reset-password
page is not implemented here**: it must read/remove the token fragment and POST
`{ "resetToken": "...", "newPassword": "..." }` to
`/api/v1/auth/reset-password`. SMTP acceptance is not inbox delivery; verify
sender configuration and a real reset flow in staging before launch. SMTP
recovery can deliver duplicate emails after an ambiguous failure, but all
copies use the same expiring, single-use credential.

## WhatsApp channel

1. An admin connects a number with `POST /api/v1/whatsapp/accounts`. The
   per-tenant Graph API access token is encrypted with AES-256-GCM using
   `SECRETS_ENCRYPTION_KEY`; only ciphertext is stored.
2. Meta calls `GET/POST /webhooks/whatsapp` (root, not `/api/v1`). The POST
   verifies `X-Hub-Signature-256` over the **raw** body with
    `WHATSAPP_APP_SECRET`, persists the payload in `webhook_events`, then returns
    200. A worker processes queued payloads. The tenant is resolved before any request context
   exists by the `SECURITY DEFINER` function `whatsapp_org_for_phone()`.
3. Inbound messages are deduplicated on `(organization, provider_message_id)`,
   then the contact, conversation, campaign attribution (WhatsApp referral →
   `campaigns.external_ref`), and tracking events are written in one tenant
   transaction.
4. The AI agent decides a reply plus qualification/handoff outcome. With
   `provider = "fallback"` (or when a configured provider fails) a
   deterministic rule-based agent is used, so the channel keeps working.
5. `WHATSAPP_SEND_MODE=log` records outbound messages without calling Meta.
   Set it to `live` only when real sending is intended.

### Verified account connection

Live connection/update requires `phoneNumberId`, `wabaId` (both numeric Meta
IDs), and an access token. Before any database activation, the API:

1. Inspects the token using Meta's `debug_token` with the platform app credentials.
2. Requires a valid, unexpired token issued for `WHATSAPP_APP_ID`, with both
   `whatsapp_business_management` and `whatsapp_business_messaging` permissions.
3. Lists that token's accessible phone numbers in the supplied WABA and requires
   the exact phone ID. Pagination is bounded; paging URLs are never followed.
4. Stores `verified_at` / `verified_app_id` and Meta's display phone, not a
   caller-supplied display identity. Verification success is included in audit metadata.

Configure `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, and `WHATSAPP_VERIFY_TOKEN`
before enabling live mode. Meta credential requests only target
`https://graph.facebook.com`; custom Graph hosts and redirects are rejected.
Verification failures do not reserve a phone ID or overwrite an existing
verified token. A phone already registered to another tenant remains unavailable,
even if the caller independently has Meta access to it.

Account responses include `verified` and `verifiedAt`. In log mode, fixtures may
connect without network checks, but these are **unverified**, not live-capable.
Live inbound resolution and outbound account selection require a verification
proof for the currently configured platform app. Changing app IDs invalidates
eligibility until the account is verified again.

**Migration/cutover:** existing accounts are deliberately not grandfathered in.
After applying migration 0010, reconnect each real account in live mode with its
WABA ID and valid token before accepting live traffic. Unverified active mappings
cause inbound queue retries/dead-lettering rather than silently routing messages;
their raw webhook data remains stored. Outbound intents targeting unverified
accounts fail closed. Normal re-verification is done through the existing
`POST /api/v1/whatsapp/accounts` endpoint. This is onboarding verification, not
continuous token-health monitoring or automatic WABA subscription management.

Agent endpoints: `GET /api/v1/conversations`,
`GET /api/v1/conversations/:id?limit=&cursor=`, `GET /api/v1/conversations/:id/assist`,
`GET /api/v1/conversations/:id/assist/history`, `GET /api/v1/conversations/:id/orders`, `PATCH /api/v1/conversations/:id`,
`POST /api/v1/conversations/:id/reply`, `POST /api/v1/conversations/:id/assist/reply`,
`POST /api/v1/conversations/:id/template`, `POST /api/v1/conversations/:id/media`,
`POST /api/v1/conversations/:id/handoff`, `POST /api/v1/conversations/:id/resume`,
`POST /api/v1/conversations/:id/close`.

`PATCH /api/v1/conversations/:id` supports `tags`, `notes`, and `assignedUserId`. `POST /api/v1/conversations/:id/assist/reply` sends an agent-chosen (e.g. suggested) reply through the normal safeguarded reply pipeline (consent, service window, idempotency, account checks, queueing) and records assist-origin audit metadata.

`GET /api/v1/conversations/:id` returns recent messages newest-first with `nextCursor` for older pages. `GET /api/v1/conversations/:id/assist` returns LLM-backed (with deterministic fallback) agent assistance: `summary`, `intent`, `confidence`, `nextBestAction`, and `suggestedReplies[]` using recent conversation context, campaign/inventory context, and current AI config, and persists each generation as a snapshot (returned as `snapshotId`). `GET /api/v1/conversations/:id/assist/history?limit=` lists persisted assist snapshots. `POST /api/v1/conversations/:id/assist/reply` can include `snapshotId`/`suggestionIndex` to link the sent reply to a snapshot. Outbound write endpoints accept an optional `Idempotency-Key` header: the same key replays the same message (`200`), while reusing a key for a different payload returns `409 Conflict`.

Handoff durably pauses AI automation (`automationPaused`) and increments `automationRevision`; unsent AI jobs are cancelled while in-flight/sending/unknown outcomes are preserved. AI automation only restarts after an explicit `POST /api/v1/conversations/:id/resume`.

Contact consent is contact-wide within the organization (`unknown` / `opted_in` / `opted_out`). A WhatsApp `STOP` message records an opt-out event, cancels unsent outbound jobs, and blocks AI/agent sends; later inbound messages do not auto opt-in. Restoring consent requires recorded evidence:

- `GET /api/v1/contacts` (permission `contact:read`)
- `GET /api/v1/contacts/:id/consent` (permission `contact:consent`)
- `PATCH /api/v1/contacts/:id/consent` with `{ "status": "opted_in" | "opted_out", "reason": "...", "evidence": "..." }` (`evidence` required for `opted_in`) 

Templates require explicit `opted_in` consent; free-form replies/media inside an open service window are still blocked for opted-out contacts. Dispatch-time checks revalidate account state, service window, consent, and automation state before any external send. Reply APIs return a queued message record, not delivery confirmation.

### Routing, templates, and media

Each conversation is tied to the business number that received the message.
The same contact messaging two numbers gets two independent threads. Only
legacy conversations without an account use the first active account as a fallback;
an inactive linked account fails closed rather than sending from the wrong number.

Free-form text **and media** require a recent inbound message within
`WHATSAPP_SERVICE_WINDOW_HOURS` (default 24). Delayed/replayed webhooks do not
reset the window: the service uses Meta's timestamp, not processing time.
Closed windows return HTTP 400 with code `WHATSAPP_WINDOW_CLOSED`. AI replies
outside the window remain drafts. Sending a template does not reopen the window.

Additional endpoints (normal JWT + org header and conversation permissions):

| Endpoint | Body / behavior |
| --- | --- |
| `POST /api/v1/conversations/:id/template` | `{ "name": "hello_world", "languageCode": "en_US", "components": [] }`; requires an approved Meta template in live mode; allowed outside the window |
| `POST /api/v1/conversations/:id/media` | `{ "type": "document", "link": "https://example.com/guide.pdf", "caption": "Guide", "filename": "guide.pdf" }` |
| `GET /api/v1/conversations/:id/media/:mediaId` | Tenant-authorized attachment download, or 404 if bytes are unavailable |

Outbound types: `image`, `audio`, `video`, `document`. Audio cannot have a
caption; only documents accept `filename`. Meta fetches the supplied HTTPS URL.
Inbound images/audio/video/documents/stickers expose metadata in each message's
`media` array. Captions are passed as text to the AI (no vision/transcription yet).
In live mode, Graph media is downloaded to `MEDIA_STORAGE_DIR` (default
`./storage/media`). Downloads are bounded by `MEDIA_MAX_BYTES` (default 25 MB),
reject redirects/unapproved hosts, and stored paths cannot escape the root.
Failed downloads preserve the message and metadata but do not automatically retry
the binary download. In log mode, no Meta requests are made and no media is downloaded.
Production instances need shared persistent media storage or sticky routing for downloads.

Text, template, media, and MCP replies now return a durable message with
`status: "queued"` (agent REST endpoints still return HTTP 201). This confirms
creation, **not delivery**. Fetch the conversation again to observe `sent`,
`delivered`, `read`, `failed`, or `unknown`. AI auto-replies use the same outbox;
AI drafts never enter the send queue.

### Durable webhook worker

`src/server.ts` starts a combined inbound/outbound worker every
`WEBHOOK_WORKER_INTERVAL_MS` (default 2000).
The Postgres queue deduplicates identical raw payloads and claims jobs using
`FOR UPDATE SKIP LOCKED`. Failures use exponential backoff (capped at 300 seconds)
and stop at `WEBHOOK_MAX_ATTEMPTS` (default 5) with status `dead`.
Two-minute leases refreshed every 30 seconds recover abandoned processing jobs
after crashes, with lease tokens fencing stale completion updates. Graceful
shutdown waits for the active worker batch.

Monitor `webhook_events.status`, `attempts`, `last_error`, `next_attempt_at`, and
`leased_until` with an operator database connection. There is no public queue
management/replay endpoint yet. Raw webhooks are platform-level, pre-tenant data
without RLS; restrict database access and configure retention for payload PII.
Message-ID deduplication handles normal provider retries. Inbound processing is
**at-least-once**; AI outbound intents commit in the same transaction as their
inbound message, so webhook retries cannot send an AI reply inline twice.

### Outbound delivery reliability

`outbound_jobs` stores the pinned receiving account, recipient, payload, and a
unique message reference in the same tenant transaction as the message. It never
stores access tokens. The worker claims jobs under tenant RLS with `SKIP LOCKED`,
then rechecks the account, recipient opt-out, and free-form service window.
The `sending` boundary commits **before** HTTP; no database transaction stays
open while waiting for Meta.

| Outcome | Behavior |
| --- | --- |
| Worker crashes while merely `claimed` | Two-minute lease expires; another worker can safely reclaim it |
| Meta returns HTTP 429 | Retry with exponential backoff, capped at 300 seconds and five attempts |
| Definite rejection (other HTTP 4xx) | Mark failed; do not retry automatically |
| Timeout/network error, HTTP 5xx, or unreadable acceptance | Mark `unknown`; **never auto-resend** |
| Worker crashes during send or before acceptance commits | Lease expiry marks `unknown`, not another send |
| Meta accepts with a message ID | Mark sent; record `message_sent` once |

All sends include the durable message ID in `biz_opaque_callback_data` so signed
status webhooks can resolve ambiguous outcomes. Receipts are persisted even if
they arrive before the send response. Provider-ID matching also reconciles early
receipts without callback data after acceptance is recorded. Duplicate receipts
are deduplicated; late `sent`/`failed` events cannot regress `delivered` or `read`.
Provider failure details remain in `whatsapp_delivery_receipts.errors`.

Both outbound jobs and receipts use FORCE RLS. The narrowly scoped
`outbound_due_organizations()` SECURITY DEFINER function only discovers tenant IDs
for the worker (like the existing phone resolver, its migration owner must have
the required RLS-bypass privileges). Payload reads and mutations use tenant context.

Monitor `outbound_jobs.status`, `attempts`, `last_error`, and `leased_until`.
An `unknown` send may already have reached the recipient: wait for a correlated
receipt or investigate with Meta before deliberately creating another message.
There is no automatic or public force-retry endpoint for unknown sends.
This trades automatic recovery of uncertain sends for lower duplicate risk;
it does **not** promise exactly-once delivery. Repeating an agent POST creates
a new message, so callers must not blindly repeat requests after timeouts.

## Inventory

Tenant-scoped product/inventory catalog so the AI can answer with accurate availability and pricing.

- `GET /api/v1/inventory?search=&status=&inStock=&limit=&offset=` (`inventory:read`)
- `POST /api/v1/inventory` (`inventory:manage`)
- `GET /api/v1/inventory/:id` (`inventory:read`)
- `PATCH /api/v1/inventory/:id` (`inventory:manage`)
- `DELETE /api/v1/inventory/:id` (`inventory:manage`)

Items support `name`, `sku`, `description`, `category`, `unitPriceCents`, `currency`, `stockQuantity`, `trackStock`, `status` (`active|inactive|archived`), and `attributes`. Active inventory is injected into the AI agent context (WhatsApp auto-replies and `POST /api/v1/ai/test`) so responses can reflect current stock/pricing; the agent is instructed not to invent unavailable items or prices.

## Orders & revenue attribution

Commerce primitives for linking sales to contacts, campaigns, conversations, and leads.

- `GET /api/v1/orders?status=&contactId=&campaignId=&conversationId=&limit=&offset=` (`inventory:read`)
- `POST /api/v1/orders` (`inventory:manage`)
- `GET /api/v1/orders/:id` (`inventory:read`)
- `PATCH /api/v1/orders/:id` (`inventory:manage`)
- `GET /api/v1/contacts/:id/orders` (`contact:read`) — orders linked to a contact
- `GET /api/v1/conversations/:id/orders` (`conversation:read`) — orders linked to a conversation
- `GET /api/v1/contacts/:id/journey` (`contact:read`) — per-contact journey timeline (tracking events, leads, orders, conversations) with summary and attribution confidence signals

Orders contain line items (`items[]`) that can reference inventory products (`inventoryItemId`) to fill name/SKU/price defaults. Creating or transitioning an order to `paid`/`fulfilled` can:
- attribute conversion revenue to the campaign/contact/lead via an idempotent `tracking_events` `converted` event (`valueCents = totalCents`, metadata includes `source: "order"`),
- mark attributed campaign lead(s) as `converted`, and
- optionally decrement tracked inventory (`adjustInventory`, default `true`).

Transitioning from a revenue status to `cancelled`/`refunded` with `adjustInventory` restocks adjusted tracked inventory and records an idempotent `tracking_events` `refunded` reversal (netted out of campaign ROI revenue). Moving back to a revenue status restores attribution. Revenue attribution is a first closed-loop primitive (lead status is not automatically rolled back on reversal).

## Operations

- `GET /api/v1/operations/attention?limit=` (`conversation:read`) — prioritized "needs attention" queue combining pending handoffs, unanswered inbound conversations, hot leads, stale open conversations, and underperforming active campaigns, with suggested actions, summary counts, assignment context, and SLA state (`ok`/`due_soon`/`overdue`) for conversation items. SLA thresholds are configurable via AI config (`sla.replyDueMinutes`, `sla.replyOverdueMinutes`, `sla.handoffOverdueMinutes`) and overdue/unassigned cases are surfaced with escalation hints. Also available as MCP tool `get_attention_queue`.

## AI configuration

`GET/PUT /api/v1/ai/config` and `POST /api/v1/ai/test` (all require the
`ai:manage` permission). Providers: `fallback`, `openai`, `anthropic`,
`gemini`, `ollama`. Provider API keys are write-only, encrypted at rest, and
never returned (`hasApiKey` is exposed instead). These are model API
connections; consumer plans such as ChatGPT Plus, Claude Pro, or Google AI Pro
are not API credentials for NEXUS. ChatGPT plan sharing requires an approved
participating integration, while Claude and Gemini API usage use their own
developer billing/credentials. NEXUS does not reuse browser or CLI login
tokens.

Optional follow-up automation can be configured in the same payload (`followup` in responses): `followupEnabled`, `followupDelayMinutes`, `followupMaxAttempts`, `followupTemplateName`/`followupTemplateLanguage` (for out-of-window nudges, requires opted-in consent), and `followupText` (for in-window nudges). When enabled, the worker periodically queues follow-up reminders for eligible stale/unanswered conversations (not opted out, not paused/handoff/closed, cooldown/max-attempt limited), respecting consent and WhatsApp service-window/template rules, with audit records and outbound queueing.

### AI network destination policy

Tenants cannot choose arbitrary provider hosts. Operators configure exact base
URL allowlists, which default to OpenAI and Anthropic's official HTTPS endpoints:

```dotenv
LLM_OPENAI_BASE_URLS=https://api.openai.com
LLM_ANTHROPIC_BASE_URLS=https://api.anthropic.com
LLM_GEMINI_BASE_URLS=https://generativelanguage.googleapis.com
LLM_OLLAMA_BASE_URLS=
LLM_PRIVATE_BASE_URLS=
```

Comma-separated custom gateways are allowed only when listed under the relevant
provider. Credentials, query strings, fragments, and encoded paths in base URLs
are rejected. No wildcard host matching is used. Clear `baseUrl` when switching
to the non-network `fallback` provider.

Private endpoints need **two** operator approvals. For example, to deliberately
permit a shared local Ollama instance:

```dotenv
LLM_OLLAMA_BASE_URLS=http://127.0.0.1:11434
LLM_PRIVATE_BASE_URLS=http://127.0.0.1:11434
```

Ollama is otherwise disabled, including its old implicit localhost default.
Only approve services intended for every tenant authorized to configure AI;
do not list internal management or metadata endpoints.

Both configuration writes and actual adapters enforce the policy, so previously
stored unsafe URLs cannot bypass it. Before connecting, all DNS answers are
checked for private/reserved IPv4/IPv6 addresses; the socket is pinned to the
validated address while retaining the original TLS hostname. This avoids a
separate unchecked DNS lookup after validation. Private/reserved destinations
require the exact private approval above; public destinations always require
HTTPS. Redirects are never followed, TLS certificate checks remain enabled,
responses are capped at 2 MB, and DNS/HTTP deadlines are enforced. Provider
errors do not echo raw response bodies or URLs into fallback logs. No outbound
proxy-environment forwarding is used by this transport.

### Production startup checks

Before the server listens or starts workers, production requires:

- An explicit `APP_DATABASE_URL` with a different role from the migration URL.
- A runtime role without superuser, BYPASSRLS, role/database creation,
  replication, privileged role memberships, public-schema/database CREATE,
  or application-table ownership capabilities.
- Required tenant tables with FORCE RLS enabled, and pre-tenant helper functions
  with protected ownership, pinned search paths, and sufficient RLS-bypass access.
- A strong JWT secret (at least 48 characters), a valid random 32-byte encryption
  key, and no `DEV_API_KEY` or disabled TLS certificate verification.
- Live WhatsApp mode, a numeric app ID, the actual 32-hex-character Meta app
  secret, a webhook verification token, and the fixed official Graph URL.
- The production SMTP/HTTPS recovery configuration described above.

These checks use the restricted runtime connection, not the migration connection,
and do not change database privileges automatically. Apply migrations using an
appropriate owner role first. The local development role is checked in the
boundary test suite, but startup enforcement is production-only; development
still supports explicit no-network log-mode fixtures. Verification tests mock
Meta, and AI transport tests use a local stub server rather than live providers.

## Marketing tracking & ROI

Campaigns: `GET/POST /api/v1/campaigns`, `GET/PATCH/DELETE /api/v1/campaigns/:id`,
`GET /api/v1/campaigns/overview?days=&limit=` (ranked performance + suggestions),
`GET /api/v1/campaigns/:id/stats`, `GET /api/v1/campaigns/:id/insights?days=` (stats, trend, suggestions),
and `GET /api/v1/campaigns/:id/leads`.

Server-to-server events: `POST /api/v1/track` with `Authorization: Bearer nx_...` and the `tracking:write` scope. Events are idempotent when `externalId` is supplied. Event types: `impression`, `click`, `lead`, `message_sent`, `reply`, `qualified`, `handoff`, `converted`, `spend`, `refunded`.

Include `valueCents` (and optional `currency`) to connect ads → chat → sales:
- `spend`: ad/channel cost in cents
- `converted`: attributed revenue/value in cents
- `refunded`: revenue reversal/value in cents (subtracted from ROI revenue)
- `click`/`impression`: optional `costCents` in metadata or `valueCents` for cost tracking

`/stats`, `/insights`, and `/overview` report ROI metrics (`roi.spendCents`, `roi.revenueCents`, `roi.roas`, `roi.costPerLeadCents`, `roi.costPerConversionCents`, `roi.revenuePerLeadCents`) and generate ROI-aware suggestions when enough data is present. This is a first closed-loop step; direct ad-network spend/revenue sync is a future integration.

## Third-party access (API keys + MCP)

API keys are opaque `nx_` tokens (256 bits). Only their SHA-256 hash is
stored; the plaintext is returned once at creation. Manage them with a normal
JWT session at `GET/POST /api/v1/api-keys` and `DELETE /api/v1/api-keys/:id`
(`api_key:manage`). Scopes: `campaigns:read`, `campaigns:write`,
`conversations:read`, `conversations:write`, `contacts:read`,
`tracking:write`.

Creation accepts optional `expiresAt` (future ISO timestamp, or null for no expiry).
Expired/revoked keys cannot authenticate. `GET /api/v1/api-keys` reports expiry,
revocation, and last-use timestamps without returning secrets.
`POST /api/v1/api-keys/:id/rotate` atomically issues a replacement and revokes the
old key. The optional `{ "expiresAt": "..." }` overrides expiry; omitting it
preserves expiry, and null removes it. Name/scopes are preserved. The new token
is returned only once. Key listing, revocation, and rotation explicitly enforce
organization ownership because `api_keys` is a pre-authentication table without RLS.

Scopes: `campaigns:read`, `campaigns:write`, `conversations:read`, `conversations:write`, `contacts:read`, `tracking:write`, `inventory:read`, `inventory:manage`.

The MCP server is JSON-RPC 2.0 over `POST /mcp` (root), authenticated with
the same API key. Supported methods: `initialize`,
`notifications/initialized`, `ping`, `tools/list`, `tools/call`. Tools:
`list_campaigns`, `create_campaign`, `update_campaign`,
`get_campaign_stats`, `get_campaign_insights`, `compare_campaigns`, `list_leads`,
`search_contacts`, `list_conversations`, `get_conversation`, `get_conversation_assist`,
`get_attention_queue`, `send_whatsapp_reply`, `track_event`, `list_orders`, `get_order`,
`create_order`, `update_order`. Each tool checks its own scope, and every query runs under the
API key's tenant via RLS.

MCP transport supports JSON or POST response SSE (`Accept: text/event-stream`)
with `event: message` / `data:` framing. `initialize` returns `Mcp-Session-Id`;
send that header on subsequent requests. Sessions are scoped to the API key and
organization, expire after one idle hour, and can be ended with `DELETE /mcp`.
Unknown/expired sessions return 404. Clients omitting the header retain stateless
compatibility. Notifications return empty HTTP 202 responses. Supported protocol
versions: `2025-06-18`, `2025-03-26`, `2024-11-05` (unknown versions negotiate
`2025-06-18`). Browser Origins must be listed in comma-separated
`MCP_ALLOWED_ORIGINS`; by default all Origin-bearing requests are denied, while
native clients without Origin remain allowed.

Sessions are bounded, in-memory, and lost on restart; multi-instance deployments
need sticky routing or stateless clients. SSE responses close after one result;
resumable streams, server-push notifications, and GET SSE are not implemented
(`GET /mcp` returns 405).
# Workspace WhatsApp sending and receiving controls

For GA4, Google Ads Manager, Meta Ads, and conversion mapping setup, see [Marketing integration setup](docs/MARKETING_SETUP.md) or open `/ads/configuration`. Provider access checks and local conversion previews are implemented; live sync, conversion uploads, and ad publishing are not enabled by saving credentials.

Owners/admins can use **Settings → WhatsApp → WhatsApp sending & receiving** to enable real sending, return to simulation, or pause/resume receiving. These settings are workspace-scoped, audited, and take effect without editing `.env` or restarting. Real sending requires an active account verified for the current Meta app. New manual replies and enabled AI auto-replies use the selected mode; old simulated messages are not replayed. Meta's recipient, consent, template, window, and billing rules still apply.

`WHATSAPP_SEND_MODE` remains the fallback for workspaces without saved controls. Simulation is labeled **Simulated—not delivered** in Inbox, including historical `log_` messages. A real `sent` message means Meta accepted it, not that the recipient received it; delivery/read receipts provide that confirmation.

Pausing receiving returns HTTP 503 with Retry-After to authenticated webhook deliveries. Meta retries only for a limited period, so long pauses can lose events. Already captured events can still be processed. Enabling receiving does not configure Meta subscriptions or start an HTTPS tunnel.

Migration: `0031_whatsapp_controls.sql`. API: owner/admin-only `GET/PUT /api/v1/whatsapp/controls`, body `{ "sendMode": "log" | "live", "receiveEnabled": true | false }`.
