# NEXUS AI — Playwright Coverage Report

Browser: locally installed Microsoft Edge (`channel: msedge`, no download).
Base URL: the running deployment (`https://knoll-kept-guide.ngrok-free.dev`) so
the API Origin check is exercised the way browsers hit it; the free tunnel is
flaky so `PW_RETRIES=1` is used for long runs (a tunnel drop is retried; every
app assertion still has to pass).

## Specs and coverage

| Spec | Tests | What it proves |
|---|---|---|
| `e2e/auth.spec.ts` | 3 | Invalid credentials show a real API error; register→login→logout revokes the session server-side; forgot-password does not enumerate accounts |
| `e2e/workspace.spec.ts` | 4 | Dashboard/inbox/approvals/settings/analysis load; ⌘K palette navigates; mobile nav dialog; workspace switcher lists the org |
| `e2e/assistant.spec.ts` | 2 | Assistant question reaches `/ai/assistant`, shows a truthful mode badge + retrieved facts, no 500; short questions disabled |
| `e2e/design.spec.ts` | 2 | Theme toggles dark, persists across reload, toggles back; integrations page never shows `not_connected` as Verified |
| `e2e/product.spec.ts` | 5 | 17 routes × light/dark without server errors; viewer RBAC; palette keyboard/Escape; login validation; skip link |

## 17-route matrix (light + dark)

`/dashboard /assistant /inbox /contacts /orders /operations /approvals
/campaigns /sales /inventory /content /ads /analysis /learning /intelligence
/integrations /settings` — asserted per route: shell/main visible, no
“Internal server error”, no “Application error”, and in dark mode the `dark`
class is applied.

Executed on:
- desktop (1440×900): PASS
- tablet (820×1180): PASS
- mobile (390×844): PASS

## Latest results (executed)

| Run | Result |
|---|---|
| desktop product spec (routes + viewer + palette + validation + skip link) | routes PASS, skip link PASS, palette PASS, validation PASS, viewer PASS (after fixes) |
| tablet product spec (routes, skip link) | 2/2 PASS |
| mobile product spec (routes, skip link) | 2/2 PASS |
| design spec desktop | 2/2 PASS (after the `not_connected` classifier fix) |

The full suite was not executed in a single command because the tunnel
occasionally closes connections; results above are per-spec-project runs with
retries enabled, and every failure was investigated (see below).

## Failures found and resolved

| Failure | Cause | Resolution |
|---|---|---|
| Viewer test 403 “Invalid or missing Origin” | `page.request` lacks the browser Origin and `X-Org-Id` | Explicit Origin + membership looked up by name from `/auth/me` |
| “Approvals” strict-mode violation | Sidebar rendered twice (desktop + dialog) | Assertions scoped to `.ws-sidebar` |
| Skip link not focused | Test pressed Tab during the “Loading workspace…” state | Test waits for `.ws-shell` first |
| Integrations page showed `not_connected` as Verified | Substring match (`connected` inside `not_connected`) | Negative states matched first + regression assertion |
| Routes test timed out | 90 s default for 34 tunnel navigations | Test timeout raised; navigation retried on tunnel drops (assertions unchanged) |

## Console/network error policy

No console error was suppressed. Tunnel-level `ERR_CONNECTION_CLOSED` /
`ERR_SOCKET_NOT_CONNECTED` were identified as network drops (public and local
both healthy immediately after) and retried, not hidden.

## Remaining gaps

- Screenshots are captured on failure only (Playwright default here); no
  baseline visual-regression snapshots are stored in the repo.
- CI has no browser channel; the suite is not yet part of the GitHub workflow.
- Accessibility checks are basic (skip link, labels, focus); no axe-core scan yet.
