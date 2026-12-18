# NEXUS AI — AI Intelligence Architecture

The assistant as an interface to the whole business: what it can know, how it
retrieves it, and how hallucinations and unauthorized actions are prevented.

## 1. Layers

```
Owner question ─► assistant.service (orchestrator)
                   │ 1. deterministic tool routing (selectToolsForQuestion)
                   │ 2. per-tool role permission filter
                   │ 3. parallel execution via tools/registry (timeouts,
                   │    zod input validation, tenant from context only)
                   │ 4. facts block (failures become explicit UNAVAILABLE)
                   │ 5. atomic budget reservation
                   │ 6. LLM explanation (grounding prompt)
                   │ 7. numeric verification guard (grounding.ts)
                   │ 8. settlement + audit in one transaction
                   ▼
             ai_verified | retrieved | unavailable
```

Other AI surfaces share the same provider layer and guards:
- **Inbound replies** (`agent.ts` + `whatsapp.inbound.ts`): structured decision
  schema, repair retry, rule fallback that never auto-sends, human-review
  guard for transactional/price/stock enquiries.
- **Assist** (`assist.ts`): summary/intent/next action/suggested replies.
- **Analysis summaries** (`optimization/analysis-summary.service.ts`):
  server-computed facts + the same numeric guard.

## 2. What the assistant can know (this increment)

Tool registry (`src/modules/ai/tools/registry.ts`) — read-only tools, each
declaring permission, side-effect class, timeout and strict input:

| Tool | Data | Permission |
|---|---|---|
| `get_attention_queue` | handoffs, unanswered, stale threads, hot leads | conversation:read |
| `get_inbox_counts` | queue counts by view | conversation:read |
| `get_marketing_performance` | ranked campaign overview + suggestions | campaign:read |
| `list_campaigns` | campaigns, status, budgets | campaign:read |
| `get_campaign_insights` | one campaign: period stats, trend, advice | campaign:read |
| `get_orders` | orders, status, totals, currency | order:read |
| `get_inventory` | stock and status | inventory:read |
| `get_pending_approvals` | governed actions waiting for a human | approval:read |
| `get_system_health` | queues, stuck work, budget, alerts | audit:read |
| `get_settings` | redacted configuration discovery | audit:read |
| `get_website_analytics` | GA4 summary (distinct from Search Console) | campaign:read |
| `get_website_health_report` | latest crawl report | campaign:read |
| `get_recent_events` | durable domain events | audit:read |

Not in the context, by design: raw SQL, `process.env`, credentials, other
tenants, unrestricted tables.

## 3. Anti-fabrication guarantees

1. The model sees only tool output; a failed tool becomes “UNAVAILABLE … do
   not state any metric”.
2. `verifyNumbers(draft, facts)`: every number in the AI text must appear in
   the facts within display-rounding tolerance. Failure ⇒ the AI text is
   discarded and the retrieved data is shown, labelled as such.
3. Mode labels are honest: `ai_verified` (checked AI text), `retrieved` (raw
   data only), `unavailable`.
4. Provider absence (not configured, budget exhausted, unreachable, bad key)
   never blocks the data: the computed/retrieved path is shown with a note.

## 4. Budget, cost and isolation

- Atomic reservation before each call (`ai_budget_reservations`, org-row
  lock), settlement with provider-reported tokens, expiry of abandoned
  reservations, idempotency keys, and per-org monthly caps
  (`AI_BUDGET_TOKENS_PER_ORG_PER_MONTH`). Concurrent calls cannot both spend
  the last budget.
- Per-org hourly inbound cap and per-key/per-route DB rate limits isolate
  tenants from each other's abuse.
- Usage is metered per provider/capability; media operations are metered
  separately (`media_usage_events`) with monthly caps.

## 5. Provider abstraction

`src/config/provider-catalogue.ts` is the single developer route table
(provider id → wire kind, base URL, default model). Adapters
(`src/modules/ai/llm/{openai,anthropic,gemini,ollama}.ts`) implement one wire
kind each; `safe-http.ts` enforces approved URLs, DNS pinning, private-range
blocking, TLS verification, no redirects, size caps, retries with backoff for
transient errors and honours the caller's abort signal. The catalogue provider
id is threaded through every request, so per-provider allowlists and usage
attribution are correct.

## 6. Planned (not implemented)

- Tool-executing agent loop (multi-step tool selection by the model) with the
  same registry and per-step audit.
- Consequential action tools (assign conversation, create follow-up task):
  they must go through approvals, exactly like `request_approval` in MCP.
- Settings modification tools with field-level permission checks.
- Context/token budgeting for very long histories.
