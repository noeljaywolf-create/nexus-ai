# NEXUS AI — Production Infrastructure Report

What the infrastructure actually is (verified from the repository and the
running system), what was validated, and what remains blocked.

## 1. Deployment target (evidence-based)

- **No Render configuration exists** in this repository (no `render.yaml`, and
  zero matches for `NEXUS_*` variables). The Render description in the brief is
  therefore **not verifiable / not applicable** here → BLOCKED.
- The actual local target: API `node dist/server.js` on :3002, Next.js web on
  :3001, ngrok public HTTPS `https://knoll-kept-guide.ngrok-free.dev`
  (`start-nexus.ps1`), PostgreSQL 17 on localhost. Dockerfile exists for
  containerized deployment.
- Repository HEAD: `81cecf2` plus an uncommitted changeset (the brief's
  commits `c31efb9`, `40fb516`, `19700a0`, `48f778c` do not exist locally or
  on origin → could not be inspected).

## 2. Configuration verification (`npm run verify:config`, 13/13 PASS)

| Check | Result |
|---|---|
| Runtime DB role differs from owner/migration role | PASS (`nexus_app` vs `postgres`) |
| Runtime role not superuser / no BYPASSRLS / not table owner | PASS |
| No tenant context ⇒ zero rows under runtime role | PASS (RLS enforced) |
| TRUST_PROXY explicit | PASS (`loopback`) |
| APP_PUBLIC_URL HTTPS (or strictly local) | PASS |
| Cookies HttpOnly / SameSite / Secure over HTTPS | PASS |
| CORS allows configured origin, refuses foreign origin | PASS |
| Security headers (nosniff, frame denial, CSP...) | PASS |

## 3. Database roles and privileges

- Owner/migration role: `postgres` (local). Runtime: `nexus_app` with table grants, RLS forced.
- Migrations run as owner (`npm run migrate`), idempotent via `schema_migrations` (0001–0059).
- Production startup refuses to boot if the runtime role equals the owner or lacks a separate `APP_DATABASE_URL` (`src/config/env.ts`).

## 4. Process separation (implemented this pass)

- `WORKERS_IN_API` env (default `true`, preserving local behaviour).
- New dedicated worker entrypoint `src/worker.ts` → `node dist/worker.js` with its own DB pool budget, graceful shutdown and fatal-error handling.
- Recommended deployment: one web process (`WORKERS_IN_API=false`) + one worker process, each with its own `DB_POOL_MAX` (see the performance report).

## 5. Health, readiness, liveness

- `GET /health` → 200 only when a DB round trip succeeds (3 s timeout), 503 otherwise. Suitable for container liveness/readiness.
- Tenant-scoped `GET /api/v1/operations/health` (owner/admin): queue depths, stuck work, AI budget, DB latency/pool, security telemetry, actionable alerts.
- Worker health is visible through queue depths and worker log lines.

## 6. Backups and restoration

- Backup script: `npm run backup:db` (`scripts/backup-db.ps1`, pg_dump + retention; executed: 1.3 MB dump). **Not scheduled** — wire into Task Scheduler/cron or use managed PITR.
- Restore is demonstrated and app-verified in `docs/operations/DISASTER_RECOVERY_TEST.md` (RPO ≈ 1 s, RTO ≈ 17 s, 9/9 checks).

## 7. Rollback

- Code rollback: redeploy the previous build (schema migrations are additive).
- Emergency external-action stop: `WHATSAPP_SEND_MODE=log`, unset `META_AD_PUBLISH_MODE`, disarm the platform live gate.
- No destructive migration editing; forward-only migrations.

## 8. Blocked / needs operator action

1. Real deployment target (Render or otherwise) and its secrets → BLOCKED.
2. Managed PostgreSQL backups/PITR scheduling → operator task.
3. Provider credentials for live WhatsApp/GA4/Meta → BLOCKED.
4. `pg_stat_statements` + a metrics backend in production → operator task.
