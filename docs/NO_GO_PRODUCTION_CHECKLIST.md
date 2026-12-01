# No-Go Checklist for Production (Do Not Deploy If Any Item Is True)

This system is **not production-ready** until every item below is satisfied, verified in a **separate HTTPS staging** first, then repeated for production with evidence.

## 0. Deployment intent (must be explicit)
- [ ] This is **not** a public production release unless a named owner signs this checklist.
- [ ] If only demos/tests are intended, deployment is limited to **private staging** with test data and explicit “not for customers” notice.

## 1. Frontend quality (blockers)
- [ ] Core flows manually verified on real devices (mobile + desktop): login, session expiry, logout, inbox assignment behavior, sales/opportunities/quotes screens, approvals, settings.
- [ ] No known P0/P1 UX breakage (broken navigation, unreadable layouts, impossible forms, data-loss paths).
- [ ] Accessibility basics pass for key screens (labels, focus, keyboard navigation, contrast) or documented exceptions.
- [ ] Error/empty/loading states reviewed for critical pages.
- [ ] Performance spot-checks done (no unusable slow pages on target devices/networks).

## 2. Configuration and secrets
- [ ] `APP_PUBLIC_URL` and `API_PUBLIC_URL` (or proxy design) are correct, HTTPS, and match deployed origins.
- [ ] Cookie/session config validated behind real proxy/TLS (`Secure`, `HttpOnly`, `SameSite`, Origin checks, `TRUST_PROXY`).
- [ ] Google OAuth: callback URL matches exactly, browser state/origin behavior tested, no token leakage in URLs/logs.
- [ ] All secrets in a secret manager/secure deploy env (no `.env` committed, no tokens in Git/tickets).
- [ ] SMTP/provider/Meta credentials scoped, rotated policy defined, and tested in staging.

## 3. Database and migrations
- [ ] Migrations `0035` and `0036` applied in staging via controlled owner process; applied again in production only by approved runbook.
- [ ] `schema_migrations` verified; runtime uses restricted non-owner, non-BYPASSRLS role.
- [ ] RLS/FORCE RLS/privilege checks pass (`src/config/startup.ts` expectations, manual verification as needed).
- [ ] Backup completed before production migration; **tested restore** documented.
- [ ] Rollback plan documented (including additive tables; do not drop `google_login_handoffs` casually in incidents without understanding impact).

## 4. Tests (minimum)
- [ ] `npm run build`, `npm --prefix web run lint`, `npm --prefix web run typecheck`, `npm run test:unit`, `npm run test:security-offline` pass on the release commit.
- [ ] Disposable-DB integration tests pass for: browser sessions, assigned-conversation boundaries, orders/operations assignment interactions, and Stage 4 sales (CRUD + quote approval/send recorded state).
- [ ] Authenticated browser E2E (staging) covers login, refresh, logout, expired session, agent vs manager visibility.
- [ ] No critical test gaps left as “will fix later” for money/auth/data-leak paths.

## 5. Security and abuse
- [ ] Webhook verification tested with real proxy/body parsing (no raw-body mismatch). Dedupe under retries verified.
- [ ] No bearer+cookie conflict accepted; Origin enforced for cookie-auth mutations.
- [ ] Rate limits reviewed for auth, webhook, and heavy endpoints.
- [ ] Logs redacted (no tokens, cookies, secrets, unnecessary PII). Audit events present for sensitive actions.
- [ ] Dependency/security scan run and high/critical issues triaged.

## 6. WhatsApp and external messaging (truthfulness)
- [ ] **Stage 3 not claimed complete** until the full live gate passes in staging with explicit approval.
- [ ] If `WHATSAPP_SEND_MODE=log`, the system is **not** sending real WhatsApp messages—UI/docs must not imply delivery.
- [ ] Any real sending requires company-owned number, opted-in recipient, template/window rules, consent evidence, and operator signoff.

## 7. Sales/quotes honesty (Stage 4)
- [ ] Quote “send” is clearly labeled as **recorded/requested with approval**, not “delivered” to the customer.
- [ ] No automatic external delivery is promised until a verified channel integration exists and is tested.
- [ ] Sales data access (especially agent assignment implications for orders without conversations) is accepted by product/security.

## 8. Operations
- [ ] Monitoring and alerts defined (auth failures, webhook errors, queue depth, unknown/dead jobs, 5xx spikes).
- [ ] On-call/owner for incidents identified.
- [ ] Rollback procedure tested or dry-run documented.
- [ ] Retention/deletion policies documented for logs, webhooks, messages (at least planned).

## 9. Explicit signoff
- [ ] Engineering signoff: ____________________ Date: __________
- [ ] Product/owner signoff (accepting known gaps or deferrals): ____________________ Date: __________
- [ ] Security review (if required by policy): ____________________ Date: __________

**If any checkbox is unchecked, do not deploy to production. Use private staging for controlled testing only.**
