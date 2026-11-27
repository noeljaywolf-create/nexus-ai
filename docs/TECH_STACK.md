# Technology decisions

This document describes the stack implemented in the repository, not a proposed cloud architecture.

## Web application

**Next.js 14, React 18, TypeScript, Tailwind CSS 3.** The App Router organizes workspace pages; client components provide the interactive inbox, configuration, and reporting flows. The frontend calls the Fastify API directly through a shared REST client. It is not a backend-for-frontend architecture today.

Tailwind keeps styling close to the components without adding a large component framework. Locally bundled Geist fonts avoid a runtime font-service dependency. Frontend and API packages have separate lockfiles and TypeScript versions; install and validate both.

## API and validation

**Node.js 24, Fastify 5, strict TypeScript, Zod 4.** Fastify handles HTTP routes, lifecycle hooks, webhooks, and MCP transport. Domain modules group routes, schemas, and business logic. Zod validates external inputs before service operations; strict TypeScript catches internal contract mismatches, including optional-property semantics.

This is a **modular monolith**, not a microservice deployment. That keeps transaction boundaries and local development manageable while leaving provider adapters and worker entry points explicit.

## Persistence and background work

**PostgreSQL 17 and `pg`, without an ORM.** Parameterized SQL makes row locks, conditional updates, RLS context, advisory locks, and queue leases visible in the implementation. Schema changes are ordered SQL migrations tracked in `schema_migrations`.

Two connections serve different responsibilities:

| Connection | Responsibility |
| --- | --- |
| `DATABASE_URL` | Owner connection for migrations and administrative setup |
| `APP_DATABASE_URL` | Restricted non-owner connection for API and worker execution |

Both must target the same database. A table-owning or privileged runtime role weakens tenant isolation; startup guards reject unsafe production configurations.

Jobs use PostgreSQL tables, `FOR UPDATE SKIP LOCKED`, leases, retries, and durable statuses. This avoids a second messaging infrastructure dependency for the current system. It also means queue throughput, polling cost, retained payloads, and database contention need monitoring. PostgreSQL queues are not evidence of unlimited horizontal scale.

## Identity and authorization

**Session-backed JWTs, RBAC, scoped REST API keys, PostgreSQL RLS.** JWT requests check the session's owner, expiry, and revocation. Membership and permissions authorize workspace access; transaction-local database context supplies an additional tenant boundary.

Provider credentials use authenticated encryption through Node's crypto APIs. Passwords and recovery tokens use the dedicated password/token utilities. Keys belong in operator-controlled secret storage, not frontend variables or Git.

## AI layer

Adapters support **OpenAI, Anthropic, Gemini, and Ollama**, plus a deterministic fallback. Model output feeds application decisions; it is not given unrestricted authority over provider actions. Conversation state, consent, delivery policy, permissions, and approvals remain application responsibilities.

Outbound model destinations are operator-allowlisted. The safe HTTP transport validates network destinations, rejects redirects, and requires explicit approval for private endpoints. There is no vector database dependency or training pipeline implied by the knowledge/learning modules.

## External systems

| System | Implemented use | Boundary |
| --- | --- | --- |
| WhatsApp Cloud API | Inbound/outbound messaging, verification, templates, media, receipts | Account permissions, service windows, consent, webhooks, and live-mode setup still apply |
| GA4 Data/Admin APIs | Property discovery and processed analytics reports | Not realtime collection; breakdowns have row limits and provider processing constraints |
| Search Console API | Site discovery and search analytics | Operator must enable the API; Google user needs property access |
| Meta Marketing API | Read-only account discovery and insights | `ads_read`; no live publishing or budget mutation |
| Meta CAPI | Payload validation, dry run, explicit admin send path | Not an automatic uploader; caller supplies consent assertion |
| SMTP via Nodemailer | Password-recovery delivery | Log mode by default; production needs configured sender and SMTP |
| MCP | Authenticated tools over the API's implemented transport | Scoped access and origin policy; not an unconstrained assistant backdoor |

Google Ads reporting, BigQuery queries, and non-WhatsApp outbound adapters remain scaffolds. See [Integration setup](MARKETING_SETUP.md).

## Tooling and testing

- **npm lockfiles:** reproducible installation with `npm ci` in both packages.
- **TypeScript compiler:** backend build and frontend typecheck.
- **ESLint / Next.js lint:** frontend static checks.
- **`tsx` and Node assertions:** executable regression scripts, with mocked provider responses for isolated integration logic.
- **Database integration scripts:** tenancy, auth/session races, delivery recovery, human handoff, consent, and approval boundaries.

The CI workflow runs the API build, frontend typecheck, isolated mocked checks, and three HTTP/PostgreSQL workflow suites against disposable databases with restricted runtime roles. Full frontend lint has existing typing/unused-variable debt and is not a passing CI gate yet; the rules remain enabled. CI does not prove live provider eligibility, public OAuth approval, or production delivery.

## What is intentionally not in the stack

There is no required Redis, Kafka, Elasticsearch, Kubernetes, vector database, Prisma, or paid orchestration service. Those should only be introduced in response to measured needs. Current multi-instance gaps include process-local caches/rate limiting and local filesystem media storage; see [Operations](OPERATIONS.md).
