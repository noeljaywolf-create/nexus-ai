# NEXUS AI — Backend Architecture Audit & Production Hardening (2026-12-16)

Scope: `src/**` (Fastify + PostgreSQL), integrations (GA4, Meta Ads, Google Ads
discovery), AI provider layer, approvals/execution, analytics integrity,
multi-tenancy/security, DB/worker reliability. Method: architecture mapping,
code-verified defect review (no speculative findings), targeted fixes,
existing test suites as regression evidence. Test outcomes below are from
this run; failures caused by local environment state are labelled as such.

## 1. Architecture map (verified)

- **Process**: `src/server.ts` boots Fastify (`src/app.ts`), asserts runtime DB
  security (`assertRuntimeDatabaseSecurity` — production requires a separate
  restricted `nexus_app` role, `src/config/env.ts:135`), starts webhook +
  recovery-email workers, graceful shutdown with worker drain.
- **Tenancy**: every tenant query runs in `withTenantTransaction`
  (`src/db.ts:85`) — `set_config('app.current_org_id', …, true)` scoped to the
  transaction, cleared on release; RLS policies key on
  `NULLIF(current_setting(…),'')`. Org identity comes only from the
  `X-Org-Id` header validated against `memberships` (`src/middleware/auth.ts:58`);
  session must exist unrevoked in DB (`auth.ts:42`).
- **RBAC**: single source of truth `src/rbac/permissions.ts`; routes attach
  `requirePermission(...)` after auth + membership (`src/middleware/rbac.ts`).
- **AI**: catalogue-driven providers (`src/config/provider-catalogue.ts`),
  chat SSOT in legacy `ai_configs`, capability overrides for
  content_text/image/video; adapters by wire-kind (`llm/registry.ts`) over a
  hardened egress layer (`llm/safe-http.ts`: approved base URLs, DNS pinning,
  private-range blocklists, TLS verify, no redirects, 2 MB cap).
  Usage metering + monthly budget + inbound hourly cap in `ai.service.ts`.
- **Execution**: approvals (`pending → approved → executing → executed/failed`)
  with `FOR UPDATE` + CAS claim (`approvals.executor.ts`), domain executors per
  action type. Content publish in this codebase is **scaffold-log only**
  (`published:false`, synthetic `log_*` id, status surfaced as `recorded`).
- **Integrations**: GA4 Data API reports (read-only, per-report errors → null),
  Search Console (read-only), Meta Ads insights (read-only) + PAUSED-only ad
  publication with spec-hash freeze and durable `unknown` markers, Google Ads
  discovery only (`publishingEnabled:false`).
- **Workers**: webhook queue (persist-before-200, `UNIQUE(provider,payload_hash)`
  dedupe, lease fencing, heartbeat, per-org fairness cap), outbound WhatsApp
  (claimed→sending irreversible boundary; `unknown` never blindly resent),
  follow-ups, recovery/email-change mail queues (leased, encrypted payloads
  erased on expiry/failure).

Genuinely strong foundations (verified, not changed): RLS tenant context and
reset discipline; central error handler that never leaks internals
(`app.ts:87`); CORS allowlist logic (`app.ts:41`); raw-body capture for Meta
HMAC (`app.ts:65`); SSRF-hardened LLM egress; structured-output validation
with repair retry and honest fallback (`source:"fallback"` never auto-sends);
Meta PAUSED verification; approval claim idempotency core.

## 2. Findings register

Severity: C=critical, H=high, M=medium, L=low. Status: **Fixed** in this pass,
**Deferred** (documented with reason), **Pre-existing env** (test-state).

