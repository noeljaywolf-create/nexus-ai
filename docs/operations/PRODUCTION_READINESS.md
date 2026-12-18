# NEXUS AI — Production Readiness (adversarial acceptance gates)

This is the acceptance-gate record for the 2026-12-16 adversarial programme.
Environment variables, monitoring and the general deploy checklist live in
`docs/operations/PRODUCTION-READINESS.md` (hyphenated, canonical for
configuration) and recovery procedures in
`docs/operations/DISASTER_RECOVERY.md` / `INCIDENT-RESPONSE.md`.

## Status table

| Area | Status | Evidence | Remaining Risk |
|---|---|---|---|
| Authentication | PASS | Adversarial suite: 5 forged/expired token classes 401, refresh replay rejected, post-logout 401; `test-auth-rbac`, `test-security-offline` | No MFA; JWT secret strength is operator-controlled |
| Authorization | PASS | Viewer approval 403, agent policy rewrite 403, owner self-approval audited; RBAC matrix `src/rbac/permissions.ts` | Policy version not re-checked at execution |
| Multi-tenancy | PASS | Cross-tenant customer/order/approval 404s, forged header 403, RLS direct query hidden, rollback context test; `test-tenant-isolation` 9/9, `test-tenant-context` 7/7 | MCP is org-key based (no per-user identity) |
| Database | PARTIAL | Migrations on clean DB (0051–0056 + earlier) verified; RLS FORCE enabled; transaction/timeouts; concurrency suite 8/8 | Backup/restore demonstrated procedurally only (no production DB); deadlocks under extreme contention not benchmarked |
| Messaging | PARTIAL | Duplicate inbound dedup, unknown-outcome quarantine, consent/opt-out enforcement, log-mode truthfulness (`test-security-offline`, `test-conversation-controls`) | Live WhatsApp paths BLOCKED (no credentials/live gate) |
| Approvals | PASS | Policy-gated creation, cross-tenant 404, RBAC 403, CAS single execution, expiry, preview binding; `test-approvals-and-automation` 12/12 | Policy-version binding at execution is partial |
| API security | PASS | SQLi, mass assignment, pollution, oversized payload, invalid UUID, webhook forgery; malformed JSON fixed to 400 | No external pentest of the web frontend |
| Frontend | BLOCKED | Web typecheck + production build pass | No browser available here → no E2E/viewport testing |
| Performance | PARTIAL | Load report: 10/50/100 concurrency, 0 errors, p95 ≤ 2.5 s at c=100 on a workstation | 250/500 levels and production infra unavailable |
| Recovery | PARTIAL | Worker lease reclaim, unknown-send quarantine, crash self-healing documented and partially tested | No live outage/restart drill against production infra |
| Deployment | BLOCKED | Actual config validated (DB role separation, TRUST_PROXY, CORS, headers, gzip); CI workflow updated with a disposable-Postgres security job | Render/`NEXUS_*` setup from the brief does not exist in this repo; no deployment target available |

## Acceptance gates

| Gate | Result |
|---|---|
| No unresolved critical security vulnerability | PASS (none found; 1 medium fixed) |
| No unresolved high-severity tenant isolation issue | PASS |
| Authorization boundaries automated | PASS |
| PostgreSQL integration tests pass | PASS (real DB) |
| Migrations work on a clean database | PASS in CI job design; locally applied incrementally |
| Backup & restore demonstrated | **BLOCKED** (procedure documented, no production DB) |
| Authentication lifecycle tests pass | PASS |
| Messaging idempotency tests pass | PASS (log/mocked paths); live BLOCKED |
| Approval enforcement tests pass | PASS |
| Critical concurrency tests pass | PASS |
| No known critical data-integrity defect | PASS |
| CI passes | Workflow updated; remote run **BLOCKED** (not executed here) |
| Production configuration validated | PARTIAL (actual vars validated; Render config n/a) |
| Deployment smoke tests | **BLOCKED** (no deployment target) |
| Recovery procedures documented | PASS |

## Test counts (executed in this workspace)

33 (adversarial) + 8 (concurrency) + 9 + 7 + 12 + 12 + 10 + 12 + 16 + 31 +
18 offline/DB assertions + full `test:unit` and `test:security-offline`
suites. All executed suites pass. Load: 9 levels, 0 failures.

## Commands

```powershell
npm run build
npm run test:adversarial ; npm run test:concurrency ; npm run test:events
npm run test:ai-budget ; npm run test:hardening ; npm run test:assistant ; npm run test:website
npm run test:tenant-isolation ; npm run test:tenant-context ; npm run test:approvals-and-automation
npm run test:load
```
