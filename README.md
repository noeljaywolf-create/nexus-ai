# NEXUS AI

**A governed AI workspace for customer conversations, business operations, and marketing performance.**

NEXUS brings customer messages, AI assistance, human handoffs, inventory, orders, campaigns, and connected analytics into one multi-tenant application. Its core principle is simple: automate routine work without losing control of customer data or external actions.

> **Project status:** active development, **not a production-ready autonomous chatbot**. Core CRM and WhatsApp workflows are implemented; live delivery requires eligible provider accounts, explicit workspace controls, and deployment configuration. GA4, Search Console, and Meta Ads have read-only connectors. Several other integrations remain explicit scaffolds—not production-complete connectors.

### What is real, and what is not

- The Shared Inbox, tenant-scoped conversations, assignments, order links, and guarded WhatsApp processing are application workflows. Their existence does **not** prove an AI provider can reply accurately or within the inbound deadline.
- The Inbox displays tenant-scoped records from the API. Linked orders are recorded through the order workflow; a conversation link does not by itself prove payment, inventory reservation, or WhatsApp delivery. The browser-only retailer fixture and its screenshots have been removed.
- **AI provider model (current):** providers are developer-configured routes in one catalogue (`src/config/provider-catalogue.ts`, served at `GET /ai/provider-catalogue`); tenants pick a provider + model and paste their own key — they never type a server URL. The deployment default for new workspaces is **Groq**; the local Ollama agent remains selectable per workspace. Per-workspace chat config lives in one row (`ai_configs`); capability rows only override copy/image/video. Auto-reply activates only after a live provider probe against the saved config, and every LLM call is metered (`ai_usage_events`) against a per-workspace monthly token budget (default 5M, `AI_BUDGET_TOKENS_PER_ORG_PER_MONTH`) plus a per-org inbound hourly cap — one tenant's abuse cannot consume another tenant's quota. Transactional questions (stock/price/delivery/refunds) always require human review. Recheck workspace settings before operating; stored provider keys from before a server-key rotation must be re-entered (`keyError` in Settings).
- Incoming stock, price, reservation, delivery, and refund enquiries require human review even if an LLM returns valid JSON. That guard is not a substitute for verified inventory grounding, latency testing, and repeatable factual evaluation. **Do not enable live auto-reply merely because a model is installed.**

## The problem

Small teams often manage conversations in one tool, sales and stock in another, and marketing results in several dashboards. Context gets lost between them. Adding an AI chatbot alone does not solve ownership, consent, delivery failures, or the risk of an automated action happening at the wrong time.

NEXUS connects these workflows around a shared customer record:

- **Respond with context:** help staff answer using conversation history, approved knowledge, and inventory.
- **Keep humans in control:** persist handoffs, pause automation, and require explicit resumption.
- **Connect service to outcomes:** link conversations, leads, orders, revenue, and campaigns.
- **Reduce setup friction:** let workspace admins sign in with Google or Meta and select accessible assets rather than paste tokens.
- **Make automation accountable:** use permissions, approval policies, delivery states, and audit records instead of treating every API success as a completed business action.

## What is implemented

| Area | Current capability |
| --- | --- |
| Customer workspace | Organizations, memberships, role-based permissions, contacts, conversation inbox, assignment, notes, tags, and consent history |
| AI assistance | Reply generation, staff suggestions, qualification, handoff, approved knowledge, inventory context, and configurable model providers |
| WhatsApp | Verified account setup, signed inbound webhooks, durable processing, outbound queue, delivery receipts, templates, media, and policy-aware follow-ups |
| Operations | Attention queues, configurable SLA signals, inventory, orders, and tracked revenue attribution |
| Exception workspace | Read-only conversation exceptions with evidence, priority, owner filters, safe next steps, and direct Inbox review links; existing lead/campaign attention remains available |
| Guided onboarding | Retail, service-business, and general guides; workspace-derived readiness checks and clearly labelled static walkthroughs without enabling live actions |
| Governance | Approval workflows, audit events, scoped API keys, and authenticated MCP tools |
| Google Analytics | OAuth connection, property discovery, processed GA4 metrics, page paths/titles, events, acquisition breakdowns, period selection, and cache-bypassing refresh |
| Search Console | OAuth connection, site discovery/selection, and read-only search performance; requires the Search Console API enabled in the operator's Google project |
| Meta Ads | Separate platform app credentials, `ads_read` OAuth, ad-account discovery/selection, and read-only performance reports |

### Deliberate limits

- WhatsApp Embedded Signup is a **foundation flow**, not verified public customer onboarding. Meta configuration, permissions, reviews, webhook reachability, and account eligibility still apply. Number registration is not automatic.
- Messenger and Instagram inbound can support **AI drafts and handoffs**; live outbound adapters are not enabled.
- Google Ads live reporting and BigQuery querying are **scaffold-only**.
- Meta CAPI provides a consent-gated, **dry-run-by-default** test endpoint. Explicit `dryRun=false` can contact Meta; there is no automatic conversion uploader or durable CAPI deduplication pipeline.
- Ad publishing and budget changes are not live provider integrations. Prepared plans and approval records must not be confused with executed campaigns.
- GA4 reports are **processed analytics, not realtime tracking**. Refresh requests the latest data Google has processed; it cannot remove Google's processing delay or repair a missing website tag.

