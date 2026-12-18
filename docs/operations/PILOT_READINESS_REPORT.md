# NEXUS AI — Pilot Readiness Report

Evidence-based assessment for a first controlled organizational pilot.
All results were executed in this workspace on 2026-12-16/17; external
dependencies that were unavailable are marked BLOCKED, never PASS.

## 1. Acceptance table

| Requirement | Status | Evidence | Remaining risk |
|---|---|---|---|
| No unresolved critical security issues | PASS | Adversarial 33/33, MCP 20/20, approval integrity 11/11; 1 High + 1 Medium found and fixed | No MFA; org-level MCP keys |
| Tenant isolation verified | PASS | Cross-tenant 404/403, RLS direct query, rollback context, isolation 9/9 + context 7/7 | Workers use system context by design |
| Approval integrity intact | PASS | Payload hash + policy version binding, stale refusals, single execution (`test:approval-integrity`) | Policy recheck is at execution; no cryptographic signature |
| Backup and restoration proven | PASS (drill) | Real dump/restore, RPO ≈ 1 s, RTO ≈ 17 s on a restored DB with app checks (`DISASTER_RECOVERY_TEST.md`) | Managed-prod PITR not exercised |
| Monitoring and incident procedures operational | PARTIAL | Health endpoint with actionable alerts; incident + go-live docs; log redaction verified | No external alert routing/metrics backend yet |
| Critical business workflows pass | PASS | Pilot workflows 24/24 (A–E, onboarding) | WhatsApp inbound is data-layer simulated |
| Authorized messaging works in staging | **BLOCKED** | Offline semantics pass; no staging credentials/authorization | Live delivery unproven |
| Production configuration verified | PARTIAL | `verify:config` 13/13 on real config; no real deployment target exists | Render/`NEXUS_*` setup not present in repo |
| Staff management | PASS | Members endpoints (owner/admin), last-owner guard, RBAC |
| Customer import | PASS | Per-row failure isolation |
| Performance target (p95 < 2 s @100) | PASS (pool 30) | 679–1342 ms p95 across ordinary endpoints | Workstation variance; inbox aggregates are heaviest |
| Browser E2E | PASS (local) | Playwright 25 passed / 2 skipped across 3 viewports | Not in CI (no browser channel) |
| Pilot deploy smoke test | BLOCKED | No deployment target authorized/available |

## 2. Verdict

**Conditional GO for a controlled pilot of non-messaging workflows** (CRM,
orders, inventory, approvals, analytics dashboards, assistant with retrieved
data) in a real organization.

**NO-GO for live customer messaging or live advertising** until:
1. Authorized WhatsApp staging credentials are supplied and
   `WHATSAPP_STAGING_ACCEPTANCE.md` is fully checked.
2. Provider credentials (AI/GA4/Meta/Google/SMTP) are re-entered.
3. An operator polls `operations/health` (or wires alert routing) and manages backups.

## 3. Unresolved issues / technical debt

1. Outbound poison-job loop (`claimed` jobs that never increment attempts) and
   no operator reconcile UI for `unknown` sends.
2. Webhook retry window ~30 s with no jitter; dead jobs have no replay command.
3. No external metrics/error backend; alert routing is manual.
4. Staff invitation needs the invitee to register first (no email invite).
5. No payment/billing processor connected.
6. MCP uses organization API keys (no per-user OAuth identity).
7. Google Ads is discovery-only; Meta publication needs live credentials to
   verify end-to-end.

## 4. Reproduce everything

```powershell
Remove-Item Env:DATABASE_URL, Env:APP_DATABASE_URL, Env:OWNER_DATABASE_URL -ErrorAction SilentlyContinue
npm run build; npm run test:unit; npm run test:security-offline
npm run test:adversarial; npm run test:concurrency; npm run test:mcp-security
npm run test:approval-integrity; npm run test:events; npm run test:ai-budget
npm run test:hardening; npm run test:pilot
npm run test:tenant-isolation; npm run test:tenant-context
npm run verify:config
npm run test:dr          # isolated backup/restore drill
npm run test:load        # performance ladder
```
