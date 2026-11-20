# Connect analytics & ad accounts (simple setup)

Open **Ads → Connect analytics & ad accounts** (or `/ads/configuration`). Workspace owners/admins can connect and save details without `.env` changes.

This setup is designed to be **simple and safe**:
- **No money is spent**, no ads are changed, and no customer data is sent automatically by saving or checking a connection.
- You can save your account details first and finish optional checks later.
- If a step is confusing, save what you have and ask a marketing/website helper to complete the rest.

## What you can connect

- **Website analytics (Google Analytics 4)** — see website visits and results.
- **Google Ads** — connect your ad account and track results/conversions.
- **Meta (Facebook & Instagram) Ads** — connect your ad account and track results.

## Simple steps (for everyone)

1. **Choose what to connect** (Google Analytics, Google Ads, or Meta Ads).
2. **Add your account details** — the basic numbers/IDs you can find in your Google or Meta account. Each field has a “Where do I find this?” guide and a link to the right page.
3. **Save details**. Your details are stored securely in your workspace.
4. **Choose what to track** (leads, qualified leads, purchases). We suggest common defaults — you can change them anytime.
5. **(Optional) Check connection** — a safe, read-only check that confirms NEXUS can read the right account. It does not change ads or send events.
6. **(Optional) Run a safe preview** — a practice check inside NEXUS only. Nothing is sent to Google or Meta.

## Where to find your details

### Google Analytics (GA4)
- Open [Google Analytics](https://analytics.google.com/) → select your website property.
- **Property number:** Admin (gear) → **Property details** → copy **Property ID** (a number).
- **Measurement ID:** Admin → **Data streams** → your website stream → copy **Measurement ID** (starts with `G-`).
- Tracking must be installed on your website separately (e.g. Google tag/Tag Manager) with proper consent. NEXUS does not add tracking code to your site.

### Google Ads
- Open [Google Ads](https://ads.google.com/).
- **Ads account number:** shown at the top right of Google Ads (use the account that runs ads, not a manager-only account).
- **Manager account number (optional):** if an agency/manager (MCC) account manages your ads, you can add that manager number too.
- You can save these details now. An automatic connection check may require one-time help from the person who manages your Google Ads access.

### Meta Ads
- Open [Meta Ads Manager](https://adsmanager.facebook.com/) and select the correct ad account.
- **Ad account number:** shown in the account selector and in the page URL (after `act=`). This is **not** your WhatsApp number.
- **Dataset or Pixel ID (optional):** in [Events Manager](https://business.facebook.com/events_manager2/) → your data source → Settings.
- Make sure the ad account is active and in good standing. NEXUS cannot fix Meta account restrictions.

## Optional: automatic connection check (for a technical helper)

Most users can save and use their account details without this. An **automatic connection check** confirms read-only access and is helpful for catching mistakes early, but it may require one-time connection details from a technical helper/admin.

- **What it does:** read-only checks only (no ads created/changed, no budgets changed, no conversions uploaded).
- **What it doesn’t do:** it does not install website tracking, prove real event delivery, enable live sync, or enable sending conversions.
- In the setup screen, open **“I have a technical helper / connection details”** to add these securely.

### Helper details by provider
- **GA4:** temporary read-only Google access token for Analytics property access (expires; may need refresh). Optional measurement secret can be saved for future server-side tracking but is not checked/used now.
- **Google Ads:** Google sign-in client ID/secret, refresh token, and Google Ads developer token (from the Google Ads/MCC admin and Google Cloud sign-in setup). Optional conversion-owner account number for cross-account conversions.
- **Meta Ads:** Meta access token with permission to read the selected ad account (not assumed to be the same as WhatsApp). Optional conversions token for dataset/pixel read check.

If platform/operator-managed sign-in is added in the future, helpers may not need to paste these details manually. For now, keep all tokens/secrets private and never share them in chat or screenshots.

## Important limits (current)

- **Not implemented/enabled by this setup:** one-click hosted sign-in for all providers, website tag installation, live reporting sync, live conversion uploads, and live ad publishing/spend changes.
- Connection checks are point-in-time read checks. Saved/checked access does not guarantee ongoing access (tokens/permissions can expire or change).
- Safe previews are local-only validation checks inside NEXUS — they do not send anything to providers.
- Existing ad plans/actions remain governed scaffolds with approval gates where applicable.

## API & tests (for developers/admins)

Owner/admin-only routes (`campaign:create`): `GET/PUT /api/v1/ads/configuration/:provider`, `POST .../verify`, `POST .../conversions/preview` (`ga4 | google_ads | meta_ads`). Migration: `0032_marketing_integrations.sql`.

Run `npm run test:marketing-configuration` with a local test database and `WHATSAPP_SEND_MODE=log`, `EMAIL_SEND_MODE=log` (mocked provider calls, no live sends/uploads).