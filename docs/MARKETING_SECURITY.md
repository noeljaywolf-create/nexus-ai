# Marketing integration security

## Enforced

- **Tenant isolation:** All marketing/GA4/Search Console queries run through tenant-scoped DB access (`withTenantTransaction` / org-scoped queries). Report/discovery caches include `organizationId` in keys.
- **Secret handling:** Provider secrets/tokens are encrypted at rest (`encryptSecret`/`decryptSecret`, `SECRETS_ENCRYPTION_KEY` required in production). API responses expose only `hasSecrets` booleans, never secret values. Audit metadata records action/revision/provider/scope, not tokens.
- **OAuth security:** Google Connect state is HMAC-signed, short-lived (10 min), includes org/user/provider/purpose/nonce, and is validated on callback. `returnTo` accepts only safe relative paths (`/...`, no `//`). Callback is public by necessity but protected by signed state; it does not trust unauthenticated query params for authorization.
- **Least privilege:** GA4 uses `https://www.googleapis.com/auth/analytics.readonly`; Search Console uses `https://www.googleapis.com/auth/webmasters.readonly`. Scopes are requested per explicit connect action; no silent scope broadening.
- **Meta isolation:** Meta Ads requests only `ads_read` and can use its own platform app credentials. Account discovery uses fixed Graph endpoints and cursor values, never arbitrary provider paging URLs. Selected accounts are validated server-side before a revision-checked update.
- **Input validation:** Zod schemas validate config/secrets/IDs/URLs/days/limits. Unknown config fields rejected by strict schemas where applicable. GA4 property IDs, measurement IDs, Search Console site URLs, and BigQuery identifiers are format-validated.
- **SSRF/outbound safety:** External calls go only to fixed Google endpoints (`analyticsadmin.googleapis.com`, `analyticsdata.googleapis.com`, `oauth2.googleapis.com`, `www.googleapis.com/webmasters/v3/...`). `fetch` uses `redirect: "error"` and timeouts.
- **Scalability guards:** In-memory TTL caches for GA4 metadata/reports, GA4 property discovery, Search Console sites/reports, and short-lived OAuth access tokens. Pagination loops are capped. Report row limits are capped. Cache entries are TTL-evicted on read and capped to prevent unbounded growth.
- **Honest behavior:** BigQuery is scaffold-only (no live querying). Google Ads live reporting is scaffold-only. Search Console/GA4 are read-only. No ad spend/publish/tag install/conversion upload from these flows.

## Known Limits / Production Hardening

- **In-memory cache/rate limiting:** Current cache is process-local and best-effort. For multi-instance production, use Redis/distributed cache and centralized rate limiting/quota tracking per org/provider.
- **OAuth app verification:** Platform Google OAuth app must be configured, verified as needed, and use exact redirect URIs. Restrict `GOOGLE_OAUTH_REDIRECT_URI`/`API_PUBLIC_URL` to trusted deployment URLs.
- **OAuth lifecycle:** Signed expiring state is not durable single-use state. Callback-time session/membership revalidation, nonce consumption, and token lifecycle/revocation management need further hardening before broad production onboarding.
- **Logging:** Configure redaction and access controls for API/proxy/tunnel logs; do not assume callback query strings or all provider errors are safe to publish. Never commit local diagnostic output.
- **Embedded Signup:** Foundation-only. Verified access does not prove webhook subscription, number registration, eligibility, or successful delivery. Registration requires deliberate PIN management and is not automatic.
- **Secret manager:** `SECRETS_ENCRYPTION_KEY` management should use a managed secret/KMS in production; rotate carefully with migration strategy.
- **Audit depth:** Report fetches are not audited individually to avoid noise; connect/select/save/verify/preview are audited.
- **Abuse controls:** Add per-user/org rate limits on discovery/report endpoints and monitor for token abuse. Consider background refresh/jobs for heavy report workloads.
- **BigQuery:** If enabled later, use read-only service account, separate project/dataset permissions, query cost limits, and audited warehouse access. Never expose raw credentials to end users.
- **Search Console/Ads scopes:** Adding broader Google scopes requires consent UX, least-privilege review, and possibly Google OAuth verification.
