# Stage 3 Security and Observability

## What current evidence proves

- **Offline/mocked:** browser cookie Origin/CSRF guards, no bearer+cookie conflict, Google browser state binding and one-time handoff, assigned-conversation authorization helpers, assigned order/operations filtering, API/web build/lint/typecheck, and existing unit suites.
- **Code-level:** webhook HMAC verification, payload dedupe, PostgreSQL-backed outbound jobs, consent/handoff controls, RLS/tenant transaction patterns.

## What still needs staging evidence

- Real HTTPS deployment, trusted proxy, and same-origin cookie behavior.
- Migration 0035 applied with restricted runtime role.
- Authenticated browser E2E: login, refresh, logout, expired session, Google sign-in.
- Real Meta webhook delivery, signature validation with deployed proxy/body parsing, dedupe under retries.
- Real company-number inbound/outbound/delivery receipts, template/window behavior, opt-out/handoff, unknown-timeout reconciliation.
- Backup/restore, alerting, log redaction, credential rotation.

## Security controls to verify

- **Sessions:** HttpOnly host-only cookies; no tokens in JS storage; exact `APP_PUBLIC_URL` Origin on mutating cookie requests; short access-token lifetime; refresh rotation/revocation.
- **Google OAuth:** browser state nonce cookie bound before provider exchange; opaque one-time handoff; no tokens in redirect URL.
- **Authorization:** tenant RLS + membership checks; agents limited to assigned conversations and conversation-linked orders/operations records.
- **Webhooks:** raw-body HMAC, app/workspace/phone binding, fast 2xx after durable enqueue, duplicate suppression.
- **Outbound:** idempotency keys, no auto-resend on unknown, consent/service-window/template checks, receipt reconciliation.

## Observability checklist

- Log request IDs, org/user IDs where allowed, webhook event IDs, message/job IDs, delivery statuses, and error classes; **never** log tokens, secrets, raw auth headers, full cookies, or unnecessary PII.
- Metrics/alerts: webhook 4xx/5xx spikes, signature failures, duplicate rate, queue depth, oldest pending job, retry/dead counts, unknown-send count/age, delivery receipt lag, auth refresh failures, 401/403 anomalies.
- Audit events: login/logout/refresh failures as appropriate, Google link/login, config changes, webhook setup, assignment/handoff, outbound send attempts, opt-out/consent changes.
- Retention: define webhook payload, message, audit, and job retention/deletion; restrict raw payload access.

## Incident stop criteria

Stop and roll back to log/receive-disabled mode if any occur:

- Cross-tenant data exposure or missing authorization check.
- Duplicate outbound customer message.
- Unknown send unresolved after reconciliation window.
- Signature verification bypass or raw-body parsing mismatch.
- Credential/token leak in logs, UI, or tickets.

## Credential rotation

- Rotate JWT/session secrets, Meta app secret/token/verify token, SMTP/API credentials on suspected exposure.
- Revoke sessions and reverify webhooks/accounts after rotation.
- Record rotation time, owner, affected systems, and validation evidence.
