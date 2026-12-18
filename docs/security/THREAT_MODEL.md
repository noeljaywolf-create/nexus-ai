# NEXUS AI — Threat Model

Assets, adversaries, trust boundaries and the controls that exist today.

## 1. Assets

| Asset | Impact if compromised |
|---|---|
| Tenant business data (customers, orders, conversations, campaigns, analytics) | Privacy breach, business loss |
| Provider credentials (WhatsApp/Meta/Google/LLM keys, OAuth tokens) | Full provider-account compromise |
| Message content and consent records | Privacy, legal (WhatsApp policy) |
| Money-adjacent state (orders, spend attribution, ad budgets) | Financial inconsistency, unauthorized spend |
| Approval decisions | Unauthorized publishing/broadcast/spend |
| Admin sessions | Full tenant takeover |

## 2. Adversaries

| Adversary | Capability |
|---|---|
| Malicious tenant user | Valid session in their own org; tries IDOR, role escalation, policy rewrite |
| Compromised API key / MCP client | One org's scopes; tries cross-tenant ids, scope escalation |
| Internet attacker | No credentials; fuzzing, forged webhooks, JWT forgery, SQLi |
| Careless/compromised staff | Legitimate privileged access; needs audit trail + separation of duty |
| Misbehaving provider | Malformed/timeout/error responses; must never become fabricated data |
| Transactional attacker | Race conditions: oversell, double refund, double execution, budget overshoot |

## 3. Trust boundaries

```
Browser ──(1)── API ──(2)── PostgreSQL
                 │ └──(3)── external providers
MCP client ──(4)── API
Meta/WhatsApp ──(5)── webhooks
Workers ──(6)── PostgreSQL
```

1. Session: JWT/cookie → verified signature + DB session row; CSRF origin for cookie writes.
2. Tenant: `X-Org-Id` must be a membership; RLS enforces every query.
3. Provider egress: allowlisted URLs, pinned DNS, no redirects, size/time caps.
4. MCP: org API key → scope per tool/resource; tenant from key only.
5. Webhooks: HMAC over raw body / verify token; deduped by provider id.
6. Workers: system context via controlled SECURITY DEFINER claim functions;
   tenant context set from the claimed row.

## 4. Attack trees (abbreviated) and current controls

**Cross-tenant read** → guess id → API → 404 under RLS (tested). → direct SQL
via injection → parameterized everywhere + injection test. → MCP argument →
tenant from key only (tested). → worker → org from row (RLS).

**Privilege escalation** → call admin endpoint as agent → RBAC 403 (tested).
→ rewrite policy → owner-only (tested). → self-approve → separation of duty
(non-owner 403; owner audited). → forge org header → membership 403 (tested).

**Credential theft** → read `.env` → not committed; secrets encrypted at rest.
→ steal JWT → short-lived access token + DB-revocable session (logout tested).
→ steal refresh token → rotation revokes old (replay tested) but reuse
detection is limited. → read logs → URLs logged without query strings; tokens
never logged; recovery errors use fixed codes.

**Fabricated success** → provider outage → data shown as unavailable, never
zero (fixed in this programme: Meta/Search Console availability requires real
overview; AI summary numeric guard).

**Race abuse** → last stock unit → serialized row update, failed tx rolls back
(tested: exactly one paid order, stock 0). → double refund → FOR UPDATE
(tested: restock once). → double approval execution → CAS claim (tested).
→ budget overshoot → org-row-locked reservations (tested).

**Webhook forgery/replay** → invalid signature refused; duplicates deduped by
`UNIQUE(org, provider_message_id)` / payload hash.

## 5. Out of scope / not yet covered

- Physical/host compromise and supply-chain attacks (dependency review only).
- MFA / phishing-resistant login.
- Per-user MCP identity (org keys today).
- Browser XSS beyond React defaults (no browser test harness here).
- Denial of service at network level (rate limits are app-level).
