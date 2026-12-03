# Meta Ads pilot: governed PAUSED creation

This is **not an activation/spend release**. The old `/ads/plans/:id/actions` launch, pause, and budget paths are blocked. The existing Meta Connect is read-only (`ads_read`) and does not grant publishing. A local plan, preview, approval, or saved account is **not** a Meta ad.

## Supported specifications

- Single-image **website traffic** (`OUTCOME_TRAFFIC`, `WEBSITE`, `LINK_CLICKS`, public HTTPS landing URL).
- Single-image **Click-to-WhatsApp** (`OUTCOME_ENGAGEMENT`, `WHATSAPP`, `CONVERSATIONS`, verified workspace phone; Page linkage must be checked in Meta).
- Both use an uploaded Meta image hash, Page ID, headline, primary text, country targeting, UTC start/end and a finite USD lifetime budget. All created campaign, ad set and ad objects have `status=PAUSED`. Creative is not a delivery object. Special-ad categories are fixed empty; do **not** use this limited format for regulated/special-category campaigns.

## Deployment and operator checks

1. Back up the **local** `nexus_ai` DB (never use inherited `DATABASE_URL`). Migration `0045` adds tenant-RLS checkpoints; apply it before deploying API code. A backup was made before the local migration on 2026-12-03; no provider call was made.
2. Leave `META_AD_PUBLISH_MODE` **unset** (default disabled). Do not turn it on for a live workspace without a dedicated reviewed deployment, Meta app access, tested account/Page/asset verification and explicit user authorization.
3. Select the Meta account via the read-only account discovery flow, set a finite `ad_accounts.spend_cap_cents` and USD currency, and independently verify Page ADVERTISE task, linked WhatsApp number, and uploaded image hash for that account. The executor also attempts read-only account/Page/image checks and fails closed if Meta cannot confirm them; provider API shape/permissions must be tested with an eligible account before opening the gate. A local preview **does not** call Meta or verify these prerequisites. Use the separate `/ads/oauth/meta/publish/start` authorization; it requests `ads_management`, `pages_manage_ads`, `pages_read_engagement`, `pages_show_list`. The callback checks granted permissions and stores a separate encrypted, expiring publishing token. Never paste a token into chat.
4. With the server gate explicitly enabled, `/ads/plans/:id/meta/request-paused-creation` captures an immutable specification, account, destination number and SHA-256 hash, and creates a **critical, separate approval**. Requester cannot approve their own request. Approval is for PAUSED creation only and never authorizes activation/spend. The regular Approvals execute action alone performs the creation.
5. Each non-idempotent Meta POST is preceded by a durable `unknown` marker and followed by a durable numeric provider-ID checkpoint. If POST times out, fails ambiguously, returns no ID, or a checkpoint/verification fails, **do not retry**. Inspect Ads Manager and the `meta_ad_publications` IDs/state for the tenant. The executor cannot automatically resume/retry the same plan. Successful creation reads campaign/ad set/ad `PAUSED` statuses and records `paused_verified`.

**No activation endpoint exists.** Meta policy review and delivery statuses are provider-side and must be separately verified. A future activation implementation needs a new explicitly approved budget/schedule/creative scope, provider readback and an independent kill switch; approval to create PAUSED objects is not enough. Existing reporting is independent and read-only. Never claim an ad was delivered or money spent from local plan status or POST receipt alone.

Offline checks: `npm run build`, `npm run test:security-offline`, `npm --prefix web run typecheck`. These are mocked; no live Meta publishing or activation has been tested.
