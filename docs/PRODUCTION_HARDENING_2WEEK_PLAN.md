# 2-Week Production Hardening Plan (Practical)

This plan assumes a small team working from the current `main` state (committed work in tree history) and prioritizes **stopping further drift**, proving the riskiest paths, and avoiding false “done” claims. It does **not** guarantee production readiness by Day 14.

## Principles
- No public production deploy until `docs/NO_GO_PRODUCTION_CHECKLIST.md` is fully satisfied.
- Prefer **separate HTTPS staging** for all validation. Never use ngrok as staging proof.
- One thin slice at a time; do not expand scope while stabilizing.

## Week 1

### Day 1–2: Freeze and baseline
- [ ] Create a release branch from current `main` (e.g. `release/hardening-w1`).
- [ ] Freeze feature additions for this branch (bugfix/security/hardening only).
- [ ] Run and record: `npm run build`, `npm --prefix web run lint`, `npm --prefix web run typecheck`, `npm run test:unit`, `npm run test:security-offline`.
- [ ] Inventory unverified gaps (use `docs/ENGINEERING.md`, `docs/OPERATIONS.md`, this plan).

### Day 3–4: Database and staging plumbing
- [ ] Apply migrations `0035`, `0036` in staging using owner role + runbook.
- [ ] Verify runtime role grants, RLS/FORCE RLS, startup checks, restricted DB connection.
- [ ] Perform a backup + **tested restore** drill on staging data (document steps/outcome).
- [ ] Deploy matching API/web to staging (same commit), validate env/proxy/cookies.

### Day 5: Thin slice A — browser sessions (staging)
- [ ] Verify: login, logout, refresh, expired session, wrong Origin blocked, no tokens in browser storage.
- [ ] Verify Google browser sign-in flow end-to-end (same-origin callback).
- [ ] Fix issues found; add notes to staging runbook if config was ambiguous.

## Week 2

### Day 6–7: Thin slice B — assignment boundaries + orders/sales (staging)
- [ ] Verify agent cannot access unassigned conversations and conversation-linked orders/operations.
- [ ] Verify Stage 4 sales UI: create opportunity, create draft quote, request send creates approval (no auto external delivery).
- [ ] Add **disposable-DB E2E** for sales CRUD and quote send request/approval recorded state (if not already covered).

### Day 8–9: WhatsApp Stage 3 gate (only if authorized)
- [ ] Follow `docs/WHATSAPP_LIVE_GATE_CHECKLIST.md` exactly.
- [ ] Use log mode first; only enable live with explicit approval and minimal test send.
- [ ] Record evidence (redacted). Do not mark complete without all gates passing.

### Day 10: Observability, security review, go/no-go
- [ ] Confirm logging redaction, audit events for sensitive actions, basic alerts for webhook/queue/auth failures (or document gaps).
- [ ] Run dependency scan and triage high/critical items.
- [ ] Walk through `docs/NO_GO_PRODUCTION_CHECKLIST.md` honestly; mark unchecked items as blockers.
- [ ] Decide: remain staging-only, or schedule a controlled production rollout with rollback plan.

## Deliverables by end of Week 2
- Staging environment with deployed build, migrations applied, and smoke evidence recorded.
- Documented test results (commands run, outcomes).
- Updated checklist with signoffs or explicit deferrals.
- Clear list of remaining blockers (if any) for production.

## What this plan does not do
- It does not replace a full security audit.
- It does not guarantee Meta/WhatsApp production eligibility.
- It does not make the frontend “finished” if product design/UX work is still open—treat that as a separate track.
