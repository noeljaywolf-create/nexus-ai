# NEXUS AI — Deployment Runbook

How this repository is actually built, configured, started, verified and
rolled back. (Environment table: `PRODUCTION-READINESS.md`; recovery:
`DISASTER_RECOVERY.md`.)

## 1. Artifacts

- API: `npm run build` → `dist/`, start `node dist/server.js` (port `PORT`, default 3002).
- Web: `npm --prefix web run build`, start `npm --prefix web start` (port 3001).
- Local all-in-one: `start-nexus.ps1` (API + web + ngrok; clears Neon overrides, rotates logs).
- Container: `Dockerfile` in the repo root.

## 2. Pre-deploy checklist

- [ ] `npm run build` and `npm --prefix web run build` pass.
- [ ] CI green (unit, security-offline, db-security job, workflow-e2e).
- [ ] Database snapshot taken.
- [ ] Secrets present: `DATABASE_URL`, `APP_DATABASE_URL` (non-owner role),
      `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY`, `APP_PUBLIC_URL`, SMTP if recovery mail is on.
- [ ] `TRUST_PROXY` matches the actual proxy topology (never `true` blindly).
- [ ] `WHATSAPP_SEND_MODE=log` unless live sending is explicitly authorized.

## 3. Deploy steps

1. Take a DB snapshot.
2. `npm ci && npm run build` (API), `npm --prefix web ci && npm --prefix web run build`.
3. `npm run migrate` (idempotent; each file applied once).
4. Restart the API process (graceful shutdown drains workers ≤ 15 s).
5. Restart the web process.
6. Smoke tests:
   - `GET /health` → 200.
   - `GET /` → 200.
   - Web `/login` → 200.
   - Authenticated `GET /api/v1/operations/health` → alerts list (owner/admin).
   - One inbox read + one approval list read.
7. Watch `logs/api.err.log` (or container logs) for 10 minutes.

## 4. Rollback

- Redeploy the previous build; the schema is additive so the old code still runs.
- If a bad migration shipped: write a new forward migration (never edit applied ones).
- Emergency stop for external actions: `WHATSAPP_SEND_MODE=log`, unset
  `META_AD_PUBLISH_MODE`, disarm the platform live gate.

## 5. CI

`.github/workflows/checks.yml`:
- `validate`: build, unit checks, security-offline, web typecheck.
- `db-security`: disposable PostgreSQL 17 → migrate → adversarial security,
  concurrency/integrity, tenant isolation/context, approvals, events, budget, hardening.
- `workflow-e2e`: core journey, exceptions, onboarding E2E flows.

## 6. Render / `NEXUS_*` configuration

The brief described a Render deployment with `NEXUS_*` variables. **None of
that exists in this repository** (`0` matches; no `render.yaml`). If such a
deployment exists elsewhere, its configuration cannot be audited from here →
**BLOCKED**. For this codebase use the variables in §2.
