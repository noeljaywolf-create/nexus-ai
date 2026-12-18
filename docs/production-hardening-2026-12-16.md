# NEXUS AI — Production Hardening & Reliability Engineering (2026-12-16)

Follow-up to `docs/backend-audit-2026-12-16.md`. This pass moved the platform
from "pilot-ready" toward production-grade reliability: atomic AI budget
enforcement, media metering, Meta publication lifecycle, GA4 quota behaviour,
worker separation, financial integrity, security headers, operational health,
and regression tests for each fix. All changes were verified with executed
builds/tests; no live provider operations were performed.

## 1. Atomic AI budget management

**Risk (before):** budget was check-then-act — `SUM(total_tokens)` was read in
a snapshot transaction, the provider was called outside any transaction, and
usage was written afterwards. Two concurrent requests both passed against the
same remaining budget; skipped replies lost usage entirely; media calls never
consumed budget because they recorded `total_tokens = NULL`.

**Implemented** (`sql/migrations/0051_ai_budget_reservations_media_usage.sql`,
`src/modules/ai/ai-budget.ts`):
- `ai_budget_reservations` (RLS + FORCE RLS, tenant policy): reserved tokens,
  actual tokens, status `reserved/settled/released/expired`, expiry, optional
  idempotency key (unique per org), provider/model/capability.
- `reserveAiBudget()`: short tenant transaction that takes `FOR UPDATE` on the
  organization row (serializes reservations per tenant), lazily expires
  abandoned reservations, sums settled usage + active reservations, and only
  inserts when `committed + estimate <= budget`. Concurrent requests can no
  longer both pass.
- `settleAiReservation()`: one-way transition inside the caller's recording
  transaction; actual provider tokens replace the estimate and the usage event
  is written in the same transaction. A repeated settle returns false and never
  double-charges. No provider usage → the reservation is released (nothing
  charged) unless the caller requires an event row.
- `releaseAiReservation()` for aborted/failed calls before any usage.
- Wired into: WhatsApp/Meta inbound chat (`whatsapp.inbound.ts`), the AI test
  endpoint, and the analysis AI summary. Inbound settlement now happens on
  EVERY post-call path (including automation-changed skips) so real spend is
  never invisible.
- Budget visibility includes active reservations: `getAiUsageSummary()` now
  returns `reservedTokensActive`, and `remainingTokens/budgetExceeded` account
  for them; `getAiBudgetSnapshot()` exposes org-level state.

**Tested** (`scripts/test-ai-budget-concurrency.ts`, `npm run test:ai-budget`,
12 assertions): two simultaneous reservations against the last available
tokens → exactly one succeeds; repeated settlement is a no-op; exactly one
usage row with actual tokens; release frees the estimate; idempotency key does
not double-reserve; expired reservations stop counting; duplicate media events
count once and stay tenant-scoped.

**Remaining limitation:** token counts are provider-reported; providers that
report no usage still settle with `actual_tokens = NULL`. Cost in currency is
still derived from the caller's estimate for media (now flagged `estimated`),
not a per-model price table.

## 2. Media usage and storage metering

- `media_usage_events` (RLS): kind, bytes, units, source, dedupe key.
- Inbound WhatsApp media records one event per successfully stored binary,
  deduplicated by provider media id (`wa_media:<id>`), so duplicate webhook
  deliveries cannot double count; failed downloads record nothing.
- Generated image/video record one unit only after the provider succeeded and
  the content item was stored.
- Tenant cap: `AI_MEDIA_MAX_EVENTS_PER_ORG_PER_MONTH` (default 0 = unlimited,
  metering always recorded) enforced before paid generation.
- Visibility: `getMediaUsageSummary()` returns monthly events, bytes and
  per-kind breakdown.

**Remaining limitation:** storage quota is enforced at the operation level,
not by deleting old media; retention/deletion policy is not automated yet.

## 3. Meta Ads publication lifecycle

`sql/migrations/0052_meta_publication_lifecycle.sql`,
`src/modules/ads/meta-publisher.ts`, `meta-publication.service.ts`,
`approvals.service.ts`.

- Explicit states: `awaiting_approval → queued/creating → unknown →
  paused_verified`, plus terminal `rejected/failed/cancelled`; attempt count,
  last error and next attempt are stored. One ACTIVE publication per plan
  (partial unique index) replaces `UNIQUE(plan_id)`, so a rejected/failed
  attempt no longer bricks the plan.
