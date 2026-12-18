# NEXUS AI Design System

Increment 1 of the enterprise UI/UX directive: brand tokens, dark mode,
permission-aware navigation, honest data-state indicators, and an
Integrations health page. Everything here builds on the existing shell
(`web/src/app/(app)/workspace.css`) without removing working functionality.

## 1. Brand tokens (`web/src/app/globals.css`)

| Token | Light | Dark | Use |
|---|---|---|---|
| `--background` | `#F5F7FA` | `#071426` | App canvas |
| `--card` | `#FFFFFF` | `#0E1A2B` | Surfaces |
| `--foreground` | `#101828` | `#E6EAF0` | Primary text |
| `--muted` | `#667085` | `#98A2B3` | Secondary text |
| `--border` | `#E6EAF0` | `#1E2B3D` | Borders |
| `--primary` | `#087F70` | `#0E9F8C` | Business actions (buttons, focus) |
| `--brand-turquoise` | `#00BFA5` | `#2DD4BF` | Brand / connected technology |
| `--brand-ai` | `#6366F1` | `#8B8CF8` | AI assistance accents |
| `--warning` | `#D99A36` | `#E3B25F` | Attention |
| `--danger` | `#DC5555` | `#F07B7B` | Errors |
| `--success` | `#15966B` | `#34C08B` | Success |
| `--brand-navy` | `#071426` | `#E6EAF0` | Midnight navy (brand ink) |

The NEXUS cube mark is unchanged, as required.

## 2. Dark mode

- `class="dark"` on `<html>`, applied **before paint** by a tiny inline boot
  script in `web/src/app/layout.tsx` (no flash), persisted in
  `localStorage["nexus-theme"]`, defaulting to the OS preference.
- Toggle: `web/src/components/theme-toggle.tsx`, mounted in the app topbar,
  with `aria-pressed` and an accessible label.
- Dark mode defines its own surfaces and contrast (not an inversion). Common
  Tailwind utilities used by legacy pages are remapped under `:root.dark`
  (white cards, slate text, tints), and the app shell has a dedicated dark
  block in `workspace.css`.
- The animated background (`interactive-bg.tsx`) is theme-aware: it watches
  the `dark` class and repaints its gradient, grid, blobs and particle colours.
- Honest limitation: a handful of pages with very specific hardcoded colours
  may still need per-page polish; the token remaps cover the standard utility
  palette, verified by typecheck/build and manual E2E of the toggle.

## 3. Navigation

- Sidebar entries are filtered by a UI mirror of the backend RBAC matrix
  (`web/src/lib/permissions.ts`). The backend remains the authority; the
  mirror only hides controls a role cannot use (e.g. viewers do not see
  Approvals, Settings or Integrations).
- The ⌘K palette lists exactly the visible pages.
- New: **Integrations** (`/integrations`) in More tools (owner/admin).

## 4. Data-state indicators (`web/src/components/ui/data-state.tsx`)

`DataStateBadge` implements the product-wide integrity states: verified,
partial, estimated, pending, unavailable, stale, error, disconnected.

Rules encoded:
- A provider section is `verified` only when it was fetched and has no report
  errors; errors → `partial`; an old fetch (> 30 min) → `stale`; no fetch →
  `unavailable`.
- Never `verified` when disconnected.
- Negative status strings are matched before positive ones
  (`not_connected` contains `connected`): a regression test asserts a
  `not_connected` provider is never displayed as Verified.
- `MetricProvenance` is an accessible disclosure listing metric, definition,
  source, period, method, last sync and completeness for GA4, Search Console
  and Meta Ads sections.

## 5. Integrations page (`/integrations`)

Shows provider connection state from `/ads/integrations` and operational
alerts from `/operations/health` (queue depths, AI budget, DB pool, alerts
with required actions). A credential existing is never shown as a healthy
connection; status comes from the backend's reported state.

## 6. Verification

- Web typecheck + production build pass.
- Playwright (`web/e2e/design.spec.ts`) in Edge against the running app:
  theme toggles to dark, persists across reload, toggles back to light; the
  integrations page renders real provider state and never shows a
  `not_connected` provider as verified.

## 7. Known limitations / next increments

1. Dark mode polish for remaining hardcoded page colours; a full audit of
   every page in both themes is not yet automated.
2. Executive dashboard additions (conversion funnel, response-time
   distribution, team productivity) need new backend aggregates; only real
   data will be wired, never placeholders.
3. Marketing intelligence KPIs (reach, CAC, ROAS) exist per connected source
   with honest labels; a unified marketing dashboard with a documented
   cross-source methodology is the next increment.
4. Attribution engine (first/last/multi-touch, configurable windows) is
   backend work not yet implemented; current attribution is campaign-linked
   order events only.
5. Full permission-aware UI coverage beyond navigation (buttons inside pages
   still rely on backend 403s).
