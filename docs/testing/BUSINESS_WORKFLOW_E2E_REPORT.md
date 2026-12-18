# NEXUS AI — Business Workflow E2E Report

Executed: `npm run test:pilot` (`scripts/test-pilot-workflows.ts`) against real
PostgreSQL, log-mode messaging, no live providers. **24/24 checks pass.**

## Onboarding journey (verified)

| Step | Result |
|---|---|
| Organization + owner account | PASS (register) |
| Staff added by email with role | PASS (`POST /members`, existing NEXUS user only) |
| Member list | PASS |
| Manager cannot manage members | PASS (403 RBAC) |
| Last owner cannot be demoted | PASS (400 guard) |
| Unknown email refused (no shadow users) | PASS (404) |
| API key create/revoke | PASS |
| Product catalog | PASS (inventory create) |
| Customer import | PASS (per-row failures isolated: 2 imported, 1 rejected) |
| AI configuration readable | PASS |
| Usage limits visible | PASS (budget fields) |
| Customer / order / campaign configuration | PASS (used by the workflows below) |

Note: staff invitation requires the person to have registered first (no email-invite
flow); billed usage is metered but no payment processor is connected (billing
readiness = BLOCKED, see pilot readiness report).

## Business scenarios

**A. Enquiry → order → attribution** (WhatsApp inbound simulated at the data layer;
live webhook BLOCKED): a paid order linked to contact + campaign records
**exactly one** `converted` tracking event (`order:<id>:revenue`). PASS.

**B. Product → stock → order → inventory → delivery status**: stock 5 → paid
order for 1 → stock 4 → order fulfilled and status recorded. PASS.
(Oversell impossibility under concurrency is proven separately in
`test:concurrency`.)

**C. Restricted action → approval → execute → audit**: manager's content
publish is approval-gated (`executed=false`, pending), owner approves, the
request executes, and both the approval decision and the recorded publish are
audited. PASS.

**D. Opt-out → blocked → re-consent with evidence**: opt-out recorded (and
queued sends cancelled by the consent service), re-consent **without**
evidence refused (400), re-consent with recorded evidence accepted, and the
consent history retains both events. PASS.

**E. AI provider failure → safe fallback → handoff**: with an unapproved
provider endpoint the decision comes back `source=fallback`,
`handoff=true` with a reason naming the provider failure — a rule-based draft,
never a fabricated AI answer. PASS.

## Assistant context (tenant-scoped)

`POST /ai/assistant` in the pilot org returns retrieved facts that include
this organization's campaign and **never** another organization's data
(second org created for the check). Mode is `retrieved` because no AI provider
is configured; unavailable integrations are labelled instead of guessed.

## Not covered here (see other reports)

- Live WhatsApp inbound/outbound delivery → BLOCKED (`WHATSAPP_STAGING_ACCEPTANCE.md`).
- Browser-driven versions of these journeys → 25 Playwright checks pass
  (`BROWSER_E2E_REPORT.md`); the pilot scenarios above are API/service-level.
- Google Ads/Meta ad publication with live accounts → BLOCKED (no credentials);
  PAUSED-only Meta logic is covered by mocked suites.
