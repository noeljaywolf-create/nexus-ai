# Operations and testing

## Safe local defaults

Use `WHATSAPP_SEND_MODE=log` and `EMAIL_SEND_MODE=log`. These prevent actual WhatsApp/SMTP delivery; they do not disable all HTTP traffic. Explicit OAuth connection, asset discovery, read-access checks, analytics, and configured model tests can contact providers. CAPI with `dryRun=false` is an explicit external send.

Never use real customer data or production credentials in regression fixtures.

## Database setup

1. Create the database using an owner account.
2. Run `sql/setup-app-role.sql` to create the restricted role.
3. Replace its development placeholder password locally.
4. Configure owner `DATABASE_URL` and restricted `APP_DATABASE_URL` for the **same database**.
5. Run `npm run migrate` as the owner.

The runner applies ordered `sql/migrations/*.sql` inside transactions and records their IDs. Migration files must not add their own transaction boundaries. Migration `0033` allows `search_console` and `bigquery` provider rows; without it, a successful OAuth grant can fail when the database tries to save it.

If a saved pgAdmin owner connection is used instead, open the exact migration in Query Tool on the correct database and run it inside a transaction. Verify the constraint and migration record afterward. Do not grant migration privileges to the application role to work around missing owner credentials.

## Test layers

### Isolated checks

`npm run test:unit` covers trust-proxy parsing, mocked Meta account discovery, OAuth-only asset-selection guards, Search Console error classification, and GA4 formatting/date-range/cache behaviour. These import configuration, so `DATABASE_URL` and `JWT_SECRET` still need valid test values, but they do not require a live database or send messages.

### Database integration suites

`npm run test:all` runs the core auth, RLS, worker, delivery, conversation, operations, and approval suites. Additional targeted suites include:

- `npm run test:marketing-configuration`
- `npm run test:whatsapp-setup`
- `node --import tsx scripts/test-inbox-drafts.ts`

Use a dedicated disposable database. Some suites create organizations and perform cleanup through an owner connection; test failures may interrupt cleanup. Do not treat these as production smoke tests. Provider-facing tests must use mocks and log delivery modes.

### Guarded workflow end-to-end checks

The workflow suites start Fastify on an ephemeral loopback HTTP port and exercise the real API with a real PostgreSQL database and a separate restricted runtime role. External provider calls are blocked or mocked. They do not test browser interaction or live provider delivery.

- `npm run test:core-journey:e2e`: handoff/STOP, linked orders, retry-safe creation, stock/refund behaviour, attribution, tenant boundaries, and permissions. Supply owner `DATABASE_URL`, restricted `APP_DATABASE_URL`, `CORE_JOURNEY_DISPOSABLE_DB` equal to the disposable database name, and both delivery modes as `log`. Guard accepts named `test_*`/`nexus_test_*` databases or the explicit local fixture `nexus_core_test`.
- `npm run test:onboarding:e2e`: retail/service/general guides, permissions, tenant isolation, readiness, and unchanged database snapshots after simulation. Supply `ONBOARDING_TEST_DATABASE_URL`, `ONBOARDING_TEST_APP_DATABASE_URL`, and `ONBOARDING_TEST_DB_CONFIRM=disposable-onboarding-db`; the target must be loopback database `nexus_onboarding_test`.
- `npm run test:exceptions:e2e`: exception evidence/priority, safe handling of failed/unknown sends, tenant boundaries, permissions, no write side effects, and legacy attention HTTP/MCP compatibility. Supply `NEXUS_TEST_DATABASE_URL`, `NEXUS_TEST_APP_DATABASE_URL`, `NEXUS_EXCEPTION_E2E=disposable`, `NODE_ENV=test`, and both delivery modes as `log`; both URLs must name the same loopback disposable test database without query-string overrides.

Create and migrate disposable databases before running these commands. Never rename a real database merely to satisfy a guard. Test credentials and launchers belong outside Git. Some suites retain synthetic fixtures for diagnosis; dispose of the test cluster when finished.

The GitHub workflow provisions PostgreSQL 17, a restricted runtime role, and a separate migrated database for each of these three suites. These are HTTP/database checks, not browser automation or live provider tests.

