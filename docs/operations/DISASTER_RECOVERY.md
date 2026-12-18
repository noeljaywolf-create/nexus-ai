# NEXUS AI — Disaster Recovery

Objectives and procedures for losing data, workers, the database or a
provider. Operational triage detail is in `INCIDENT-RESPONSE.md`.

## 1. Objectives

| Metric | Target |
|---|---|
| RPO (max data loss) | ~5 minutes with continuous PostgreSQL backups (WAL / managed PITR); 0 for committed transactions after restore point |
| RTO (restore to service) | ≤ 1 hour with a managed database snapshot |
| Queue durability | Inbound webhooks are persisted before the 200 to Meta; outbound jobs live in the DB, not memory |

Everything authoritative is in PostgreSQL (messages, orders, approvals,
events, reservations) plus inbound media files in `MEDIA_STORAGE_DIR` and the
encryption keys in the environment. **Losing `SECRETS_ENCRYPTION_KEY` is data
loss** for every stored provider credential (tenants must reconnect).

## 2. Backup requirements

1. PostgreSQL: automated daily snapshots + WAL/PITR enabled; retention ≥ 14 days.
2. Before every migration: a snapshot or `pg_dump`.
3. `MEDIA_STORAGE_DIR`: periodic copy (media rows reference storage paths).
4. Secrets: store `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY` (and previous keys)
   in a secret manager, never only in one `.env`.
5. Quarterly restore rehearsal into a disposable database.

## 3. Restore procedure (verified pattern, no production DB here → BLOCKED for live drill)

```powershell
# 1. Provision a replacement database and restore the latest snapshot / PITR target.
# 2. Point DATABASE_URL (owner) at it and run migrations to confirm schema head:
$env:DATABASE_URL = 'postgresql://owner:...@host:5432/nexus_restored'
npm run migrate          # must report every migration as skip (already applied)
# 3. Sanity queries (counts must be plausible, not zero):
#    SELECT count(*) FROM organizations; SELECT count(*) FROM messages; SELECT count(*) FROM outbound_jobs;
# 4. Start the API with the restored DATABASE_URL + APP_DATABASE_URL and the SAME encryption keys.
# 5. Verify /health, then an authenticated operations/health call, then one inbox read.
```

If the restore point predates the latest outbound sends, messages in
`sending`/`unknown` are quarantined by design: reconcile against provider
receipts before any resend.

## 4. Scenario playbooks

| Scenario | Procedure |
|---|---|
| **Database down** | API returns 503 from `/health`; rate limiter fails closed. Restore connectivity or fail over to the replica. Workers resume from the queue after reconnect; leases expire and jobs are reclaimed. |
| **Database corrupted / lost** | Restore from snapshot/PITR (§3), verify counts, restart, reconcile `unknown` sends. |
| **Worker crash** | Leases expire (2 min), rows are reclaimed with `SKIP LOCKED`; the website claim function self-heals stuck runs after 20 min. No action needed unless the same job repeatedly fails (then dead-letter and investigate). |
| **Application restart** | Stateless processes; sessions are in the DB, so users stay logged in; in-flight sends may become `unknown` → reconcile, never resend. |
| **Provider outage (LLM/GA4/Meta/SMTP)** | Degrade honestly: unavailable sections, computed summaries, queued mail. Queues drain after recovery. |
| **Encryption key lost** | Unrecoverable for stored provider secrets: reconnect every integration. Rotate with the keyring (previous key) when changing keys deliberately. |
| **Compromised JWT secret** | Rotate `JWT_SECRET` → all sessions invalid (re-login required). |
| **Compromised provider token** | Revoke at the provider, rotate, re-enter in Settings; check audit for use. |
| **Accidental mass approval** | Approvals are audited with actor + `selfApproval`; revoke provider tokens for live actions; scaffold-log actions have no external effect. |

## 5. Rollback

- Code: redeploy the previous build (stateless; DB schema must remain
  backward compatible for one release).
- Migrations: additive-only in this programme (new tables/indexes/functions);
  never edit an applied migration. Rolling back a schema change requires a
  new forward migration.
- Feature-level: disable via env (live gates, `META_AD_PUBLISH_MODE`,
  `WHATSAPP_SEND_MODE=log`).

## 6. Drill record

- Restored-database drill against production infrastructure: **BLOCKED**
  (no production database access in this environment).
- Local rehearsal available: create a copy database, run the migrate
  idempotency check and sanity queries; the procedure above is the script.
