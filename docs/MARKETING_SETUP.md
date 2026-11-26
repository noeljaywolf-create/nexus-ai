# Marketing, Google Traffic & Ad Connections (NEXUS AI)

Open **Ads → Connect analytics & ad accounts** (`/ads/configuration`). Workspace owners/admins can connect and save details. This setup is designed to be simple, safe, and honest.

## What is live vs scaffolded

| Provider | What you get now | Live in this build? | Notes |
|---|---|---|---|
| **Google Analytics (GA4)** | Connect Google, pick property, read-only dashboard/report metrics (overview, channels, sources, Google traffic, campaigns, acquisition, landing pages, events, devices/countries, metadata catalog) | **Yes, read-only reporting** | GA4 read access is **required** for GA4 dashboard metrics. No tag installation, no live event upload. |
| **Google Search Console** | Connect Google, pick site, read-only search performance (clicks, impressions, CTR, position, queries/pages/countries/devices/daily) | **Yes, read-only reporting** | Optional. Data can be delayed and is different from GA4 sessions. |
| **Google Ads** | Save/configure account details, safe read-only checks where credentials allow, conversion mapping preview | **Reporting scaffold only** | Live Ads impressions/clicks/cost reporting is **not enabled** in this build. No spend/publish/upload. |
| **Meta Ads** | Connect Meta (read-only), save/select ad account, read-only performance reporting (spend/impressions/clicks/campaigns), safe conversion mapping preview, CAPI dry-run/test endpoint (explicit, consent-gated) | **Read-only reporting available**; CAPI test/dry-run scaffold | Live ad publishing, budget/spend changes, automatic conversion upload, and live sync jobs are **not enabled**. CAPI live send only via explicit admin test endpoint with `dryRun=false` and consent. |
| **BigQuery** | Advanced/enterprise scaffold config/status | **Not enabled** | No live BigQuery querying. For raw/warehouse analysis only when GA4 BigQuery export/GCP access is properly configured. |

## Simple setup (recommended)

### GA4 (required for GA4 dashboard metrics)
1. Open GA4 card and click **Connect with Google** (one-time platform setup required on server).
2. After Google sign-in, click **Pick your GA4 property**. NEXUS auto-discovers accessible properties/streams; select one.
3. Click **Check read access**. GA4 metrics appear in Dashboard and Analysis.
4. Advanced/manual: you can still save Property ID / Measurement ID and technical read-access details in the Advanced section.

### Search Console (optional)
Before connecting, apply migration `0033_marketing_provider_expansion` to the same database used by `APP_DATABASE_URL`. Run migrations with a table-owner connection in `DATABASE_URL`; the restricted runtime role must not be granted schema-changing privileges. If the two URLs target different databases, correct the operator's migration configuration before running `npm run migrate`.

1. Open Search Console card and click **Connect Search Console**.
2. Pick your verified site.
3. Check read access. Search performance appears in Dashboard/Analysis.

### Meta Ads
1. Click **Connect Meta** and approve read-only access.
2. Choose an accessible ad account and click **Use this account**. NEXUS validates access and checks reporting.
3. View read-only performance in Analysis. Account discovery supports cursor pagination; no account ID copy/paste is needed in the recommended flow.

### Google Ads
- Save account details and optional conversion mappings. Read-only checks may require technical helper credentials. Live Google Ads performance reporting/sync is not enabled yet.

### BigQuery (advanced/enterprise)
- Visible as advanced scaffold only. No live querying. Do not use for normal setup.

## One-time platform setup for Google Connect

Set env vars on the API server (do not commit secrets):
- `GOOGLE_OAUTH_CLIENT_ID`
- `GOOGLE_OAUTH_CLIENT_SECRET`
- `GOOGLE_OAUTH_REDIRECT_URI` (recommended, e.g. `https://api.example.com/api/v1/ads/oauth/google/callback`) or `API_PUBLIC_URL`
- `APP_PUBLIC_URL` (frontend URL for post-OAuth redirect, e.g. `https://app.example.com`)

Google Cloud OAuth client must allow the redirect URI and request read-only scopes as needed:
- GA4: `https://www.googleapis.com/auth/analytics.readonly`
- Search Console: `https://www.googleapis.com/auth/webmasters.readonly`

Enable **Google Analytics Data API**, **Google Analytics Admin API**, and **Google Search Console API** in the same Google Cloud project that owns the OAuth client. A `SERVICE_DISABLED` / `accessNotConfigured` response means platform API setup is missing, not necessarily that the user lacks property access.