- `MetaPublishError` classifies failures: definitive client errors (e.g. 400,
  code 100/1487534) mean nothing was created → terminal `failed` with the
  bounded provider message; 5xx/429/network/timeout stay `unknown` (may have
  succeeded) → reconciliation required, never a blind retry.
- Approval rejection cancels the publication locally.
- Successful creation now syncs the plan (`status='paused'`,
  `external_campaign_id`, `last_synced_at`) instead of leaving a permanent draft.
- New read-only reconcile endpoint `POST /ads/plans/:id/meta/reconcile`:
  the operator supplies Ads Manager object IDs; each is read from Meta and must
  be PAUSED before being recorded. It never guesses IDs and never creates.
- Meta Graph versioning is independent of WhatsApp (`META_GRAPH_VERSION`).

**Tested:** classification with a mocked fetch (definitive 400/code 100 vs
ambiguous 500/429/network; success returns the id) in
`scripts/test-hardening-regressions.ts`.

**Remaining limitation:** reconciliation needs the IDs from Ads Manager
(Meta offers no reliable search-by-name); real publication needs live Meta
credentials and is not exercisable here.

## 4. GA4 and external API reliability

`ga4-reports.service.ts`, `optimization.service.ts`:
- In-flight request coalescing for identical GA4 reports and for OAuth token
  refreshes (concurrent dashboard + optimization loads no longer duplicate
  quota-consuming calls).
- 429 handling: one bounded retry with jittered delay; error classification
  unchanged (permission vs quota vs auth).
- Results containing per-report errors are not cached for the full TTL.
- No fallback to a stored initial access token when a refresh token exists
  (masked revocation) — a clear reconnect error is returned instead.
- Internal optimization reports use `detail:'summary'` (~4 calls instead of
  the full ~17-call fan-out).
- `reportingAvailable` reflects real data: Meta requires an actual overview
  row (account-only payloads no longer count); Search Console requires the
  overview query to have returned. Missing money renders `—`, never `$0`.
- Meta time window fixed (inclusive range = exactly N calendar days) and
  campaign truncation at the API limit is now warned about.

**Remaining limitation:** GA4 dims are still capped at the API `limit` without
pagination (rowCount is stored but not surfaced); histogram of quota use per
property is not exposed.

## 5. Background worker reliability

`src/workers/webhook.worker.ts` now runs three independent loops (inbound
webhooks, outbound WhatsApp, follow-ups) instead of one sequential tick. A slow
inbound LLM call can no longer delay outbound messaging or follow-ups for the
whole instance. Each loop awaits its drain to completion (no detached work),
has a `running` guard and is drained on shutdown.
- Recovery-email worker: the `Promise.race` that abandoned in-flight sends was
  removed (SMTP timeouts bound each send); the email-change queue gained the
  same expired-lease dead sweep as its sibling.
- Follow-up drain: ineligible and erroring candidates are deferred
  (`next_followup_at`) instead of monopolising the oldest-first window.
- Outbound poison-job loop and `unknown` reconciliation: **not yet changed**
  (see remaining risks).

## 6. Campaign financial and attribution integrity

`campaign.service.ts`, `optimization.service.ts`:
- Money is grouped per currency (`metadata.currency`, missing → `UNKNOWN`):
  `roi.byCurrency`, `mixedCurrency`, `currencyExplicit` are returned so the UI
  can refuse a cross-currency total. `optimization.summary` exposes
  per-currency paid revenue and sets `paidRevenueCents = null` when mixed.
- `getCampaignInsights` stats are now scoped to its declared `periodDays`
  (previously all-time numbers under a period label); the lifetime stats
  endpoint is unchanged.
- Overview aggregate and per-currency order revenue use the same paid-status
  set, so the two reconcile.
- `performanceScore` no longer double-counts conversions (a converted tracking
  event creates the converted lead; it takes the max, not the sum).
- Workspace AI-summary facts are honestly labelled (all-time campaign/order
  totals; 30-day containment/response) and the nonexistent `o.count` field was
  replaced with `o.total`.

**Remaining limitation:** tracking events have no enforced currency, so
`UNKNOWN` groups remain until ingestion validates currency. Campaign-level
attribution across periods still depends on `occurred_at` integrity.

