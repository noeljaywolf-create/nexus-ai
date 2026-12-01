# Engineering notes

The interesting problem in NEXUS is not generating a reply. It is deciding who may act, preserving the right customer context, and recording what actually happened when providers, workers, and people race.

These notes describe implemented approaches and their limits. They do not claim formal verification, exactly-once delivery, or proven production-scale throughput.

## 1. Tenant isolation beyond route filters

**Problem.** A missing organization predicate can expose data. Connection pooling introduces another risk: request-local identity can accidentally survive and influence a later request.

**Approach.** I use a restricted non-owner runtime role and `withTenantTransaction()` to set organization/user context locally to the transaction. RLS policies scope tenant records; cleanup resets the context before the connection is returned. Narrow pre-tenant helpers resolve verified inbound accounts and discover due work without exposing general tenant reads.

**Important detail.** PostgreSQL can leave a custom setting defined but empty after reset. Policies use `NULLIF(..., '')` before UUID conversion, avoiding both leaked context and invalid casts. Production startup checks reject unsafe role capabilities and missing RLS requirements.

**Evidence:** [`src/db.ts`](../src/db.ts), [`src/config/startup.ts`](../src/config/startup.ts), [`0003_rls_empty_context_hardening.sql`](../sql/migrations/0003_rls_empty_context_hardening.sql), `scripts/test-tenant-context.ts`, `scripts/test-tenant-isolation.ts`.

**Limit.** RLS is not protection from a compromised database owner or privileged administrative connection. Raw pre-tenant webhook queues and identity data need separate access and retention controls.

## 2. Delivery when the provider's answer is uncertain

**Problem.** A provider can accept a message just before a network timeout. Automatically retrying may send the customer two messages; marking it failed may be equally wrong. Receipts may arrive before the send response or out of order.

**Approach.** I persist outbound intent transactionally, claim work with leases, commit the `sending` boundary before HTTP, and reconcile results with durable receipts. Dispatch rechecks eligibility rather than trusting conditions at enqueue time. Idempotency keys stop duplicate client submissions from creating separate intents.

| Failure | Behaviour |
| --- | --- |
| Worker dies before dispatch | An expired lease allows safe reclaim |
| Provider throttles | Bounded backoff/retry |
| Definite provider rejection | Failed, without blind retry |
| Timeout or uncertain acceptance | `unknown`, without automatic resend |
| Receipt arrives early or twice | Persist, deduplicate, and reconcile |
| Late status follows delivered/read | Do not regress a confirmed higher delivery state |

**Evidence:** [`outbound.service.ts`](../src/modules/whatsapp/outbound.service.ts), [`webhook-queue.service.ts`](../src/modules/webhooks/webhook-queue.service.ts), `scripts/test-outbound-delivery.ts`, `scripts/test-next-steps.ts`.

**Trade-off.** The system favours lower duplicate risk over automatic recovery of ambiguous sends. It does not promise exactly-once external delivery. `queued` means persisted intent, not provider acceptance or customer delivery.

## 3. Human handoff must survive retries and restarts

**Problem.** A UI-only pause can disappear after restart. An already queued AI response may send after staff take control. A new inbound message must not silently undo a human handoff or customer opt-out.

**Approach.** I persist pause state and an automation revision, cancel eligible unsent AI work during handoff, and require explicit resume. Dispatch evaluates current state. Contact consent is stored with events/evidence; opted-out contacts remain blocked until consent is deliberately restored.

**Evidence:** [`conversation-controls.ts`](../src/modules/whatsapp/conversation-controls.ts), [`consent.service.ts`](../src/modules/contacts/consent.service.ts), `scripts/test-conversation-controls.ts`, `scripts/test-operations-orders-assist.ts`.

**Limit.** An external action already in flight cannot be recalled. State transitions distinguish unsent, sending, and unknown work rather than claiming cancellation of everything.

## 4. OAuth is a sequence of states, not a green button

**Problem.** Users should not create developer apps or paste expiring tokens. But successful sign-in does not identify the intended analytics property, site, or ad account. Mixing those states produced missing `siteUrl` and `adAccountId` errors.

**Approach.** I separate platform app configuration, workspace authorization, asset discovery, selection, and verification. State is HMAC-signed and expiring. Tokens are encrypted at rest, and configuration responses use presence flags. Meta Ads can use dedicated app credentials without changing WhatsApp's app. Its requested scope is only `ads_read`.

Asset selection is explicit. Meta account selection rechecks provider access and conditionally updates the integration revision; verification reports stale configuration rather than overwriting a newer change. Missing assets produce a guided action, not a raw schema error.

