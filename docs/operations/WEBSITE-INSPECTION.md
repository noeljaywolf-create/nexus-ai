# NEXUS AI — Website Inspection (crawler & dead-link engine)

Read-only website crawling with SSRF protection, persisted history and
cancellation. Code: `src/modules/website/`, migration `0053`.

## What it does

For a workspace-owned website URL it crawls same-origin pages (bounded) and
records, per URL:

- HTTP status and classification: `ok`, `redirected`, `confirmed_broken`
  (404/410), `temporarily_unavailable` (5xx/408/429), `access_restricted`
  (401/403), `inconclusive`
- redirect chains (and loops are detected and reported as broken)
- missing `<title>` / meta description, canonical mismatches
- broken images (checked, counted)
- analytics presence (GA4/GTM/Meta pixel markers in HTML)
- external links (checked once each, never crawled)
- sitemap and robots.txt status in the run summary

It never modifies, posts to, or deletes anything on the website.

## Safety properties

| Risk | Control |
|---|---|
| SSRF (internal services, cloud metadata) | every hop: DNS resolve → `isPublicAddress` check → socket pinned to the validated IP; `127.0.0.0/8`, `10/8`, `169.254/16`, `::1`, link-local all refused. A redirect is re-validated per hop. |
| DNS rebinding | validation and connection use the same resolved address (pinned `lookup`). |
| Infinite crawl / redirect loops | max 30 pages, max 120 external links, 90 s deadline, redirect loop detection, visited-set dedupe. |
| Resource abuse | per-request 8 s timeout, 1.5 MB body cap, concurrency by the worker, 3 inspections queued per org, 6 starts / 10 min per org. |
| Protocol abuse | only `http:`/`https:`; embedded credentials stripped/rejected. |
| Robots violations | `robots.txt` is fetched and Disallow/Allow prefix rules respected; crawl-delay capped at 2 s. |

## Lifecycle

```
POST /api/v1/website/inspections {url}   → queued (202)
worker loop (15 s) → website_inspection_claim()  (SECURITY DEFINER, RLS-safe)
                   → bounded crawl, persists each page + progress
PATCH status: cancelled when the user cancels (checked between pages)
GET /api/v1/website/inspections          → history
GET /api/v1/website/inspections/:id     → report (summary + pages)
POST /api/v1/website/inspections/:id/cancel
```

A crash-interrupted run is self-healed: the claim function marks rows stuck
in `running` for >20 minutes as `failed` with a clear error.

## Report interpretation

The summary counts are per-run: `broken`, `redirected`, `temporarilyUnavailable`,
`accessRestricted`, `inconclusive`, `missingTitle`, `missingDescription`,
`brokenImages`, `noAnalytics`, `canonicalIssues`, `sitemap`, `robotsTxt`.
A 403/429/timeout is **never** counted as a broken link. External links are
checked but not crawled, so their count is a sample of discovered links.

## AI integration

- Internal assistant tool `get_website_health_report` reads the latest report.
- MCP tool `get_website_health_report` / resource `nexus://website/overview`.
- `inspect_website` (MCP, scope `website:inspect`) queues a run; the assistant
  route does not expose starting crawls to the model in this increment.

## Limitations

- Single-origin crawl; no JavaScript rendering (SPA content may be missing).
- External link checks are per discovered URL, bounded, no retries.
- No scheduled recurring inspections yet (manual/triggered only); no email
  alerts on regressions.