## Tech stack

| Layer | Technology | Role |
| --- | --- | --- |
| Web | Next.js 14 App Router, React 18, TypeScript | Workspace UI and guided setup |
| Styling | Tailwind CSS 3, local Geist fonts | Responsive interface without a component-library dependency |
| API | Node.js 24, Fastify 5, strict TypeScript | Modular REST API, webhooks, and MCP endpoints |
| Validation | Zod 4 | Boundary validation and configuration schemas |
| Data | PostgreSQL 17, `pg`, SQL migrations | Relational records, transactions, tenant isolation, and durable jobs |
| Authorization | Session-backed JWTs, RBAC, scoped API keys, PostgreSQL RLS | User, tool, and tenant access controls |
| Background work | PostgreSQL queues and Node.js workers | Webhook processing, outbound dispatch, follow-ups, and recovery mail |
| AI | Catalogue-driven providers (local Ollama default route, OpenAI, Anthropic, Gemini, Groq, OpenRouter, OpenAI-compatible, Runway media), deterministic fallback | One developer-configured route table; tenants BYOK per workspace |
| Integrations | Google OAuth/APIs, Meta Graph API, Nodemailer | Analytics, messaging, and recovery email |
| Tooling | npm, `tsx`, TypeScript compiler, Node assertions | Development, builds, and regression tests |

See [Technology decisions](docs/TECH_STACK.md) for the trade-offs. Redis, Kafka, a vector database, and an ORM are **not required by the current implementation**.

## Architecture

```text
Next.js workspace / REST clients / MCP clients
                     |
          Fastify authentication + permissions
                     |
     Domain services + tenant-scoped transactions
                     |
         PostgreSQL records, RLS, and queues
                     |
        Workers + provider-specific adapters
                     |
          Meta / Google / configured AI / SMTP
```

Signed webhooks enter a durable queue before asynchronous processing. Outbound WhatsApp work is committed before dispatch, then reconciled with provider receipts. Analytics connectors are read-only and separate from message delivery.

## Difficult engineering problems—and how I approached them

1. **Preventing cross-tenant access on pooled database connections.** I separated the migration owner from the runtime role and applied transaction-local tenant context with PostgreSQL RLS. Tenant context is cleared when a connection returns to the pool. Regression tests exercise missing and cross-organization context.
2. **Handling uncertain message delivery without blindly sending duplicates.** I used a transactional outbox, leased jobs, idempotency keys, and durable receipts. A timeout after a send becomes `unknown`, not an automatic resend. This is at-least-once processing with duplicate-risk controls—not an exactly-once delivery claim.
3. **Making human handoff durable.** I modelled automation pause/resume as persisted state with a revision. Handoff cancels eligible unsent AI work, while dispatch rechecks consent, account state, and the service window. A later inbound message does not silently resume automation or restore consent.
4. **Turning provider setup into a usable connection flow.** I separated operator-owned app credentials from workspace-owned grants, used signed expiring OAuth state, encrypted stored tokens, and added asset discovery. Google property/site selection and Meta account selection happen before verification rather than producing missing-field errors.
5. **Making analytics truthful.** I split GA4 totals to respect the API's ten-metric limit, kept dimensions as text, fixed date formatting and period propagation, and exposed refresh/cache behaviour. Report errors, limited breakdowns, and provider processing delays stay visible rather than being presented as complete realtime data.

Implementation paths, failure modes, and remaining work are documented in [Engineering notes](docs/ENGINEERING.md).

## Run locally

### Prerequisites

- Node.js 24 and npm
- PostgreSQL 17, with an owner connection for migrations
- A separate restricted application role

### Local AI operator setup (optional)

Install Ollama **on the API host**, then download a chat model appropriate for that host's RAM (for example `ollama pull qwen2.5:3b` on an 8 GB machine). Confirm `ollama list` includes the model. Approve the exact loopback endpoint in the API host's `.env`:

```text
LLM_OLLAMA_BASE_URLS=http://127.0.0.1:11434
LLM_PRIVATE_BASE_URLS=http://127.0.0.1:11434
```

Restart the API so it reads the updated allowlists. A workspace user can then use **Settings → Connect AI** (provider step): select “Local agent (Ollama on this server)”, find installed models, pick one, save, run the dry-run test, then turn on automatic replies. Installing a model never selects it for a workspace or enables automatic WhatsApp replies. Activation remains an explicit user action after a successful provider check, subject to consent, handoff, and WhatsApp-window rules. A cloud API cannot reach Ollama on the user's laptop unless the operator has provisioned and approved an endpoint reachable from that API host.

