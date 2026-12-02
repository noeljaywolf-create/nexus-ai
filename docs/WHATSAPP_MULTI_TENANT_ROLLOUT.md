# WhatsApp multi-tenant live rollout

**Current default:** all workspaces start in `log` mode. `WHATSAPP_SEND_MODE=live` only permits an operator to re-arm the platform gate; it never activates every workspace. Sender accounts and recipients come from the current workspace and conversation, not from hardcoded numbers.

## Before allowing any live workspace

1. Use a separate HTTPS staging environment, approved company-owned sender, opted-in test recipient, and a written one-send approval identifying sender, recipient, exact content/template, max sends, and window. Do not test on an unconsenting customer. Never paste access tokens or DB URLs into chat/logs.
2. Back up the **correct** application database; verify `DATABASE_URL` is its owner/migration connection and `APP_DATABASE_URL` is the restricted runtime connection. The current shell may contain an unrelated inherited `DATABASE_URL`; do not run bare `npm run migrate` until it is corrected.
3. Apply migration `0043_whatsapp_live_activation_gate`. Check `/api/v1/whatsapp/health` as a workspace owner/admin and verify the account belongs to the current app and has been verified. Check the webhook challenge, signature, subscription, inbound dedupe, consent, and service window in log mode.
4. Review unresolved `outbound_jobs` for **each** workspace being considered: `pending`, `retry`, `claimed`, `sending`, and `unknown`. Do not blindly retry unknown outcomes. Activation rejects an unresolved backlog. Existing synthetic `log_*` records are never replayed automatically.
5. Deploy migration and updated API to every instance while still in `log` mode. Keep all workspace controls `log`, then enable platform capability (`WHATSAPP_SEND_MODE=live`) in a controlled staging rollout. **The owner/migration DB role must explicitly arm the platform gate** with `UPDATE whatsapp_platform_live_gate SET armed_at=clock_timestamp() WHERE id=true` after reviewing all tenant settings and queues. Neither the environment switch nor an old activation can send until this happens. Explicitly activate **one** verified workspace through Settings / `PUT /whatsapp/controls`; new jobs created after the activation timestamp may send live for that workspace. Older jobs remain log-only even if claimed later. Other workspaces remain log.
6. Send only the approved test message; reconcile provider message ID and delivery receipt before any retry. `sent` means provider accepted, not recipient delivery. `delivered`/`read` requires a signed Meta receipt. Capture consent and test results privately.

## Rollback and limitations

- First switch the affected workspace back to `log` (audited). Then, if needed, set `WHATSAPP_SEND_MODE=log` for an emergency global kill switch and restart every API instance. A log-mode API startup revokes the DB platform gate; re-enabling `WHATSAPP_SEND_MODE=live` alone cannot resume previous activations. In-flight provider requests may already have been accepted; reconcile before any retry.
- Before re-arming the platform gate after an outage, stop all log-mode instances (which revoke it at startup), inspect all workspace controls and outstanding jobs. Previously live workspaces must be explicitly reactivated after re-arming; old timestamps are invalid. Do not re-arm until the entire platform preflight is complete.
- The current `ngrok` preview is not a separately deployed production/staging service; tunnel, local process, and local database uptime are not guaranteed. A successful test here is not proof of production readiness.
- Historical simulated records may still have internal DB status `sent`; read APIs render them as `recorded` using their `log_*` ID/metadata. Correct historical analytics/backfill separately after audit; never interpret those rows as Meta delivery evidence.