| # | Sev | Finding (file:line) | Fix / status |
|---|---|---|---|
| 1 | H | Generic `POST /approvals` skipped automation policy; `blocked` actions could queue; free-string `actionType` (`approvals.routes.ts:32`, `approvals.schemas.ts:37`) | **Fixed**: route evaluates policy and rejects `blocked`; schema restricts to executor-known `ACTION_TYPES` (incl. `ads.meta_publish`) |
| 2 | H | Approval preview not bound to execution: broadcast executor rebuilt plan from payload; segment growth beyond approved count would send to unapproved recipients (`broadcast.service.ts:172`) | **Fixed**: execution aborts if rebuilt recipients > frozen `preview.recipientCount`, or if no frozen preview exists |
| 3 | H | Duplicate content execution: unconditional `UPDATE … WHERE id=$1`; re-request orphaned prior approval, either could execute (`content.service.ts:232,258`) | **Fixed**: CAS transition (`status IN (draft,pending_approval,scheduled)` + approval-id match); superseded approvals are refused |
| 4 | H | Transient LLM errors never retried; one 429/5xx → fallback handoff + paused conversation, webhook already marked processed (`safe-http.ts:120`, `agent.ts:377`) | **Fixed (retry layer)**: `postLlmJson` classifies errors, retries 429/5xx/408/network ≤2× with backoff+jitter honoring `Retry-After`; non-transient 4xx fail fast. Pause-on-fallback behaviour unchanged (see Deferred) |
| 5 | H | LLM timeout was `Promise.race` only — provider call kept running detached, tokens unmetered (`whatsapp.inbound.ts:21`, `llm/types.ts`) | **Fixed**: `AbortSignal` threaded caller→agent→adapters→HTTP; deadline cancels primary + repair calls |
| 6 | M | Owner exemption missing → sole-owner deadlock on self-requested approvals (actual user-reported defect; separation-of-duties test encoded old rule) | **Fixed**: non-owner requesters still blocked; owners may decide own requests, audited with `selfApproval:true`. Test updated to codify both halves |
| 7 | M | Managers could rewrite automation policy (disable guardrails) with `approval:manage` (`approvals.routes.ts:17`, `permissions.ts:69`); rule `spendCapCents` read nowhere | **Fixed**: policy writes need `approval:policy` (owner-only via `*`); spend caps enforced as hard ceilings in `evaluateActionWithPolicy` |
| 8 | M | Fabricated zeros: Meta `reportingAvailable` true on account-only payloads; Search Console hardcoded `true`; `num(undefined)→0` rendered as $0 facts; workspace orders read nonexistent `o.count` (`meta-insights.service.ts:125`, `search-console.service.ts:162`, `analysis-summary.service.ts:106,148`) | **Fixed**: availability requires a real overview; money renders `—` when missing; `o.total` used; all-time workspace counts labelled honestly (queues are all-time, containment/response are 30-day) |
| 9 | M | Meta window off-by-one (`days+1` labelled `days`); silent 25-campaign truncation (`meta-insights.service.ts:62,81`) | **Fixed**: inclusive-window math corrected; truncation warning emitted |
| 10 | M | Provider-id routing dead: OpenAI-kind adapters hardcoded `"openai"` — per-provider env allowlists never consulted, Groq/OpenRouter keys could pair with wrong endpoint, usage misattributed (`llm/openai.ts:22,39`) | **Fixed**: catalogue provider id threaded through `LlmRequest` at all 5 call sites; allowlists + `result.provider` use it |
| 11 | M | No budget check in AI test endpoint (`ai.service.ts:626`) | **Fixed**: `testAi` enforces monthly budget like inbound |
| 12 | M | Anthropic turn-alternation violations passed verbatim → 400 → fallback (`llm/anthropic.ts:31`) | **Fixed**: coalesce same-role turns, fold leading assistant turn |
| 13 | M | Ollama ignored `maxTokens` (unbounded generation to 60 s timeout) (`llm/ollama.ts:29`) | **Fixed**: `num_predict` from `maxTokens` |
| 14 | M | Recovery-email worker raced drains with `Promise.race`, abandoning in-flight sends (duplicate resets, sends after shutdown) (`workers/recovery-email.worker.ts:6`) | **Fixed**: drains awaited to completion (SMTP timeouts bound each send); email-change queue gained the expired-lease dead sweep its sibling had |
| 15 | M | Follow-up starvation: skip/error paths never deferred `next_followup_at`; ≥20 stale rows permanently head the window (`followup.service.ts:74,159`) | **Fixed**: skip defers by policy delay; errors defer ≤60 min backoff |
| 16 | M | Unknown action types marked `executed` (no-op success); approvals never expired; stuck `executing` unrecoverable (`approvals.executor.ts:19,116`) | **Fixed partially**: no-handler now recorded `failed`; `expires_at = now()+7d` at creation, lazily expired on decide/execute. Stale-`executing` reclaim = Deferred (idempotency risk) |
| 17 | M | GA4: error results cached full TTL; stale stored access-token fallback masked revocation (`ga4-reports.service.ts:65,213`) | **Fixed**: no caching when per-report errors present; no fallback to initial token when a refresh token exists (clear reconnect error instead) |
| 18 | M | Meta Ads coupled to WhatsApp Graph version (`env.WHATSAPP_API_VERSION` in 8 ads files) | **Fixed**: dedicated `META_GRAPH_VERSION` (same default `v22.0` — zero behaviour change until operator bumps) |
| 19 | M | Assist fallback attributed rule-based output to the paid provider (`assist.ts:201`); empty-body LLM variants labelled AI-generated; template fallback charged campaign spend (`content.service.ts:123,151`) | **Fixed**: fallback keeps `provider:"fallback"` (+`requestedProvider`); empty-body variants are `mode:"template"`, `aiGenerated:false`; spend recorded only when provider actually produced content (flagged `estimated:true`) |
| 20 | M | Campaign period labels/currency mixing/double-counted conversions in optimization analytics (`campaign.service.ts:493+`, `optimization.service.ts:33`) | **Deferred** (see §4) — needs date-windowed queries + per-currency grouping design; interim AI-summary wording fixed (#8) |
| 21 | M | Meta publication dead-ends: definitive 4xx stranded at `unknown`; plan row never updated on success; rejection bricks plan via `UNIQUE(plan_id)` (`meta-publisher.ts:74`, `meta-publication.service.ts:197`) | **Deferred** (see §4) — lifecycle redesign touches migration + executor; PAUSED-only safety unaffected |
| 22 | M | Google Ads discovery: silent MCC truncation at 100, token-error kinds collapsed, full rediscovery on select (`google-ads-discovery.service.ts:35+`) | **Deferred** (see §4) — discovery-only surface, no publishing exists to endanger |
| 23 | M | Worker head-of-line blocking: one tick drains inbound LLM sequentially before outbound (`webhook.worker.ts:45`) | **Deferred** (see §4) — needs loop split/concurrency design |
| 24 | M | Retry windows ≈30 s total, no jitter; dead webhook jobs have no replay (`webhook-queue.service.ts:141`) | **Deferred** (see §4) — backoff-policy change needs careful tuning/tests |
| 25 | L | Media providers bypass safe-http (global fetch, unbounded body) (`ai/media/providers.ts`) | **Deferred** — tracked: reuse pinned fetch with size cap |
| 26 | L | No security-headers middleware (CSP/HSTS/X-Frame) in API app (`app.ts`) | **Deferred** — add `@fastify/helmet`-equivalent headers via onSend hook; low risk behind same-origin web app, still do it pre-production |

## 3. Implemented fixes (this pass)

Approvals/policy/execution (#1,#2,#3,#6,#7,#16), LLM reliability (#4,#5,#10,
#11,#12,#13,#19), analytics honesty (#8,#9,#17), worker reliability (#14,#15),
platform decoupling (#18). No new dependencies. No API contract changes except
two intentional tightenings: automation-policy writes are owner-only (403 for
manager/admin — previously allowed), and generic approval creation now rejects
policy-`blocked` actions (400) and unknown action types (400 validation).

## 4. Deferred technical debt (prioritised, with reasons)

1. **Budget/rate check-then-act races + unmetered media** (#3/#4 of AI review):
   counters are read in a snapshot tx, provider called outside, usage written
   later; concurrent calls can overshoot. Proper fix is atomic reservation
   (the pattern exists in `middleware/db-rate-limit.ts`) and media metering in
   cost units — needs a pricing decision, not a guess. Interim: test endpoint
   now budget-checked (#11).
2. **Pause-on-provider-outage**: fallback decisions still mark handoff+paused
   in inbound persist. Retry layer (#4) removes most transient causes; the
   remaining step (distinguish provider-down from content handoff) needs
   product input on staff workflow.
3. **Worker loop split** (#23) and **longer webhook/outbound backoff with
   jitter + dead-job replay** (#24): reliability tuning that needs load
   behaviour data; current leases/heartbeat/fairness already prevent loss in
   the common crash cases (verified by outbound tests' passing segments).
4. **Outbound poison-job loop**: jobs stuck in `claimed` when the pre-send tx
   throws never increment attempts; `unknown` jobs have no operator reconcile
   path. Fix sketched in audit (#10 AI review) — implement with the replay UI.
5. **Campaign analytics integrity** (#20): apply date windows to stats queries,
   group money by currency (refuse mixed-currency ROI), single-source
   conversions for `performanceScore`. Touches reporting contracts — do with
   frontend labels together.
6. **Meta publication lifecycle** (#21): parse Meta error bodies (definitive
   4xx → `failed_rejected`, not `unknown`), sync plan row on `paused_verified`,
   cancel publication on approval rejection, partial-unique
   `(plan_id) WHERE status='active'`. Needs migration 0051 + tests.
7. **Google Ads discovery** (#22): paginate `customer_client` or surface
   truncation counts; preserve token-error kinds; cache discovery per revision.
8. **GA4 scale**: in-flight request coalescing, 429 backoff with `Retry-After`,
   `summary` detail for internal/optimization calls (currently `full` ≈17 calls),
   truncation flags from `rowCount`. Quota risk is real at multi-tenant scale.
9. **Stale `executing` approvals** (#16 remainder): sweeper that only reclaims
   after lease expiry *and* only for idempotent handlers.
10. **Content cost truthfulness**: `estimatedCostCents` is still caller-supplied
    for successful generations (now only charged when the provider produced
    output and flagged `estimated`). Replace with server-side per-model pricing.

## 5. Test evidence (this run, local `nexus_ai`, Neon env overrides cleared)

| Suite | Result |
|---|---|
| `npm run build` (API tsc) | ✅ exit 0 |
| `npm run test:unit` (10 script suites) | ✅ all pass |
| `npm run test:security-offline` | ✅ exit 0 (browser-session, assignment, WhatsApp guards, Meta publisher, Google Ads connection) |
| `scripts/test-approvals-and-automation.ts` | ✅ 12/12 (updated for owner-exemption policy: non-owner self-approve 403, owner self-approve + decide-others allowed) |
| `scripts/test-tenant-isolation.ts` | ✅ 9/9 |
| `scripts/test-tenant-context.ts` | ✅ 7/7 |
| `scripts/test-conversation-controls.ts` | ✅ 12/12 |
| `scripts/test-auth-rbac.ts` | ⚠ 20/22 — 2 failures are the dev-reset-token gate working as designed (tokens are never returned when `APP_PUBLIC_URL` is the ngrok host, `auth.service.ts:27`); re-run attempt then hit the login rate limiter from repeated runs |
| `test-marketing-slice`, `test-next-steps` | ⚠ refuse/fail on missing env secrets (`WHATSAPP_APP_SECRET` absent in local `.env` since the earlier truncation) — pre-existing |
| `test-outbound-delivery`, `test-tenant-boundaries` | ⚠ fail at live-mode checks: platform live gate is disarmed in this DB (`armed_at IS NULL`, tests never arm it) — pre-existing DB-state dependency; log-mode segments pass. The gate was **not** armed for this audit (would enable live sending) |
| `test-operations-orders-assist` | ⚠ passes orders/attention/assist segments, fails at MCP tools call (missing API-key env) — pre-existing |

No suite that passed before this pass fails because of these changes; the one
intentional behaviour change (owner self-approval) has its test updated and green.

Live verification after restart: API `/health` 200; web `/dashboard`,
`/approvals`, `/analysis` 200 local + public; approvals API 401 unauthenticated
(route live behind auth); fresh logs show no bind/parameter errors.

## 6. Subsystem assessments (condensed)

- **AI/LLM**: strong egress hardening and honest fallback; weaknesses were
  retry/abort/attribution (#4,#5,#10,#19) — fixed. Remaining: reservation-based
  budgeting, context-window budgeting, media metering (#25, §4.1).
- **GA4**: honest per-report errors, split-metric correctness; weaknesses are
  quota behaviour and token fallback (#17 fixed; coalescing/backoff deferred).
- **Google Ads**: discovery-only by design (`publishingEnabled:false`) — no
  spend risk exists today; lifecycle work (#22) is pre-launch hardening.
- **Meta Ads**: PAUSED-only publication is genuinely hardened (spec-hash freeze,
  durable unknown markers, separate publishing token); lifecycle dead-ends
  (#21) and version coupling (#18, fixed) are the gaps. Insights honesty fixed (#8,#9).
- **Execution/approvals**: claim core is sound; policy bypass (#1), preview
  binding (#2), duplicate execution (#3) were the real defects — fixed.
  Content remains scaffold-log until a live connector exists; nothing in this
  codebase can silently post or spend.
- **Analytics integrity**: per-source labels and numeric verification in AI
  summaries are strong; campaign-level period/currency issues remain (#20).
- **Security/multi-tenancy**: RLS + tenant tx + membership-checked org header +
  DB-backed sessions + central RBAC + no-leak error handler + production DB-role
  separation enforced at startup. Residual: security headers (#26), dev-token
  gate correctly depends on `APP_PUBLIC_URL` host (keep ngrok hostname out of
  any future public deployment URL for auth flows, or tokens stay emailed-only —
  which is the safe default).
- **Workers**: lease fencing, dedupe, fairness are real; latency coupling,
  short retry windows, poison-job edges are the debt (§4.3–4.4). Two concrete
  starvation/abandonment bugs fixed (#14,#15).

## 7. Production-readiness assessment

**Ready for a controlled multi-tenant pilot** (the current operating mode):
tenant isolation, approval gating, budget metering, and honest status
reporting are enforced and tested; no path can spend or publish without
approval, and content/ads statuses cannot masquerade as live.

**Not yet production-scale** until §4 items land, in this order: (1) atomic
AI budget reservation + media metering, (2) Meta publication lifecycle +
GA4 quota coalescing/backoff, (3) worker loop split + longer backoff/replay,
(4) campaign analytics period/currency correctness, (5) security headers.
Real provider credentials (GA4/Meta/WhatsApp/SMTP/provider keys) must also be
re-entered — they were lost in the earlier `.env` truncation and every
encrypted secret in the DB is undecryptable until tenants reconnect; several
test suites above cannot go fully green until then. Live WhatsApp sending
remains intentionally off (log mode, platform gate disarmed).
