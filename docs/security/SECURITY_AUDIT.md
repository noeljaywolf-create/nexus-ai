# NEXUS AI — Security Audit (adversarial, 2026-12-16)

Scope: the actual repository in this workspace. Methodology: source review,
in-process hostile requests against a real PostgreSQL database, two
independent tenants with owner/admin/agent/viewer roles, and inspection of
what was already verified in `docs/backend-audit-2026-12-16.md` and
`docs/production-hardening-2026-12-16.md`.

## 0. Baseline corrections (documentation vs. reality)

The brief referenced commits `c31efb9`, `40fb516`, `19700a0`, `48f778c` and a
Render deployment with `NEXUS_*` variables. Verified against source:

- Those commits **do not exist** locally or on `origin` (`origin/main` is at
  `81cecf2`). They could not be inspected → **BLOCKED (not verifiable)**.
- There is **no Render configuration** and **no `NEXUS_*` variables** in the
  codebase (0 matches). Actual configuration uses `DATABASE_URL`,
  `APP_DATABASE_URL`, `TRUST_PROXY`, `APP_PUBLIC_URL`, etc. → the deployment
  section of the brief is **not applicable to this repository**; the real
  configuration is audited in §5.
- Actual stack: Fastify + PostgreSQL (pg), TypeScript (strict, ESM), Next.js web,
  in-process workers, Vitest-free node/tsx test scripts, GitHub Actions CI.

## 1. Authentication

Verified by attack (`scripts/test-adversarial-security.ts`):

| Attack | Result |
|---|---|
| No token | 401 |
| Garbage token | 401 |
| `alg: none` forged JWT | 401 (algorithms pinned to HS256) |
| JWT signed with attacker secret | 401 |
| Expired JWT (valid signature) | 401 |
| Replayed rotated refresh token | Rejected |
| Access token after logout | 401 (server-side session revocation) |
| Concurrent refresh | Rotation revokes the old session; stale token dead |

Additional verified controls: DB-backed session check on every request
(revocation is immediate), issuer claim required, uuid/email claim validation,
login rate limiting (DB-backed, shared across instances; tested 429 in
`test-auth-rbac`), browser cookie guards (CSRF origin assertion for
cookie-authenticated mutations, tested in `browser-session.test.ts`).

**Findings fixed in this pass:** none new in auth. One defect found and fixed
elsewhere (malformed JSON → 500, see §4/API).

**Residual risks:** JWT secret strength is operator-controlled; no MFA; no
refresh-token-family reuse detection beyond rotation revocation (a stolen
refresh token used before the legitimate one is indistinguishable).

## 2. Multi-tenancy and authorization

Attacked with org A (owner, agent, viewer) against org B (owner):

| Attack | Result |
|---|---|
| Forged `X-Org-Id` (member of A claiming B) | 403 |
| Missing `X-Org-Id` | 403 |
| Cross-tenant customer read/update/delete | 404 (no existence oracle) |
| Cross-tenant order read/update | 404 |
| Cross-tenant approval decision | 404 |
| Cross-tenant list | Never contains the other org's rows |
| Direct id query under the other tenant context | RLS hides the row |
| Tenant context after a rolled-back transaction | Next tenant sees only its own rows |
| Viewer deciding an approval | 403 |
| Agent rewriting automation policy | 403 |

Existing suites additionally cover RLS without context, pooled-connection
contamination, assignment-scoped agent access and worker paths
(`test-tenant-isolation` 9/9, `test-tenant-context` 7/7,
`test-conversation-controls` 12/12).

**Residual risks:** background workers run with tenant context taken from
data rows (not users) by design; RLS remains the last line. The MCP surface
uses org API keys (no per-user MCP identity).

## 3. Approvals and automation

Attacked: cross-tenant decision (404), RBAC decision (403), policy rewrite
(403 for agents/managers), self-approval (non-owner 403; owner allowed and
audited with `selfApproval:true`), double execution (claim CAS: exactly one
winner under concurrency), blocked actions via the generic endpoint
(policy-evaluated, 400), preview binding (broadcast aborts if the rebuilt plan
exceeds the approved recipient count), expiry (7-day `expires_at`, lazily
enforced), superseded content approvals (CAS on approval id).

**Residual risks:** execution re-checks resource state but does not re-check
the *policy version* recorded at request time; a policy tightened between
approval and execution is enforced only through the executor's own checks.
Approval payloads for scaffold-log content are recorded, not cryptographically
hashed for all action types (Meta publication does freeze a spec hash).

## 4. API security

| Attack | Result |
|---|---|
| SQL injection in search | Treated as data; table intact |
| Mass assignment (`organizationId`, `id`, `role` on create) | Stripped; row stays in the caller's tenant |
| Parameter pollution (`limit=1&limit=100000`) | No 500; page size not bypassed |
| Oversized payload (2 MB) | Rejected (400/413) |
| Malformed JSON | **500 → fixed to 400** (raw-body parser attached no status) |
| Invalid UUID path | 400 without stack traces or internals |
| Forged webhook signature | Refused (503 when the secret is unset = fail-closed; 401/403 with a secret) |

Verified controls: Zod validation on routes, centralized error handler that
never returns internal messages, raw-body capture for webhook HMAC, CORS
allowlist, security headers (nosniff, frame denial, CSP, referrer policy,
HSTS over HTTPS), request size limits.

**Residual risks:** XSS is a frontend concern (React escapes by default; the
API returns JSON only). File-upload/path traversal surfaces are limited to the
media storage module (server-generated paths); not exercised in this pass.

## 5. Deployment configuration (actual, not the brief's)

- DB roles: production requires `APP_DATABASE_URL` with a role distinct from
  the owner; startup refuses otherwise (`env.ts` + `assertRuntimeDatabaseSecurity`).
- `TRUST_PROXY` must be explicit; default false prevents IP spoofing.
- CORS: `APP_PUBLIC_URL` + `CORS_ALLOWED_ORIGINS` only; localhost allowed with
  credentials only outside production.
- Secrets: `.env` not committed; `.env.example` contains placeholders only;
  provider secrets encrypted at rest (AES-GCM keyring).
- CI (`.github/workflows/checks.yml`) now includes a disposable-PostgreSQL
  job running the adversarial, concurrency, tenancy, approvals, events,
  budget and hardening suites.

## 6. Severity summary

| ID | Severity | Finding | Status |
|---|---|---|---|
| A1 | Medium | Malformed JSON returned 500 and was logged as a server error | **Fixed** (`src/app.ts`: parser sets 400) |
| A2 | Low | Assigned-scope counts can hide data without saying so | Mitigated: scope text shown in Dashboard/health |
| A3 | Low | No MFA / per-user MCP identity | Open (product scope) |
| A4 | Info | Brief's commit/deployment references unverifiable | BLOCKED / not applicable |

No critical or high-severity tenant-isolation or authorization vulnerability
was found in the tested surfaces.
