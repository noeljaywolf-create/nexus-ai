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

### Static and build checks

```powershell
npm run build
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run build
```

A passing compile or mock suite is not proof of working live permissions, approved Meta onboarding, SMTP inbox delivery, or production scalability.

Full frontend lint currently fails on legacy explicit-`any` and unused-variable findings across workspace pages. CI gates the API build, isolated checks, and frontend typecheck; it does not claim a clean production frontend build. Resolve that debt before treating the web package as a release-ready artefact.

## Deployment boundaries

- Run behind HTTPS and configure `APP_PUBLIC_URL` and `API_PUBLIC_URL` explicitly.
- Register exact OAuth callback URLs. A temporary tunnel URL must not be copied into repository defaults.
- Configure Google APIs in the project owning the OAuth client; Google account access alone does not enable an API.
- Keep platform secrets server-side. Workspace credentials remain encrypted database records.
- `TRUST_PROXY` must name trusted proxy peers/CIDRs. Numeric hop counts are rejected. Do not broadly trust forwarding headers on a directly reachable API.
- Production startup validates restricted-role privileges, required RLS policies/helper ownership, encryption/auth configuration, SMTP, and live WhatsApp setup. The present guard requires live WhatsApp; this is not a provider-independent production deployment profile.
- The default recovery frontend is **not implemented**. Before offering password recovery, implement a page that consumes/removes the URL token fragment and calls the reset endpoint; verify the full staging flow.
- Process-local caches and rate limiting are not coordinated between instances. Local media storage requires a shared-storage strategy or deliberate routing.
- Review API/browser origin policy for the deployed web origin. MCP also has an explicit origin allowlist.

## Workers and delivery

`src/server.ts` starts the API, inbound/outbound/follow-up processing, and recovery-email worker. Jobs are persisted in PostgreSQL; timers alone are not the source of truth.

Monitor queue status, attempts, lease expiry, next attempt time, dead jobs, and `unknown` sends. Restrict operator access to raw webhook payloads and queued recovery data. Define retention and deletion policies before production use.

An `unknown` send may already have reached the recipient. Wait for correlated receipts or investigate before deliberately generating another send. There is no safe assumption that a timeout means failure.

## Logging and incident handling

Keep `.env`, OAuth codes, tokens, full callback query strings, raw customer payloads, and local diagnostic output out of Git and public issues. Configure access controls and redaction on application, proxy, and tunnel logs. Log files may contain sensitive material even when application errors are sanitized.

See [Security reporting](../SECURITY.md) and [Integration security](MARKETING_SECURITY.md).
