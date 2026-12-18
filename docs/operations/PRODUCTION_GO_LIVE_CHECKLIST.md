# NEXUS AI — Production Go-Live Checklist

Status legend: PASS (proven here), PARTIAL (proven in part), BLOCKED (needs
credentials/infrastructure), FAIL (must fix before go-live).

## 0. Scope corrections (evidence-based)

- Commits `c31efb9`, `40fb516`, `19700a0`, `48f778c` from the brief **do not
  exist** locally or on origin → BLOCKED (not reviewable). Current HEAD is
  `81cecf2` plus an uncommitted changeset.
- No Render configuration and no `NEXUS_*` variables exist in this
  repository → that deployment description is not applicable. The checklist
  below covers the actual configuration (`DATABASE_URL`, `APP_DATABASE_URL`,
  `TRUST_PROXY`, `APP_PUBLIC_URL`, …).

## 1. Go-live gates

| Gate | Status | Evidence / requirement |
|---|---|---|
| No unresolved critical security vulnerability | PASS | Adversarial 33/33, MCP 20/20; one High fixed (API-key auth under RLS), one Medium fixed (malformed JSON 500) |
| Tenant isolation automated | PASS | Cross-tenant 404/403, RLS direct-query, rollback context; tenant suites 9/9 + 7/7 |
| Authentication lifecycle | PASS | Forged/expired/revoked/replayed tokens all rejected |
| Approval enforcement + integrity | PASS | Policy-version and payload binding, single execution, expiry (`test:approval-integrity` 11/11) |
| Messaging idempotency (offline) | PASS | Duplicate webhooks, unknown-outcome quarantine, consent |
| Messaging live verification | **BLOCKED** | Needs staging WhatsApp credentials/authorization (`WHATSAPP_STAGING_REPORT.md`) |
| PostgreSQL integration tests | PASS | Real DB suites (adversarial, concurrency, MCP, events, budget, approvals, tenancy) |
| Migrations on clean DB | PASS | CI `db-security` job design + idempotent migrations 0001–0058 |
| Backup & restore demonstrated | PASS (drill) / PARTIAL (prod) | `DISASTER_RECOVERY_TEST.md`: RPO ≈ 1 s, RTO ≈ 17 s, 9/9 checks on restored copy |
| Browser E2E | PASS (local) / BLOCKED (CI) | 25 passed / 2 skipped across desktop/tablet/mobile |
| Concurrency / data integrity | PASS | Oversell, double refund, duplicate webhook, double approval claim |
| Load testing | PARTIAL | 10–500 concurrency, 0 errors; p95 ~2.4 s @100, ~6–8 s @500 on a workstation |
| Production configuration validated | PARTIAL | Role separation enforced at boot, TRUST_PROXY explicit, headers, CORS; real deployment target absent |
| Worker recovery | PARTIAL | Lease reclaim + self-healing tested; no live crash drill on prod infra |
| Observability | PARTIAL | Structured JSON logs + reqIds; no token/secret found in logs; no external error tracker/metrics backend configured |
| Deployment smoke tests | BLOCKED | No deployment target |

## 2. Must be done before real customers

1. Re-enter provider credentials (WhatsApp/Meta/Google/SMTP/LLM) and complete the WhatsApp staging run.
2. Set production env: strong `JWT_SECRET`, `SECRETS_ENCRYPTION_KEY` in a secret manager, `APP_DATABASE_URL` restricted role, `TRUST_PROXY` per topology, `APP_PUBLIC_URL` HTTPS, `CORS_ALLOWED_ORIGINS`.
3. Enable automated PostgreSQL backups + PITR; copy `MEDIA_STORAGE_DIR`; rehearse restore on the managed DB.
4. Keep live sending off (`WHATSAPP_SEND_MODE=log`, gate disarmed) until the staging report is signed.
5. Configure an error tracker/uptime monitor for `/health` and a per-workspace `operations/health` poll.
6. Commit the changeset and let CI run (currently uncommitted local work).

## 3. Final assessment

NEXUS AI is **safe for a controlled pilot** with real organizations and
employees today: tenant isolation, authorization, approval integrity and
honest status reporting are enforced and adversarially tested. It is **not yet
cleared for live customer messaging or live advertising** (BLOCKED on
credentials/authorization), and production-scale performance and monitoring
remain PARTIAL until tested on production-class infrastructure.