### Meta Connect (read-only Ads reporting)

Meta Ads Connect uses dedicated Meta app credentials when configured:
- `META_ADS_APP_ID` (preferred for Meta Ads Connect)
- `META_ADS_APP_SECRET` (preferred for Meta Ads Connect)

If dedicated Ads credentials are not set, NEXUS falls back to `WHATSAPP_APP_ID` / `WHATSAPP_APP_SECRET` for backward compatibility. Use a separate Ads app in development/testing when you want to keep WhatsApp and Ads app settings independent.
- `API_PUBLIC_URL` / `APP_PUBLIC_URL` for callback construction

Register the Meta OAuth redirect URI in the **Meta Ads app** you are using:
- `https://api.example.com/api/v1/ads/oauth/meta/callback`. If Meta enforces HTTPS during development, use an HTTPS development tunnel and register its exact callback and domain; do not assume a plain HTTP loopback callback is accepted.

NEXUS requests only `ads_read` for ad-account reporting. It does **not** request Page insights, business management, ad publishing, or budget-change permissions. For external users, Meta app review/permissions and access levels may be required.

### WhatsApp Embedded Signup (foundation)

Operator setup uses `WHATSAPP_APP_ID`, `WHATSAPP_APP_SECRET`, and `META_EMBEDDED_SIGNUP_CONFIG_ID`. The flow exchanges a code, verifies app/token/phone access, checks granted assets, attempts WABA subscription, and saves the encrypted connection without moving numbers between workspaces. Browser session events accept only configured Facebook origins.

Number registration is **not automatic**; there is no shared/default registration PIN. Subscription and saved access do not prove live delivery. Complete provider setup, registration, public HTTPS webhooks, required approvals, and staging verification before public customer onboarding. Messenger/Instagram outbound remains scaffold-only.

## Security & honesty

- Read-only by default. No ad spend, no publishing, no tag installation, no conversion uploads from these setup/reporting flows.
- OAuth tokens/secrets are encrypted at rest and never returned in full. Cache keys are tenant-scoped; caches are TTL-bounded in-memory (use Redis/distributed controls in production).
- GA4/Search Console data can be delayed, sampled, thresholded, or quota-limited by Google.
- See `docs/MARKETING_SECURITY.md`.

## API endpoints (owner/admin unless noted)

- `GET /api/v1/ads/configuration`
- `PUT /api/v1/ads/configuration/:provider`
- `POST /api/v1/ads/configuration/:provider/verify`
- `POST /api/v1/ads/configuration/:provider/conversions/preview`
- `GET /api/v1/ads/oauth/google/start?provider=ga4|search_console&returnTo=/ads/configuration`
- `GET /api/v1/ads/oauth/google/callback` (public, signed state)
- `GET /api/v1/ads/oauth/meta/start?returnTo=/ads/configuration`
- `GET /api/v1/ads/oauth/meta/callback` (public, signed state)
- `GET /api/v1/ads/meta/report?days=28` (tracking:read, read-only Meta Ads insights)
- `GET /api/v1/ads/meta/accounts?after=...` (cursor-based account discovery)
- `POST /api/v1/ads/meta/select` (validated account selection)
- `POST /api/v1/ads/meta/capi/test` (admin; defaults to `dryRun=true`, consent required; live send only with explicit `dryRun=false`)
- `GET /api/v1/ads/google/ga4/properties?includeStreams=true`
- `POST /api/v1/ads/google/ga4/select`
- `GET /api/v1/ads/google/search-console/sites`
- `POST /api/v1/ads/google/search-console/select`
- `GET /api/v1/ads/google/search-console/report?days=28`
- `GET /api/v1/analytics/ga4?days=30&refresh=true` (tracking:read; refresh bypasses NEXUS's report cache)
- `GET /api/v1/analytics/search-console?days=28` (tracking:read)
- `GET /api/v1/ads/google/ads/reporting-status` (tracking:read, honest scaffold)
- `GET /api/v1/ads/google/bigquery/status` (admin, honest scaffold)

## Migrations

- `0032_marketing_integrations.sql`
- `0033_marketing_provider_expansion.sql` (adds `search_console`, `bigquery` provider check)

## Tests / checks

- `npm run test:marketing-configuration` (mocked; requires local DB with audit schema; use `WHATSAPP_SEND_MODE=log EMAIL_SEND_MODE=log`)
- Isolated connector checks: `npm run test:unit` (mocked, no live provider calls)
- Backend build/typecheck: `npm run build`
- Web typecheck: `npm --prefix web run typecheck`
