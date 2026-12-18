# NEXUS AI — Production Readiness

Operational checklist for deploying NEXUS AI. Companion documents:
`docs/backend-audit-2026-12-16.md` (issues/fixes),
`docs/production-hardening-2026-12-16.md` (this hardening pass),
`docs/operations/INCIDENT-RESPONSE.md` (failure procedures).

## 1. Deployment checklist

1. **Dependencies**: Node 20+ (developed on Node 24), PostgreSQL 16+.
2. **Build**: `npm install && npm run build` (API `tsc` → `dist/`) and
   `npm --prefix web install && npm --prefix web run build`.
3. **Migrations**: `npm run migrate` (applies `sql/migrations` in order;
   idempotent via `schema_migrations`). Verify: the script lists each file as
   `apply`/`skip`.
4. **Start**: API `node dist/server.js`; web `npm --prefix web start`.
5. **Health checks**:
   - `GET /health` → 200 `{ok:true}` (includes a 3 s DB probe; 503 when the DB
     is unreachable).
   - Web `/login` → 200.
   - Authenticated `GET /api/v1/operations/health` → alerts list.
6. **Reverse proxy**: TLS terminates in front; set `TRUST_PROXY`
   explicitly (e.g. `loopback` behind a local proxy) and `APP_PUBLIC_URL` to
   the HTTPS origin (enables HSTS and CORS for the web app).
7. **Verify isolation after deploy**: `npm run test:tenant-isolation`,
   `npm run test:tenant-context` against the deployed DB (or a staging copy).

## 2. Environment requirements

Required in production (`src/config/env.ts` enforces these at boot):

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Migration/owner connection |
| `APP_DATABASE_URL` | Restricted `nexus_app` runtime role (RLS enforced; must differ from owner) |
| `JWT_SECRET` | Session signing (strong random) |
| `SECRETS_ENCRYPTION_KEY` | AES-GCM keyring for stored provider secrets |
| `APP_PUBLIC_URL` | Public web origin (HTTPS in production) |
| `CORS_ALLOWED_ORIGINS` | Extra allowed origins (comma separated) |
| `EMAIL_SEND_MODE=smtp`, `EMAIL_FROM`, `SMTP_HOST` | Recovery mail (production boot refuses without it) |

Operationally important:

| Variable | Default | Meaning |
|---|---|---|
| `AI_BUDGET_TOKENS_PER_ORG_PER_MONTH` | 5,000,000 | Per-workspace monthly AI budget (0 = unlimited). Enforced atomically via reservations. |
| `AI_INBOUND_MAX_CALLS_PER_HOUR_PER_ORG` | 600 | Abuse isolation per workspace. |
| `AI_MEDIA_MAX_EVENTS_PER_ORG_PER_MONTH` | 0 (unlimited) | Media generation cap. |
| `WHATSAPP_SEND_MODE` | log | Keep `log` until the live gate is armed deliberately. |
| `META_AD_PUBLISH_MODE` | unset | `paused_only` enables PAUSED-only Meta creation. |
| `META_GRAPH_VERSION` | v22.0 | Independent from `WHATSAPP_API_VERSION`. |
| `WEBHOOK_WORKER_INTERVAL_MS` | see env | Worker tick interval. |
| `DB_POOL_MAX`, `DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS` | see env | Pool/statement guardrails. |
| `LLM_*_BASE_URLS`, `LLM_PRIVATE_BASE_URLS` | empty | Operator-approved AI routes (catalogue routes are approved by definition). |
| `TRUST_PROXY` | false | Never enable blindly: spoofed `X-Forwarded-For` bypasses rate limits. |

Secrets policy: provider keys are entered in the product UI (encrypted at
rest) or in a local `.env` — never in chat, tickets, or logs. The API logs
request URLs without query strings and never logs tokens.

## 3. Monitoring requirements

Minimum production monitoring:

- **Liveness**: `/health` every 30 s (503 = DB problem).
- **Per-workspace health**: `GET /api/v1/operations/health` (owner/admin) on a
  schedule per active workspace; alert on any `alerts[]` entry with severity
  `critical` and page on `webhook_dead`, `approval_stuck`,
  `meta_publication_unknown`, `ai_budget_exhausted`.
- **Logs** (JSON): watch `api.err.log` for `Startup failed`, pool errors,
  worker drain failures, and `[approvals.executor]` failures.
- **DB**: connections vs `DB_POOL_MAX`, long-running queries
  (`statement_timeout` aborts them), disk growth (media in
  `MEDIA_STORAGE_DIR`).
- **Providers**: GA4/Meta/Google quota errors appear as per-report errors in
  the dashboard payloads and in logs; the health endpoint surfaces their
  downstream effects (unknown publications, backlog).

Alert thresholds already encoded in the health endpoint: dead webhooks > 0
(critical), webhook backlog > 25 (warning), outbound unknown/failed > 0
(warning), approvals executing > 15 min (critical), pending approvals > 2 days
(info), Meta publication unknown (critical) / failed (warning), AI budget
≥ 80% (warning) / ≥ 100% (critical), DB round trip > 1 s (warning).

## 4. Recovery procedures (summary)

| Failure | Recovery |
|---|---|
| API crash | Supervisor restarts; leases expire and jobs are reclaimed from the DB queue (see incident doc). |
| Worker crash | Same: `SKIP LOCKED` + leases; expired leases are re-claimed. In-flight sends may land in `unknown` and must be reconciled, never resent blindly. |
| DB down | `/health` 503; requests fail closed (rate limiter returns 503, not unbounded). Restore connectivity/backup; the app reconnects via the pool. |
| Migrations | Re-run `npm run migrate`; each file is applied once. Never edit an applied migration — add a new one. |
| Lost `.env` secrets | Rotate `JWT_SECRET`/`SECRETS_ENCRYPTION_KEY` only with awareness: rotating the encryption key makes stored provider secrets undecryptable (tenants must re-enter them). Keep the previous key in the keyring for rotation. |
| AI budget exhausted | Wait for monthly reset or raise the budget; in-flight reservations expire after 10 min. Inspect via `operations/health` (`ai.*`). |
| Meta publication unknown | Do NOT retry. Read object IDs from Ads Manager and use `POST /api/v1/ads/plans/:id/meta/reconcile`. |

## 5. Operational responsibilities

- **Operator**: keep `nexus_app` DB role non-owner, rotate secrets, set AI budgets and media caps, arm live WhatsApp/Meta gates only with written authorization, maintain SMTP.
- **On-call engineer**: triage health alerts, reconcile ambiguous provider outcomes, replay dead webhook jobs after the provider recovers, keep worker drain/shutdown clean on deploys.
- **Tenant admin/owner**: connect providers, decide approvals (owners may decide their own; others need a second approver), manage workspace members, report provider-auth errors (`invalid_grant` → reconnect).
- **Deploy discipline**: build → migrate → restart API → restart web → verify `/health` + web 200 + one authenticated `operations/health` call.
