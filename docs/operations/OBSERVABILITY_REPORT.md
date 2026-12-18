# NEXUS AI — Observability Report

What exists today (verified), what was added in this phase, and what remains
an operator task.

## 1. Structured logging & correlation

- Fastify JSON logs (`level`, `time`, `pid`, `hostname`, `reqId` per request), request/response lines with method, path (query string stripped), host, remote address, status and response time.
- Request correlation: every log line of a request shares `reqId`; MCP audits store it in audit metadata.
- Log redaction verified: zero matches for JWTs (`eyJ…`), `Bearer ` headers, `TestPassword123`, API-key prefixes (`nx_`), or secret names in all log files.
- **Privacy fix this phase**: failed logins no longer log the raw email (PII); a 12-char SHA-256 prefix correlates attempts instead.

## 2. Audit trail (tenant-aware telemetry)

Every governed action writes `audit_events` inside its transaction. Added this phase:
- `auth.login_failed` (durable, for alerting; actor recorded when the account exists)
- `security.cross_tenant_denied` (valid user presenting another org's `X-Org-Id`; recorded under the claimed org, no other tenant data)
- member management (`member.added`, `member.role_changed`, `member.removed`)
- `approval.expired`, `approval.execution_refused` (with reason)
- MCP tool calls / resource reads, domain-event replay

## 3. Health & alerting

`GET /api/v1/operations/health` (owner/admin, tenant-scoped, RLS inside)
returns queue depths (webhook, outbound, approvals, Meta publications), AI
budget (settled + reserved), DB latency/pool state and an `alerts` array with
only actionable items:

| Alert code | Severity | Trigger |
|---|---|---|
| `webhook_dead` | critical | dead-lettered inbound jobs |
| `webhook_backlog` | warning | > 25 pending/retrying |
| `outbound_unknown` | warning | ambiguous provider outcomes |
| `outbound_failed` | warning | permanently failed jobs |
| `approval_stuck` | critical | executing > 15 min |
| `approval_pending` | info | pending > 2 days |
| `meta_publication_unknown` | critical | ambiguous Meta outcome |
| `meta_publication_failed` | warning | definitive failure |
| `ai_budget_high` / `ai_budget_exhausted` | warning/critical | ≥ 80% / 100% |
| `cross_tenant_denied` | critical | any cross-tenant attempt in the last hour |
| `auth_failures` | warning | ≥ 20 failed logins in the last hour for the org's members |
| `db_slow` | warning | DB round trip > 1 s |

## 4. Metrics

- In-band measurements available now: load-test latencies (`docs/testing/LOAD_TEST_REPORT.md`), queue depths and budget numbers from the health endpoint, and PostgreSQL statistics (`pg_stat_user_tables`, see the performance report).
- **Not implemented**: a metrics backend (Prometheus/OpenTelemetry), a dashboard, and an external error tracker (e.g. Sentry). There is no noise-generating pseudo-monitoring; these are documented as operator tasks.

## 5. Operational gaps (honest)

1. No external alert routing (email/PagerDuty): the health endpoint must be polled by an operator/monitor.
2. No error aggregation across processes; logs are files on disk.
3. Worker health is inferred from queue movement, not a dedicated heartbeat endpoint.
4. Request-level metrics (RPS/latency percentiles) are not exported continuously.
