# NEXUS AI — Adversarial Test Report

Executed in this workspace against real PostgreSQL (local `nexus_ai`), with
two tenants and owner/admin/agent/viewer roles. No live provider calls; no
message or ad was sent.

## Suites and results

| Suite | Command | Result |
|---|---|---|
| Adversarial security (new) | `npm run test:adversarial` | **33 passed, 0 failed** |
| Concurrency & data integrity (new) | `npm run test:concurrency` | **8 passed, 0 failed** |
| Tenant isolation | `npm run test:tenant-isolation` | 9 passed, 0 failed |
| Tenant context hygiene | `npm run test:tenant-context` | 7 passed, 0 failed |
| Conversation controls | `npm run test:conversation-controls` | 12 passed, 0 failed |
| Approvals & automation | `npm run test:approvals-and-automation` | 12 passed, 0 failed |
| Domain events | `npm run test:events` | 10 passed, 0 failed |
| AI budget concurrency | `npm run test:ai-budget` | 12 passed, 0 failed |
| Hardening regressions | `npm run test:hardening` | 16 passed, 0 failed |
| Website inspection (offline) | `npm run test:website` | 31 passed, 0 failed |
| Assistant orchestration (offline) | `npm run test:assistant` | 18 passed, 0 failed |
| Unit/mocked checks | `npm run test:unit` | All script suites pass |
| Security offline | `npm run test:security-offline` | Pass (exit 0) |

## Attacks executed (headline)

Authentication: missing/garbage/`alg:none`/foreign-secret/expired JWTs,
post-logout reuse, rotated-refresh replay. Multi-tenancy: forged and missing
`X-Org-Id`, cross-tenant read/update/delete on customers and orders,
cross-tenant approval decision, direct-id query under the wrong tenant,
post-rollback context leakage. Authorization: viewer decision, agent policy
rewrite. API: SQL injection, mass assignment, parameter pollution, malformed
JSON, 2 MB payload, invalid UUID, forged webhook signature. Concurrency: last
stock unit, double refund, duplicate webhook insert, triple approval claim.

## Defects found and fixed

| # | Severity | Defect | Fix | Regression test |
|---|---|---|---|---|
| 1 | Medium | Malformed JSON produced HTTP 500 and a server-error log line | Raw-body JSON parser now attaches `statusCode: 400` (`src/app.ts`) | Adversarial: “Malformed JSON → 400” |

Test-side corrections (not app defects, kept honest): the logout attack reused
a session after refresh rotation had revoked it and omitted the refresh token
the endpoint requires; both were test misunderstandings of the real contract,
and the test now models it.

## What is BLOCKED (cannot be proven here)

- Browser E2E (no browser window in this environment) → frontend checks are
  covered by web typecheck/build only.
- Real Meta/WhatsApp/Google/LLM traffic (credentials absent) → provider paths
  are covered by mocked tests only.
- Live-gate tests (`test-outbound-delivery`, `test-tenant-boundaries` live
  segments) require arming live sending, which was deliberately not done.
- Referenced commits `c31efb9`, `40fb516`, `19700a0`, `48f778c` do not exist in
  this repository or on origin → could not be reviewed.

## Reproduce

```powershell
Remove-Item Env:DATABASE_URL, Env:APP_DATABASE_URL, Env:OWNER_DATABASE_URL -ErrorAction SilentlyContinue
npm run build
npm run test:adversarial
npm run test:concurrency
```