### 1. Install and configure

```powershell
npm ci
npm --prefix web ci
Copy-Item .env.example .env
Copy-Item web/.env.example web/.env.local
```

Set the values in `.env` before running migrations:

- `DATABASE_URL`: database owner, used only for migrations/admin work.
- `APP_DATABASE_URL`: restricted `nexus_app` role, **the same database** as `DATABASE_URL`.
- `JWT_SECRET`: randomly generated secret; use at least 48 characters.
- `SECRETS_ENCRYPTION_KEY`: random 32-byte key, encoded as 64 hexadecimal characters or base64.
- `PORT=3002`, `APP_PUBLIC_URL=http://127.0.0.1:3001`, and `API_PUBLIC_URL=http://127.0.0.1:3002` for this local setup.
- Keep `WHATSAPP_SEND_MODE=log` and `EMAIL_SEND_MODE=log` during development.

Generate secrets locally; never commit or paste them into an issue. `.env.example` contains placeholders only.

### 2. Create the database and apply migrations

```powershell
createdb -U postgres nexus_ai
psql -U postgres -d nexus_ai -f sql/setup-app-role.sql
```

The role setup script uses a **development placeholder password**. Change it locally before use (for example, with `\password nexus_app` inside `psql`) and update `APP_DATABASE_URL` to match. Create the role before migrating because migrations grant privileges to it.

```powershell
npm run migrate
```

Migrations are versioned through `0046_meta_publishing_controls` and recorded in `schema_migrations`. Do not point migrations at a different database or grant schema-changing permissions to the runtime role.

### 3. Start both services

API terminal:

```powershell
npm run dev
```

Web terminal:

```powershell
npm --prefix web run dev -- --port 3001
```

- Web: <http://127.0.0.1:3001>
- API health: <http://127.0.0.1:3002/health>
- REST base: `http://127.0.0.1:3002/api/v1`

Register a workspace in the web app. A deterministic AI fallback is available without external model credentials. Log mode prevents live WhatsApp/email delivery, but explicit provider connection and verification actions can still make read-only network calls.

Open **Guided setup** (`/onboarding`) to explore retail, service, or general workflows. Profile selection is visit-only; progress is derived from saved workspace records, and the walkthrough is a static sample—not a provider or AI test. Staff can create linked draft orders and record outcomes from Inbox; recording a payment status does not charge a customer.

## Connect providers

The **operator configures the platform app once**; workspace admins sign in, approve access, and choose assets. Provider reviews and business/account restrictions are separate from NEXUS configuration and cannot be bypassed in code.

- Google: configure OAuth credentials, exact callback URLs, and the required Analytics/Search Console APIs.
- Meta Ads: configure `META_ADS_APP_ID` and `META_ADS_APP_SECRET`; request `ads_read` only. WhatsApp credentials remain separate.
- Use public HTTPS callbacks where providers require them. Development tunnels are temporary infrastructure, not production deployment.

Detailed instructions: [Integration setup](docs/MARKETING_SETUP.md).

## Quality checks

```powershell
npm run build
npm run test:unit
npm --prefix web run typecheck
npm --prefix web run lint
```

**Validation scope:** CI covers the backend build, isolated tests, frontend typecheck, and three workflow HTTP/PostgreSQL E2E suites on disposable databases. Frontend lint and production build also pass locally; run the database suites against a disposable database before deploying.

`test:unit` uses mocked provider responses and does not require a running database. Configure the required environment variables first, even for tests that import the application configuration.

Database integration suites cover tenancy, auth, delivery, consent, handoff, approvals, and operational workflows:

```powershell
npm run test:all
npm run test:marketing-configuration
npm run test:whatsapp-setup
```

Use a **dedicated disposable test database**, migrate it first, and keep delivery modes set to `log`. Do not run database suites against customer or production data. See [Operations and testing](docs/OPERATIONS.md) for limits and deployment checks.

## Repository map

```text
src/modules/       Domain routes, services, schemas, and adapters
src/middleware/    Authentication, permissions, rate limiting, API-key checks
src/config/        Environment validation and startup/network policies
src/workers/       Durable webhook/outbound and recovery-mail workers
sql/               Database setup and versioned migrations
scripts/           Migration tools, diagnostics, and regression suites
web/src/           Next.js workspace application
docs/              Architecture, engineering, integration, and operations guides
```

## Documentation

- [Technology decisions](docs/TECH_STACK.md)
- [Engineering notes](docs/ENGINEERING.md)
- [Operations and testing](docs/OPERATIONS.md)
- [Integration setup](docs/MARKETING_SETUP.md)
- [Integration security and limitations](docs/MARKETING_SECURITY.md)
- [Frontend development](web/README.md)
- [Contributing](CONTRIBUTING.md)
- [Security reporting](SECURITY.md)

## License

[ISC](LICENSE).
