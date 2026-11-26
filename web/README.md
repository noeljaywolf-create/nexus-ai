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

Run the API separately on port 3002. `NEXT_PUBLIC_API_BASE_URL` must include `/api/v1`. Browser-visible environment variables must **never** contain credentials.

## Checks

```powershell
npm --prefix web run typecheck
npm --prefix web run lint
npm --prefix web run build
```

The shared API client adds organization context and serializes session refresh after authentication failures. Authentication is currently stored in browser local storage; production deployments must consider XSS exposure and a server-managed secure-cookie session design.

## Structure

- `src/app/(app)/`: authenticated workspace routes and layout.
- `src/app/login/`, `src/app/register/`: public authentication pages.
- `src/lib/api.ts`: REST client, session refresh, and formatting helpers.
- `src/lib/analytics-format.ts`: separate formatting for text dimensions and numeric metrics.
- `src/lib/inbox-drafts.ts`: local inbox draft handling.

Keep provider credentials on the API. Present connection, asset-selection, verification, and provider failure states separately. A queued message is not a delivered message; a saved OAuth grant is not a verified reporting asset.

See the [root README](../README.md) for setup, feature status, and backend requirements.
