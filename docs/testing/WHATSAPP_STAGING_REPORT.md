# NEXUS AI — WhatsApp Staging Report

**Status: BLOCKED.** No staging WhatsApp credentials or authorization were
available in this environment, so no live message was sent or received. This
document records what is proven offline and exactly what a staging run must
verify.

## Why blocked

- `WHATSAPP_SEND_MODE=log` by default; the platform live gate is disarmed
  (`whatsapp_platform_live_gate.armed_at IS NULL`).
- App secret / verify token / access token for a staging WhatsApp account were
  lost with the earlier `.env` truncation and not re-entered.
- The brief itself forbids using real customer numbers without authorization.

Live sending was **not** enabled for testing (explicitly disallowed without
authorization).

## What IS verified offline (mocked/log-mode suites)

| Area | Evidence |
|---|---|
| Invalid webhook signature refused | Adversarial suite: forged signature → 503 fail-closed (no secret configured); with a secret, HMAC mismatch → 401/403 |
| Duplicate inbound messages | `UNIQUE(organization_id, provider_message_id)` + `ON CONFLICT DO NOTHING`; concurrency test: 3 concurrent duplicates → 1 message |
| Out-of-order / delayed receipts | Delivery-receipt tests: early receipt retained and reconciled after acceptance; receipts cannot cross pinned accounts/recipients |
| Provider timeouts / unknown outcomes | Outbound `unknown` state is quarantined, never blindly resent; correlated receipt resolves it |
| Retry exhaustion / backoff | 429 schedules bounded backoff; dead jobs are durable and inspectable |
| Opt-out enforcement | STOP records consent opt-out with evidence; send paths check `opt_out`/`consent_status` |
| Handoff / resume | Conversation controls suite (12/12): handoff pauses automation, resume restores state |
| Log-mode truthfulness | Replies are never displayed as sent/delivered in log mode |
| AI auto-reply guards | Fail-closed on provider failure, transactional enquiries, partnership, frustration, repetition |

## Staging runbook (to execute when credentials exist)

1. Configure a dedicated staging WhatsApp test number + app secret/verify token; set `WHATSAPP_SEND_MODE=live` **only** on the staging instance and arm the gate there.
2. Verify webhook handshake (GET verify token) and a signed POST.
3. Send a test message from the staging phone to itself/opt-in test number; confirm inbound processing, AI reply (or draft), and outbound delivery receipt chain (`sent` → `delivered`).
4. Replay the same webhook payload twice; confirm one message row and one reply.
5. Rotate the access token to an invalid value; confirm the failure is recorded and no message is marked delivered.
6. Simulate provider outage (block egress); confirm unknown-outcome quarantine and recovery via receipt.
7. Send “STOP”; confirm permanent opt-out with evidence, then verify no further sends until re-consent.
8. Trigger handoff; confirm AI stops; resume; confirm AI continues.
9. Record all outcomes in this document before go-live.

## Acceptance gate

Messaging is **PARTIAL**: offline semantics proven, live staging verification
BLOCKED pending credentials and authorization.
