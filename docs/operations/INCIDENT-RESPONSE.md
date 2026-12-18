# NEXUS AI — Incident Response

General rule: **never repeat a non-idempotent external action without evidence of
its outcome.** Meta/WhatsApp creations, sends and publications are only retried
after reconciliation. Everything below prefers "park the work durably" over
"guess".

First checks for any incident:
1. `GET /health` (DB reachable?).
2. Authenticated `GET /api/v1/operations/health` for the affected workspace
   (queue depths, alerts, budget).
3. `logs/api.err.log` / `logs/api.out.log` (JSON; request ids correlate).
4. Confirm the tenant: every count in the health endpoint is RLS-scoped.

## 1. Provider outages (LLM, GA4, Meta, Google, SMTP, WhatsApp)

**Symptoms:** LLM calls fall back to rule-based drafts and conversations move
to handoff; GA4/Meta sections show "temporarily unavailable" with a retry;
webhook jobs accumulate as `retry`.

**Actions:**
- Do not reconnect/re-authorize on network errors: transient failures are
  retried automatically (LLM: 2 retries with backoff honoring Retry-After).
- If errors say `invalid_grant`/`401`, that is auth expiry, not an outage:
  reconnect the provider in the UI (tenant action).
- Inbound backlog drains automatically when the provider recovers; monitor
  `operations/health` (`webhookEvents.retry/pending`).
- Dead webhook jobs (`webhookEvents.dead > 0`) are parked, not lost: after the
  provider recovers, replay them (see §5) and verify the message was not
  already processed (inbound ids dedupe).

**Escalate if:** backlog grows for > 30 min with no provider recovery signal,
or dead jobs appear.

## 2. Worker failures

**Symptoms:** `[webhook-worker] ... failed` log lines, stagnant queue counts,
outbound messages stuck `queued`.

- Workers run in-process and restart with the API. A crash mid-job leaves the
  job leased; after lease expiry (2 min default) another tick reclaims it
  (`SKIP LOCKED`).
- If an outbound job is stuck `claimed` repeatedly, check `outboundJobs` in the
  health endpoint and the job's `last_error`; the pre-send transaction failing
  every time is a bug/data issue (report with the job id).
- If jobs are `unknown`: the provider may have accepted the send. Resolve from
  delivery receipts or the provider console. **Do not requeue.**
- Graceful shutdown drains loops; on deploy, wait for the process to exit
  (15 s hard timeout) before starting the replacement.

## 3. Database failures

- `/health` returns 503: the app keeps serving errors rather than unbounded spend
  (rate limiter fails closed with 503).
- Check connectivity/credentials/disk, then the pool state in
  `operations/health` (`poolWaiting` high = saturation, raise `DB_POOL_MAX` or
  fix slow queries).
- After restart, pending jobs resume from the queue; no in-memory state is
  authoritative.
- Restore from backup only with the owner connection (`DATABASE_URL`), then
  re-run `npm run migrate`.

## 4. Messaging failures (WhatsApp)

- **Delivery failed** (provider error 131xxx): the conversation shows the
  failure detail; retry only with a fresh send after fixing the cause
  (template/window/consent).
- **Status unknown**: provider outcome ambiguous. Correlate by
  `provider_message_id`/callback data via delivery receipts; never resend
  blindly.
- **Live sending is off by default** (`WHATSAPP_SEND_MODE=log` + platform gate).
  "Recorded" replies were not delivered to customers; do not tell users they
  were.
- Consent/opt-out and the 24-hour service window are enforced server-side;
  do not work around them.

## 5. Advertising publication failures (Meta)

- **Definitive rejection** (`failed`, with provider code): nothing was created.
  Fix the reported parameter and submit a new request (the plan remains draft;
  the old attempt is terminal).
- **Unknown**: the POST may have succeeded. Open Ads Manager, find the PAUSED
  objects by name, then call
  `POST /api/v1/ads/plans/:id/meta/reconcile` with their ids. The endpoint
  verifies each object is PAUSED before recording it. It never creates or
  activates.
- **Approval rejected**: the publication is cancelled locally; re-request after
  correcting the spec.
- Never activate, raise budgets, or retry creation outside this flow. NEXUS
  creates PAUSED objects only.

## 6. AI budget incidents

- **Exhausted** (`ai_budget_exhausted`): AI calls for that workspace are refused (inbound moves to handoff, summaries show computed text, tests are blocked). Wait for the monthly reset or the operator raises
  `AI_BUDGET_TOKENS_PER_ORG_PER_MONTH`.
- **Suspicious usage**: `operations/health` shows settled + reserved tokens.
  Reservations expire after 10 minutes, so a crashed request cannot hold budget
  forever. Inspect `ai_usage_events` per provider/capability (tenant-scoped) to
  find the source; rotate provider keys if abuse is suspected.
- **Concurrent overshoot** should no longer be possible (reservation serializes per org); if total settled exceeds the cap, treat it as a bug with evidence from `ai_budget_reservations`.

## 7. Approval incidents

- **Stuck `executing`** (>15 min, health alert): the executor crashed after claiming. Inspect the API logs for the request id, verify the target resource state (content/broadcast/meta/quotes), and only then update the approval manually. Never re-execute a non-idempotent action without checking whether it already ran.
- **Pending forever**: approvals expire after 7 days; reject or re-request.

## 8. Security incidents

- Suspected key/token leak: rotate `JWT_SECRET` (forces re-login), revoke
  sessions (`sessions.revoked_at`), rotate provider credentials at the
  provider, and re-enter them in Settings. Rotate
  `SECRETS_ENCRYPTION_KEY` only via the keyring (keep the old key until
  re-encrypted).
- Cross-tenant suspicion: capture request id + user + org, run
  `npm run test:tenant-isolation`, and inspect RLS policies
  (`sql/migrations/0039_security_rls_reconcile.sql`).
- The API never returns stack traces; internal details are in `api.err.log`
  only.

## 9. Escalation

1. On-call engineer triages with the health endpoint and logs.
2. Escalate to the platform owner for: DB restore, live-gate changes,
   credential rotation, or any manual approval state edit.
3. Any action that could spend money, publish publicly, or send messages
   requires explicit scoped approval from the tenant owner/operator.
4. Write a short post-incident note: symptom, timeline, root cause, data
   impact (was anything sent/created twice?), and the fix.
