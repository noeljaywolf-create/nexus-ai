# NEXUS AI — RBAC Verification Report

Executed 2026-12-17 against real PostgreSQL. Two layers:
**backend matrix** (`npm run test:rbac-adversarial`, 51/51 checks) and
**browser visibility** (Playwright viewer journey). Backend authorization is
authoritative; the UI mirror is convenience only.

## 1. Matrix source

`src/rbac/permissions.ts` (single source of truth). The frontend mirror
(`web/src/lib/permissions.ts`) is imported by navigation, the command palette
and approval controls so there is no second policy definition.

## 2. Backend results (expected → actual)

Legend: permitted roles must never get 403 (validation 400 is acceptable and
labelled); restricted roles must get exactly 403, or 404 where concealment is
the policy.

| Operation | owner | admin | manager | agent | viewer |
|---|---|---|---|---|---|
| POST /members (invite) | 404* | 404* | **403** | **403** | **403** |
| PUT /ai/config | 200 | 200 | **403** | **403** | **403** |
| POST /campaigns | 201 | 201 | 201 | **403** | **403** |
| POST /api-keys | 201 | 201 | **403** | **403** | **403** |
| POST /approvals | 201 | 201 | 201 | **403** | **403** |
| PUT /ads/configuration/ga4 | 400* | 400* | **403** | **403** | **403** |
| GET /ads/configuration | – | 200 | **403** | – | – |
| PUT /automation/policy | 200 | **403** | **403** | **403** | **403** |
| DELETE /customers/:id | – | – | 204 | **403** | **403** |
| POST /approvals/:id/approve (agent/viewer) | – | – | 200 (non-requester) | **403** | **403** (reject) |
| POST /orders (viewer) | – | – | – | – | **403** |
| POST /customers (agent) | – | – | – | 201 | – |

\* 404/400 = authorization passed; the business layer then rejected the
request (unknown email / invalid body). The test asserts “not 403” for
permitted roles and prints the exact code, rather than pretending the request
succeeded.

Attack cases:

| Attack | Expected | Actual |
|---|---|---|
| Missing `X-Org-Id` | 403 | 403 |
| Forged `X-Org-Id` (member of A claiming B) | 403 | 403 |
| Unauthenticated | 401 | 401 |
| Cross-tenant customer id | 404 | 404 |
| Cross-tenant approval decision | 404 | 404 |
| Expired session | 401 | 401 |
| Revoked session | 401 | 401 |
| Role demoted during an active session (same token) | next request 403 | 403 |

The last case proves roles are re-read per request, not cached in the token.

## 3. Browser verification (Playwright, Edge)

- Owner sees Approvals/Settings/Integrations in the sidebar.
- A real viewer account is created through `POST /members` using the owner’s
  cookie session with the correct `Origin` and the **membership selected by
  name** (not assumed to be the first).
- After signing in as the viewer and switching to the pilot workspace, the
  sidebar no longer shows Approvals, Settings or Integrations, while Overview
  remains.
- The command palette mirrors the same visibility (no Approvals/Integrations,
  Shared inbox present).

## 4. Fixes made during verification

1. Viewer E2E used `page.request` without `X-Org-Id`/`Origin` (the CSRF and
   membership guards correctly rejected it) → test now retrieves memberships
   from `/auth/me` and selects the right organization by name.
2. Strict-mode violation because the sidebar renders twice (desktop + mobile
   dialog) → assertions scoped to `.ws-sidebar`.
3. `/auth/me` returns a flat body (`id`, `memberships`) → test read corrected.

No backend authorization behaviour was changed to make tests pass.

## 5. Remaining risks

- Frontend hiding is not security; every restricted route was also tested at
  the API level (above).
- Button-level hiding beyond navigation/approvals is incomplete; unauthorized
  clicks still reach the API and are refused there (403).
- MCP permissions are API-key scopes (not user roles) and are covered in the
  MCP security suite.
