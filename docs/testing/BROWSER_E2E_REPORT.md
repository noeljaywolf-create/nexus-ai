# NEXUS AI — Browser E2E Report (Playwright)

Framework: `@playwright/test` in `web/` (`web/playwright.config.ts`,
`web/e2e/*.spec.ts`). Browser: locally installed Microsoft Edge
(`channel: "msedge"`, no download). Target: the running deployment at
`https://knoll-kept-guide.ngrok-free.dev` (`PW_BASE_URL`), because the API's
Origin check for cookie-authenticated mutations accepts only
`APP_PUBLIC_URL`; `ngrok-skip-browser-warning` is set on the context.
Viewports: desktop 1440×900, tablet 820×1180, mobile 390×844.

## Results (executed 2026-12-17)

| Project | Passed | Skipped | Failed |
|---|---|---|---|
| desktop | 8 | 1 (mobile-menu test, correctly skipped at desktop width) | 0 |
| tablet | 8 | 1 (mobile-menu test, correctly skipped at tablet width) | 0 |
| mobile | 9 | 0 | 0 |
| **Total** | **25** | **2** | **0** |

## Journeys covered (all against real backend state)

- **Authentication**: invalid credentials show a real API error and stay on
  /login; register (via the public API) → UI login → workspace shell →
  logout revokes the session server-side (a protected page then redirects to
  /login); forgot-password page reachable and answers without enumerating
  accounts.
- **Workspace navigation**: dashboard renders the operations overview and the
  “Needs your attention” queue; inbox, approvals, settings and analysis load;
  the command palette (Ctrl+K) filters and navigates to a real page; the
  workspace switcher lists the current organization; on mobile the navigation
  dialog opens and closes.
- **Assistant**: a business question submitted from the UI reaches
  `/ai/assistant`; the response panel shows a truthful mode badge
  (retrieved-data mode when no AI provider is configured), the retrieved
  facts, and no server-error text; short questions cannot be submitted.

## Test correctness notes (kept honest)

- Two initial failures were **test** defects, not app defects: a desktop-only
  heading was asserted at tablet/mobile widths (the views sidebar collapses),
  and the switcher locator was not scoped to the mobile dialog. Both fixed.
- The API Origin restriction is by design; running the browser suite against
  the public URL exercises the real production-like path.

## Reproduce

```powershell
# web app + API running (start-nexus.ps1)
$env:PW_BASE_URL='https://knoll-kept-guide.ngrok-free.dev'
cd web
npx playwright test                 # all three projects
npx playwright test --project=desktop
```

## Limitations

- No video/trace retention by default (traces only on failure).
- Each run registers fresh organizations through the public API (test data
  accumulates in the dev database by design; no delete-org endpoint exists).
- Not run in CI yet: CI has no browser channel; add `npx playwright install
  --with-deps chromium` in a dedicated workflow job to run there.
