# Stage 3 Staging Deploy Runbook

This runbook prepares a **separate HTTPS staging** environment for the Stage 3 gate: secure browser sessions, assigned-conversation authorization, and one company-owned WhatsApp number verified end to end. **Do not treat ngrok/local preview as staging proof.**

## 1. Preconditions

- Separate staging web origin and API origin/proxy, both HTTPS with trusted certificates.
- Dedicated staging PostgreSQL database/cluster; do not point at production or developer databases.
- Owner DB role for migrations; restricted non-owner, non-BYPASSRLS runtime role for `APP_DATABASE_URL`.
- Secrets in a secret manager or deployment env only: `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY`, DB URLs, Meta/SMTP/provider credentials. Never commit them.
- Explicit authorization for any live Meta/WhatsApp test before enabling live sends.

## 2. Release contents

Deploy the **matching** API and web from the same reviewed commit:

- Web cookie-session client (`web/src/lib/api.ts`, `web/src/lib/auth.tsx`, Google callback page).
- API browser session routes and CSRF/origin guards (`src/modules/auth/*`, `src/middleware/auth.ts`).
- Assigned-conversation enforcement (`src/modules/whatsapp/*`, `src/modules/orders/*`, `src/modules/operations/*`).
- Migration `sql/migrations/0035_google_login_handoffs.sql`.

## 3. Database migration

1. Back up staging DB and confirm restore owner.
2. Run migrations as owner: `npm run migrate` with `DATABASE_URL` pointing at staging owner connection.
3. Verify `schema_migrations` contains `0035_google_login_handoffs`.
4. Confirm runtime role grants on `google_login_handoffs` and no owner/BYPASSRLS privileges for the API role.
5. Start/restart API only after migration succeeds.

## 4. Environment and routing

- `APP_PUBLIC_URL=https://<staging-web-origin>`
- `API_PUBLIC_URL=https://<staging-api-origin>` or same-origin proxy target as deployed.
- Web same-origin rewrite: `/api/v1/*` -> staging API. Browser auth requires exact Origin matching `APP_PUBLIC_URL`.
- `TRUST_PROXY` set only to trusted proxy peers/CIDRs.
- `WHATSAPP_SEND_MODE=log` and `EMAIL_SEND_MODE=log` until explicit live-test approval. Confirm per-org WhatsApp control is not overriding to live.
- Google browser callback must be reachable through the **same web origin** so the HttpOnly state cookie is present. If `API_PUBLIC_URL` is a different origin, browser Google login will fail closed; use same-origin callback/proxy or redesign securely.

## 5. Deployment sequence

1. Run offline gates: `npm run build`, `npm --prefix web run lint`, `npm --prefix web run typecheck`, `npm run test:unit`, `npm run test:security-offline`.
2. Apply migration 0035 on staging.
3. Deploy API, then web, from same commit.
4. Smoke test `/login`, `/api/v1/health` or equivalent, and unauthenticated API guards.
5. Test browser login/register/logout, refresh, and `/auth/me` with cookies.
6. Test agent vs manager assigned-conversation visibility.
7. Only after approval, run WhatsApp live gate checklist.

## 6. Rollback

- **Auth/session issue:** redeploy previous compatible API/web pair. If 0035 applied, it is backward-compatible as an additive table; do not drop it during incident.
- **WhatsApp risk:** set org send mode to log, disable receive if needed, stop outbound workers after assessing unknown jobs. Do not blindly replay unknown sends.
- **Credential exposure:** rotate affected secrets/tokens, revoke sessions, reverify Meta/webhook config, confirm old credentials rejected.
- Preserve audit logs and queue/job evidence before rollback cleanup.

## 7. Exit criteria before live WhatsApp

- Migration applied and verified.
- Cookie login/refresh/logout/CSRF checks pass in staging.
- Agent cannot access unassigned conversation/order/operations records.
- Webhook signature, dedupe, and receive controls verified with safe fixtures.
- Explicit written approval for company-owned number, test recipient, message content/template, and send window.