**Evidence:** [`google-oauth.service.ts`](../src/modules/ads/google-oauth.service.ts), [`google-discovery.service.ts`](../src/modules/ads/google-discovery.service.ts), [`meta-oauth.service.ts`](../src/modules/ads/meta-oauth.service.ts), [`meta-discovery.service.ts`](../src/modules/ads/meta-discovery.service.ts), `scripts/test-marketing-selection.ts`, `scripts/test-meta-discovery.ts`.

**Limits.** OAuth state currently lacks durable one-time nonce consumption and callback-time revalidation of the initiating session/membership. These are production-hardening items. Public customer onboarding still depends on provider permissions and reviews. Embedded Signup is not a substitute for Meta eligibility or completed number registration.

## 5. Correct analytics requires preserving types and meaning

**Problem.** A numeric formatter turned text dimensions into `0` and formatted `YYYYMMDD` dates as large numbers. A fixed backend period ignored the UI selection. A fresh HTTP fetch was also easy to mistake for realtime provider data.

**Approach.** I preserve text dimensions, format dates separately, restrict percentage formatting to percentage metrics, and pass selected periods through the route and service. GA4 totals exceeding ten metrics are split into dimensionless requests; grouped rows are not joined by position. Refresh bypasses the report cache, while caches remain tenant/revision scoped and bounded.

Page titles and paths come from the connected GA4 report. The UI identifies processed data, fetch time, cache state, latest returned date, and limited top-row breakdowns. Per-report failures remain visible instead of silently making everything look complete.

**Evidence:** [`ga4-reports.service.ts`](../src/modules/ads/ga4-reports.service.ts), [`analytics-format.ts`](../web/src/lib/analytics-format.ts), `scripts/test-ga4-reporting.ts`.

**Limit.** This is not a raw-event warehouse or realtime collection pipeline. Consent settings, tag installation, thresholds, data retention, and Google's processing affect what the API can return.

## 6. Diagnose the actual integration failure

**Problem.** Schema validation, missing database migrations, disabled APIs, absent scopes, and missing property access can all look like a failed connection. Returning a generic internal error makes users repeat the wrong setup step.

**Approach.** Provider failures receive fixed, classified messages. Search Console distinguishes `SERVICE_DISABLED` from insufficient scope and denied property access. A provider token expiry is not returned as a NEXUS authentication expiry that logs the user out. Migration `0033` expands the provider constraint; operator setup must target the same database as runtime.

**Evidence:** [`search-console.service.ts`](../src/modules/ads/search-console.service.ts), [`0033_marketing_provider_expansion.sql`](../sql/migrations/0033_marketing_provider_expansion.sql), `scripts/test-search-console-errors.ts`.

## Remaining engineering work

- Gate the current browser-session changes with a production web build and authenticated browser E2E tests in a separate staging environment (the existing public preview still runs the previous build).
- Durable single-use OAuth state and callback authorization revalidation.
- Distributed caching, quotas, and rate limiting for multiple API instances.
- Managed encryption-key lifecycle, payload retention, and tested backup/restore.
- Browser sessions now use HttpOnly cookies, exact-Origin mutation checks, and one-time Google handoffs. Complete staging validation, stronger browser XSS defences, and session/integration review before release.
- Complete channel-specific outbound adapters and public onboarding review.
- Persisted CAPI consent/deduplication/outbox before automatic conversion delivery.
- Provider contract tests, staged live verification, and measured load testing.

## Workflow implementation and verification

The staff workflow now supports linked draft-order creation from Inbox, idempotent retries, protected attribution relationships, and recorded inventory deductions for new orders. Closing pauses automation; opted-out contacts cannot resume it. Order status changes record staff-reported outcomes rather than initiating payments.

The separate exception view supplements rather than replaces legacy lead/campaign attention. It supplies evidence and cautious next steps for uncertain delivery, failed sends, waiting customers, and human handling. It never retries a send or resumes AI from a review link. Its SQL uses explicit tenant predicates and a transaction-local statement timeout; returned candidates are bounded, but large backlogs still need query-plan/load validation.

Guided onboarding exposes retail, service, and general profiles through administrative read-only checks. Walkthroughs accept no customer content and make no provider calls or database changes. Tests compare tenant-table digests before and after simulation, including pre-existing live-control fixtures.

Each workflow has a real loopback HTTP plus PostgreSQL suite using a restricted runtime role. These cover permission/tenant failures and business-state changes with provider HTTP blocked or mocked. They do not establish browser usability, live delivery, or production scale.
