# WhatsApp Live Gate Checklist

Use this checklist for **one company-owned WhatsApp number** in a **separate HTTPS staging** environment. Complete every gate in order. **No live message may be sent without explicit written approval** naming recipient, content/template, max sends, and time window.

## Gate A — Environment and access

- [ ] Separate HTTPS staging web/API deployed from same commit as reviewed code.
- [ ] Migration `0035_google_login_handoffs.sql` applied.
- [ ] Restricted non-owner runtime DB role confirmed; no BYPASSRLS/owner runtime.
- [ ] `APP_PUBLIC_URL`, `API_PUBLIC_URL`/proxy, CORS, trusted proxy configured.
- [ ] `WHATSAPP_SEND_MODE=log`, per-org send mode log, receive controls reviewed.
- [ ] Secrets managed outside Git/chat/logs.

## Gate B — Browser/session security

- [ ] Login/register/logout work via HttpOnly cookies.
- [ ] `/auth/me` bootstraps session; refresh rotates as expected.
- [ ] Mutating cookie requests reject missing/bad Origin.
- [ ] No access/refresh token stored in localStorage/sessionStorage.
- [ ] Google browser sign-in completes; callback uses one-time handoff.
- [ ] Agent account cannot read/mutate unassigned conversations or conversation-linked orders/operations records.

## Gate C — Webhook and inbound safety (no live customer send)

- [ ] Meta webhook verification challenge succeeds only with correct token.
- [ ] Invalid/missing `X-Hub-Signature-256` rejected.
- [ ] Wrong app/workspace/phone-number ID rejected.
- [ ] Duplicate payload does not create duplicate message/contact processing.
- [ ] Inbound message creates/updates expected contact and conversation once.
- [ ] Opt-out/STOP path marks contact opted out; automation does not resume silently.

## Gate D — Controlled live send (explicit approval required)

- [ ] Written approval recorded: company-owned number, opted-in test recipient, exact text/template, max 1 send or stated limit, window.
- [ ] Template approved in Meta if outside 24h service window.
- [ ] Consent evidence recorded.
- [ ] Send queued and provider acceptance/delivery status observed.
- [ ] `Idempotency-Key` replay returns same outcome; payload change conflicts.
- [ ] Timeout/unknown send is reconciled before any retry; no blind resend.

## Gate E — Operations and rollback

- [ ] Audit events captured for auth, webhook/config, send, opt-out/handoff.
- [ ] Unknown/dead jobs reviewed; no unresolved unknown treated as failed.
- [ ] Rollback owner identified; log-mode/receive-disable procedure tested.
- [ ] Credential rotation procedure ready; old credentials invalidated on rotation.

## Signoff

- Operator: ____________________  Date/time: ____________________
- Approver: ____________________  Scope: ____________________
- Result: PASS / FAIL / BLOCKED
- Notes/evidence links (redacted): ____________________
