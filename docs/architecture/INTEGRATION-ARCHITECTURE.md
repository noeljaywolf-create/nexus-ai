# NEXUS AI — Integration Architecture

One lifecycle for every external provider, with credentials isolated from
everything the AI or an MCP client can see.

## 1. Integration registry

Provider rows live in `marketing_integrations` (GA4, Search Console, Meta Ads,
Google Ads, WhatsApp via `whatsapp_setup`/`whatsapp_accounts`), each owned by an
organization (RLS). Every integration exposes the same contract:

| Field | Meaning |
|---|---|
| provider identity | `ga4`, `search_console`, `meta_ads`, `google_ads`, `whatsapp` |
| connection status | connected / disconnected / error, derived from stored config + last sync |
| organization ownership | `organization_id` (RLS-enforced) |
| credential reference | encrypted blob (`secrets_encrypted`, AES-GCM keyring) — value never leaves the server |
| granted permissions | scopes validated at connect time where the provider reports them |
| last successful sync / last error | stored in `config` and surfaced in reports/health |
| supported capabilities | flags such as `readAccess`, `propertySelected`, `livePublishing:false` |
| reauthorization | Google: `invalid_grant` → reconnect message; Meta: publishing token expiry checked before every action |

## 2. Lifecycle

```
connect → authenticate (OAuth or token) → validate permissions/scopes
        → verify connectivity (read-only probe)
        → synchronize (reports cached, bounded)
        → monitor (per-report errors, health endpoint, warnings)
        → reauthorize (expired/revoked) or disconnect (revoke + delete secrets)
```

- **Google (GA4 / Search Console / Ads)**: shared OAuth client; refresh tokens
  per tenant; token refresh coalesced; no fallback to a stale initial access
  token when a refresh token exists (reconnect instead).
- **Meta Ads**: read token for insights; a separate publishing token with
  verified permissions for PAUSED-only creation; Graph version is
  `META_GRAPH_VERSION` (independent of WhatsApp's).
- **WhatsApp**: app credentials per workspace or platform env; phone numbers
  verified against the provider before live use; send mode is a deployment
  gate (`WHATSAPP_SEND_MODE`) + platform gate + workspace control, not a
  tenant toggle alone.
- **Website tracking**: GA4 property/measurement id; the crawler (see
  `docs/operations/WEBSITE-INSPECTION.md`) independently checks whether pages
  contain tracking markers.

## 3. What the AI can see

Only sanitized metadata: provider id, public config ids (property,
measurement, ad account), and **which credential fields are configured**
(boolean/field names). The LLM never receives tokens, secrets, env values or
encrypted blobs. Settings discovery enforces this by reading presence only.

## 4. Health and failure semantics

- Provider errors are classified (auth vs permission vs quota vs transient) and
  turned into honest UI states: “not connected”, “configured but unavailable”,
  “temporarily unreachable”.
- Partial failures never fabricate metrics: missing reports are `null` with an
  error list; availability flags require real data.
- Error results are not cached as success.
- Integration outages degrade one section, never the platform (no external
  call is made while holding a DB transaction).

## 5. Environment configuration

See `docs/operations/PRODUCTION-READINESS.md` for the full table. Key knobs:
`GOOGLE_OAUTH_*`, `META_*`/`WHATSAPP_APP_*`, `META_GRAPH_VERSION`,
`WHATSAPP_API_VERSION`, `LLM_*_BASE_URLS`, `LLM_PRIVATE_BASE_URLS`,
`NEXUS_API_PROXY_TARGET` (same-origin web→API proxy in preview).

## 6. Limitations

- No unified “sync now” scheduler per provider; reports refresh on demand with
  TTL caches.
- Google Ads is discovery/reporting-scaffold only (`publishingEnabled:false`).
- Marketing integrations UI still lives in `/ads/configuration`; the
  registry contract above is documented but not yet a single generic framework.
