# NEXUS AI — WhatsApp Staging Acceptance

**Status: BLOCKED** pending authorized staging credentials. No real message was
sent or received; nothing in this document is simulated as a success.

## Preconditions (to establish before using credentials)

1. Dedicated staging organization (not a customer workspace).
2. Authorized staging/test phone number (never a customer number).
3. Approved public webhook URL (HTTPS, matching the deployment's verify token).
4. Credentials stored encrypted in the DB or in the staging `.env` only.
5. Explicit outbound consent for the test recipient.
6. Delivery monitoring: `operations/health` + API logs + Meta Events Manager.
7. Retry/failure handling verified offline first (see below).

## What is already proven offline (log/mocked mode)

| Requirement | Evidence |
|---|---|
| Invalid webhook signature refused | Adversarial suite (fail-closed 503 without secret; 401/403 with a wrong HMAC) |
| Duplicate inbound deduplicated | Concurrency suite: 3 concurrent duplicates → 1 message |
| Out-of-order/delayed receipts | `test-outbound-delivery` receipt segments (early receipt reconciled after acceptance) |
| Unknown send outcome quarantined, not resent | `test-outbound-delivery` unknown-state segment (log-mode parts pass) |
| Opt-out blocks messaging | Consent service cancels queued sends (`CONTACT_OPTED_OUT`); workflow D test |
| Handoff pauses AI / resume restores | `test-conversation-controls` 12/12 |
| Log-mode never claims delivery | WhatsApp log-status suites |
| AI failure degrades safely | Workflow E test (`fallback` + handoff, never fake AI) |

## Acceptance tests to execute with credentials (checklist)

- [ ] GET webhook verification handshake with the verify token.
- [ ] Signed inbound text message → one message row, correct contact/conversation.
- [ ] Signed inbound duplicate → still one row.
- [ ] Outbound text reply → `queued → sent` with a real provider id → `delivered` receipt.
- [ ] Outbound template message → delivered.
- [ ] Invalid access token → failure recorded, message NOT marked delivered.
- [ ] Provider timeout/outage → `unknown` outcome, no automatic resend; receipt resolves it.
- [ ] "STOP" inbound → permanent opt-out with evidence; further sends blocked until re-consent.
- [ ] Handoff via UI → AI replies stop; resume → AI continues.
- [ ] AI auto-reply in live mode with the configured provider (or documented fallback).
- [ ] Media inbound stored + metered once; failed media download records no usage.
- [ ] Delivery receipts duplicate/out-of-order → idempotent.
- [ ] Record p50/p95 delivery latency and error rate.

## Sign-off

Only after every box is checked with real provider responses may messaging be
marked PASS. Until then: **PARTIAL (offline semantics proven) / BLOCKED
(live)**. Live sending also requires `WHATSAPP_SEND_MODE=live` on staging and
the platform gate armed there — neither was enabled in this environment.