## 7. Security hardening

- Security headers on every API response (no dependency): `nosniff`,
  frame denial, `no-referrer`, restrictive CSP, permissions policy, and HSTS
  when the public URL is HTTPS.
- Automation-policy writes are owner-only (`approval:policy`), so managers can
  no longer disable the guardrails that apply to them; per-action spend caps
  are enforced as hard ceilings.
- Generic approval creation is policy-evaluated (blocked actions cannot queue)
  and restricted to executor-known action types.
- Approvals expire (7 days) and are enforced lazily on decide/execute.
- Existing controls preserved: RLS + forced RLS, tenant transaction context,
  membership-checked `X-Org-Id`, DB-backed session validation, central error
  handler without internal leakage, CORS allowlist, webhook HMAC over raw
  body, encrypted credential storage, production DB-role separation at boot.

## 8. Observability

- New tenant-scoped `GET /api/v1/operations/health` (`audit:read`; owner/admin
  via the role matrix): DB latency and pool state, queue depths (webhook,
  outbound, approvals, Meta publications), AI budget utilisation incl. active
  reservations, and a computed `alerts` list with only actionable items
  (dead webhooks, backlog, outbound unknown/failed, stuck executing
  approvals, stale pending approvals, Meta unknown/failed, budget ≥80%/100%,
  slow DB). Every read runs inside the tenant transaction (no cross-tenant
  counts).
- Existing structured JSON logs with request ids and redacted URL serializer
  are unchanged; no new noisy monitoring was added.

## 9. Deployment verification (this run)

- API build (`tsc`) ✅, web typecheck ✅ (no web change in this pass).
- Migrations 0051, 0052 applied to local `nexus_ai` ✅.
- Services restarted via `start-nexus.ps1`: API `/health` 200 with
  `X-Content-Type-Options: nosniff`, web `/dashboard` & `/analysis` 200,
  public ngrok `/dashboard` & `/login` 200, `/api/v1/operations/health` 401
  unauthenticated (route live behind auth).

## 10. Test results

| Suite | Result |
|---|---|
| `npm run build` | ✅ |
| `npm run test:unit` | ✅ 17 assertions, all script suites |
| `npm run test:security-offline` | ✅ all pass |
| `npm run test:ai-budget` (new) | ✅ 12/12 |
| `npm run test:hardening` (new) | ✅ 16/16 |
| `scripts/test-approvals-and-automation.ts` | ✅ 12/12 |
| `scripts/test-tenant-isolation.ts` | ✅ 9/9 |
| `scripts/test-tenant-context.ts` | ✅ 7/7 |
| `scripts/test-conversation-controls.ts` | ✅ 12/12 |

Environment-dependent (pre-existing, documented in the audit): auth-rbac dev
reset-token assertions depend on `APP_PUBLIC_URL` being localhost (the gate
correctly refuses to expose tokens via the public ngrok host); marketing-slice /
next-steps / MCP segment need `WHATSAPP_APP_SECRET`/API-key env vars that were
lost in the earlier `.env` truncation; outbound-delivery and tenant-boundaries
live-mode checks need the platform live gate armed, which was deliberately NOT
done. Live WhatsApp/ad publication was not enabled.

## 11. Remaining risks (prioritized)

1. **Outbound poison-job loop / `unknown` reconciliation** (worker) — a job
   stuck in `claimed` when the pre-send tx throws never increments attempts;
   `unknown` sends have no operator reconcile UI. Next increment.
2. **Media cost in currency** is caller-estimated; a per-model price table is
   needed for true cost accounting.
3. **Webhook/outbound retry windows** are short (~30 s total, no jitter) and
   dead webhook jobs have no replay command; the health endpoint now surfaces
   them, but a replay tooling increment is still needed.
4. **Google Ads discovery** truncation/token-error kinds and full rediscovery
   on select (pre-launch surface; no publishing exists).
5. **GA4 top-N truncation** flags and per-property quota telemetry.
6. **Campaign currency validation at ingestion** (currently UNKNOWN groups).
7. **Media retention/deletion policy** (storage quota only metered).
8. **Context/token budgeting** for long conversations (history is last-20
   with no window accounting) and Ollama `num_predict` now bounded but no
   prompt trimming.
