# NEXUS AI · Web

The Next.js workspace for NEXUS AI: inbox, staff assistance, operational queues, orders, inventory, campaigns, approvals, analytics, and provider connections.

## Stack

Next.js 14 App Router, React 18, TypeScript, and Tailwind CSS 3. Geist fonts are served from local files. The Fastify API is a separate process; this package does not contain the backend or database migrations.

## Development

From the repository root:

```powershell
npm --prefix web ci
Copy-Item web/.env.example web/.env.local
npm --prefix web run dev -- --port 3001
```

Run the API separately on port 3002 after applying the root migrations with `npm run migrate`. Route same-origin `/api/v1` traffic to Fastify. For local development, set `NEXUS_API_PROXY_TARGET=http://127.0.0.1:3002` before starting Next.js and set the API's `APP_PUBLIC_URL` to the exact browser origin.

## Checks

```powershell
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run build
```

The shared API client sends the workspace ID with each tenant request and uses the existing browser session cookies. Switching workspaces remounts the tenant pages and discards inbox selections, filters, and drafts.

## WhatsApp workspace

- Overview uses `/operations/whatsapp-performance`, `/operations/inbox-counts`, and `/operations/workspace-activity`. Performance uses UTC dates, and attributed value sums pending, paid, and fulfilled orders linked to WhatsApp conversations, grouped by currency. The attention queues and recent activity refresh independently of the selected period.
- Shared Inbox uses `/conversations` for search, filters, and pagination. Conversation detail provides contact information, ownership, scheduled follow-ups, and reply eligibility. Apply the migrations before deploying to enable per-user unread state and grant the application role permission to record Assist draft usage.
- The composer uses the existing reply, assist reply, template, handoff, and resume routes, plus `/whatsapp/reply-templates` for saved approved templates that can be sent without parameters. Parameterized templates, named team or saved views, and retry approvals require backend support and are omitted from this workspace. Due follow-ups reflect explicit schedules stored on conversations.
- For local verification, run Fastify with `WHATSAPP_SEND_MODE=log` and its worker against a disposable database. A log-mode result verifies the queue and the status reported by the server without contacting WhatsApp.

## Structure

- `src/app/(app)/`: authenticated workspace routes and layout.
- `src/app/login/`, `src/app/register/`: public authentication pages.
- `src/lib/api.ts`: REST client, session refresh, and formatting helpers.
- `src/lib/analytics-format.ts`: separate formatting for text dimensions and numeric metrics.
- `src/lib/inbox-drafts.ts`: local inbox draft handling.

Keep provider credentials on the API. Present connection, asset-selection, verification, and provider failure states separately. A queued message is not a delivered message; a saved OAuth grant is not a verified reporting asset.

See the [root README](../README.md) for setup, feature status, and backend requirements.
