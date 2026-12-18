# NEXUS AI — Product UI Regression Report

Increment 2 of the enterprise UI/UX directive, verified in a browser (Edge via
Playwright) against the running deployment, plus the backend suites.

## Changes in this increment

| Area | Change | File |
|---|---|---|
| Dashboard BI | “Business intelligence” strip: AI reply share, avg/median first reply, handoff/paused, open conversations + pending approvals, with a provenance disclosure (source, period, method, completeness). Never shows 0 for unavailable values (`—` instead). | `web/src/app/(app)/dashboard/page.tsx` |
| Action permissions | Approvals decisions use the shared `roleCan` matrix (same as navigation and backend) instead of a local role list. | `web/src/app/(app)/approvals/page.tsx` |
| Inbox | AI assist output is explicitly marked: violet “AI suggestion” header (“not a customer message”) and “AI draft N” labels on suggested replies. | `web/src/app/(app)/inbox/thread.tsx` |
| Integration health | `/integrations` page (providers + operational alerts); `not_connected` classified as Disconnected, never Verified. | `web/src/app/(app)/integrations/page.tsx` |
| Tokens | Brand palette, dark mode, AI-violet distinction, intelligence-strip styles. | `globals.css`, `workspace.css` |
| Tests | Product-wide spec (routes light/dark, viewer RBAC, palette keyboard, validation, skip link). | `web/e2e/product.spec.ts` |

## Verification (executed)

- Web typecheck ✅ · production build ✅ (served: `/dashboard`, `/integrations` 200 local and public).
- Playwright: 17 routes × light/dark PASS on desktop, tablet, mobile; theme
  toggle/persistence PASS; viewer restricted navigation PASS; palette
  keyboard/Escape PASS; login validation PASS; skip link PASS.
- Backend RBAC matrix: 51/51 (`docs/security/RBAC_VERIFICATION_REPORT.md`).
- No API contract or database change in this increment.

## Honest limitations

- Dark mode relies on token remaps for legacy hardcoded utilities; a few
  page-specific colours may still need polish (not all pages are screenshot-audited).
- Dashboard additions use only existing aggregates; funnel, agent productivity
  and revenue-over-time need new backend aggregates and are not fabricated here.
- Attribution remains campaign-linked order events (no multi-touch engine yet).
- No visual-regression baselines; screenshots are failure-only.

## Assessment

PASS for this increment (tokens, dark mode, permission-aware navigation and
actions, honest data states, product route coverage). Remaining product-wide
items are PARTIAL as listed above.
