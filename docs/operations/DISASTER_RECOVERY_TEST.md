# NEXUS AI — Disaster Recovery Test (executed)

Command: `npm run test:dr` (`scripts/test-disaster-recovery.ts`). A real
isolated drill against the local PostgreSQL 17 cluster: create a disposable
database, `pg_dump` the source, restore it, verify migrations/rows/RLS/app,
then drop the copy. The source database is only read.

## Measured results (latest run, 2026-12-17)

| Measure | Value |
|---|---|
| Dump time | ~1.2 s |
| Restore time | ~4.4 s |
| **RPO** (data-loss window at restore) | **≈ 1 s** (age of the backup at restore; in production the RPO equals the backup/PITR interval) |
| **RTO** (drill start → verified restored system) | **≈ 17 s** on this workstation (no snapshot download). With a managed snapshot download, expect minutes. |
| Checks passed | 9/9 |

## Verified on the restored copy

1. Row counts identical to source for organizations, users, memberships,
   messages, conversations, orders, approval_requests, domain_events,
   ai_usage_events (+ migration count).
2. `npm run migrate` on the restored DB: every migration reports skip.
3. Application boots against the restored DB (separate process, env re-read).
4. Registration and login work.
5. Tenant-scoped writes work.
6. **RLS isolation holds**: a second tenant cannot read the first tenant's row.
7. Pre-existing restored data is present and readable.
8. Without tenant context the restricted role sees no organizations (RLS).

## Critical finding from the first drill attempt (fixed)

Restoring with `--no-owner --no-privileges` and then connecting the app as the
restore owner **bypassed RLS** (a cross-tenant read returned 200). The drill
now keeps privileges (`--no-owner` only) and runs the application as the
restricted `nexus_app` role. Lesson for production restores: **never run the
app as the table owner**; restore grants and use `APP_DATABASE_URL`.

## How to repeat in production

1. Restore the snapshot into a new database with the owner role.
2. Run `npm run migrate` (idempotent).
3. Start the app with `DATABASE_URL`=restored owner URL and
   `APP_DATABASE_URL`=restricted role URL for that database.
4. Run: `GET /health`, an authenticated `operations/health`, one inbox read,
   and `npm run test:tenant-isolation` against it.
5. Record measured RPO/RTO here before declaring recovery readiness.

## Limitations

- Local workstation cluster, not a managed production database (no network
  snapshot download, no PITR replay tested).
- Media files (`MEDIA_STORAGE_DIR`) are not part of the SQL dump; production
  backups must copy them separately.