## Staff workflow boundaries

`/operations` reads `/api/v1/operations/exceptions`; it explains conversation-level exceptions without resending messages or resuming AI. Existing `/api/v1/operations/attention` and its MCP tool keep their lead/campaign attention contract. Candidate coverage and truncation are visible. The exception view is not an exhaustive backlog search, and its waiting age is a lower bound—not a fabricated handoff-start clock.

Review links open `/inbox?conversationId=<uuid>` through ordinary tenant-authorized reads. Inbox can record linked draft orders and staff-reported paid/refunded/fulfilled outcomes; these actions do not collect payments or create bookings. Creation accepts an idempotency key. New orders persist inventory-adjustment policy and deduction history so repeated transitions do not double-count stock or tracked revenue. Legacy orders have no complete historical deduction record and retain the documented default adjustment assumption.

`/onboarding` is owner/admin guided setup for retail, service, and general workflows. It derives checks from current workspace records, changes no settings, and has no activation endpoint. Profile choice is visit-only; sample walkthroughs are static illustrations, not model or provider tests.

### Static and build checks

```powershell
npm run build
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run build
```

A passing compile or mock suite is not proof of working live permissions, approved Meta onboarding, SMTP inbox delivery, or production scalability.

Frontend lint, typecheck, and a production build passed locally during the mobile pass. The browser-session changes have passed lint/typecheck but have **not** been rebuilt or deployed to the existing public preview: deploy the matching API/web release only after migration `0035` and staging verification. CI gates the API build, isolated and offline security checks, frontend typecheck, and three HTTP/database workflow suites; it does not yet gate a browser E2E run or live provider delivery.

## Deployment boundaries

- Run behind HTTPS and configure `APP_PUBLIC_URL` and `API_PUBLIC_URL` explicitly.
- Register exact OAuth callback URLs. A temporary tunnel URL must not be copied into repository defaults.
- Configure Google APIs in the project owning the OAuth client; Google account access alone does not enable an API.
- Keep platform secrets server-side. Workspace credentials remain encrypted database records.
- `TRUST_PROXY` must name trusted proxy peers/CIDRs. Numeric hop counts are rejected. Do not broadly trust forwarding headers on a directly reachable API.
- Production startup validates restricted-role privileges, required RLS policies/helper ownership, encryption/auth configuration, SMTP, and live WhatsApp setup. The present guard requires live WhatsApp; this is not a provider-independent production deployment profile.
- Recovery pages now consume and remove URL token fragments; verify the full email/reset journey in staging before offering it to customers.
- Browser auth now requires the same-origin `/api/v1` rewrite, exact configured `APP_PUBLIC_URL` Origin on cookie-authenticated mutations, and migration `0035` for one-time Google handoffs. Google browser callbacks must share the web origin so the HttpOnly state cookie reaches the callback. Do not rebuild the live preview without applying the migration and deploying the matching API/web release together.
- Process-local caches and rate limiting are not coordinated between instances. Local media storage requires a shared-storage strategy or deliberate routing.
- Review API/browser origin policy for the deployed web origin. MCP also has an explicit origin allowlist.

## Workers and delivery

`src/server.ts` starts the API, inbound/outbound/follow-up processing, and recovery-email worker. Jobs are persisted in PostgreSQL; timers alone are not the source of truth.

Monitor queue status, attempts, lease expiry, next attempt time, dead jobs, and `unknown` sends. Restrict operator access to raw webhook payloads and queued recovery data. Define retention and deletion policies before production use.

An `unknown` send may already have reached the recipient. Wait for correlated receipts or investigate before deliberately generating another send. There is no safe assumption that a timeout means failure.

## Logging and incident handling

Keep `.env`, OAuth codes, tokens, full callback query strings, raw customer payloads, and local diagnostic output out of Git and public issues. Configure access controls and redaction on application, proxy, and tunnel logs. Log files may contain sensitive material even when application errors are sanitized.

See [Security reporting](../SECURITY.md) and [Integration security](MARKETING_SECURITY.md).
