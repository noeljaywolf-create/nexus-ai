# NEXUS AI — AI Tool Registry

The single set of capabilities the internal NEXUS assistant may invoke.
Code: `src/modules/ai/tools/registry.ts`; orchestration:
`src/modules/ai/assistant.service.ts`; grounding guard:
`src/modules/ai/grounding.ts`.

## 1. Tool contract

Every tool declares:

```ts
interface AssistantTool {
  name: string;              // stable snake_case id
  description: string;       // shown to the model and users
  permission: string;        // RBAC permission checked against the caller's role
  sideEffect: "read" | "governed_write"; // writes may only create approvals
  timeoutMs: number;         // per-tool deadline (Promise.race, never detached work)
  input: z.ZodTypeAny;        // strict validation; schema is the contract
  execute(context, input): Promise<unknown>; // service layer only, tenant from context
}
```

Rules for adding a tool:
1. It calls an existing service function; never raw SQL, `pool.query`, env or
   filesystem.
2. It receives `organizationId`/`userId` from the orchestration context only —
   never from model-provided arguments.
3. Any consequential action is a `governed_write` that creates an approval
   request after policy evaluation; it never performs the action itself.
4. Inputs are bounded (`max`, enums, UUIDs); outputs must be small enough for
   context (truncated by the orchestrator).
5. Add a routing keyword group in `selectToolsForQuestion` and a test.

## 2. Registered tools (current)

Read-only: `get_attention_queue`, `get_inbox_counts`,
`get_marketing_performance`, `list_campaigns`, `get_campaign_insights`,
`get_orders`, `get_inventory`, `get_pending_approvals`, `get_system_health`,
`get_settings`, `get_website_analytics`, `get_website_health_report`,
`get_recent_events`.

Permissions map to the RBAC matrix (`src/rbac/permissions.ts`); a tool the
caller's role cannot use is silently excluded from the run and never appears in
the facts.

## 3. Orchestration

```
question → selectToolsForQuestion (deterministic keyword routing, ≤ 4 tools)
        → role permission filter
        → executeAssistantTools (parallel, per-tool timeout, settled)
        → facts (unavailable tools become explicit UNAVAILABLE)
        → reserve budget → LLM explanation → verifyNumbers
        → settle usage + audit (ai.assistant_answered)
```

No model-driven tool selection in this increment: routing is deterministic and
testable; the same registry is ready for an agentic loop later.

## 4. Failure behaviour

| Failure | Behaviour |
|---|---|
| Tool throws/times out | that fact is `UNAVAILABLE (reason)`; the rest still runs |
| Role lacks permission | tool excluded entirely |
| No provider configured | raw retrieved data returned (`retrieved` mode) with a note |
| Budget exhausted | reservation refused; retrieved data still returned |
| Model invents a number | draft rejected by `verifyNumbers`; retrieved data shown |
| Provider unreachable | retrieved data shown; no fabricated explanation |

## 5. Testing

`npm run test:assistant` (`scripts/test-assistant-orchestration.ts`) verifies
routing relevance/bounds, grounding acceptance/rejection (invented and changed
numbers), input validation before execution, and that every tool declares
permission/side-effect/timeout with no hidden writes.
