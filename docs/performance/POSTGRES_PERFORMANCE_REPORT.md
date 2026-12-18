# NEXUS AI — PostgreSQL Performance Report

Measured on the local PostgreSQL 17 instance, real tenant data, in-process
Fastify `inject` (app + DB latency; no tunnel). Reproduce:
`npm run test:load` (optionally `LOAD_LEVELS=10,50,100,250,500` and
`DB_POOL_MAX=30`).

## 1. Profiling inputs (pg_stat_user_tables, before changes)

| Table | seq_scan | seq_tup_read | idx_scan | Interpretation |
|---|---|---|---|---|
| customers | 5717 | 411k | **0** | Every list/search page sorted all tenant rows — no usable composite index |
| domain_events | 1581 | 502k | 8783 | Consumer backfill filters by `occurred_at` only; index leads with `organization_id` |
| outbound_jobs | 18287 | 48k | 12 | Tiny table + status aggregates; planner prefers seq scan (expected at this size) |
| orders | 16 | 4k | 2131 | Healthy |

## 2. Root cause of the 500-concurrency slowdown

Latency grew while throughput plateaued (RPS ~50–100 at every level,
p50 rising from ~0.1 s to ~5 s) with **zero errors**. That is classic queueing,
not query failure: a 10-connection pool behind 100–500 concurrent requests.
Two contributing factors were measurable:

1. **Missing indexes** on two hot access paths (above).
2. **Pool size**: `DB_POOL_MAX` default 10 for the whole process (API + workers).

## 3. Changes (evidence-driven)

- Migration `0059_performance_indexes.sql`: `customers (organization_id,
  created_at DESC, id DESC)` and `domain_events (occurred_at DESC)`.
- `DB_POOL_MAX` is now per process; the worker can run separately
  (`node dist/worker.js`, `WORKERS_IN_API=false`), so web and worker have
  independent connection budgets instead of sharing one.
- No caching was introduced to hide query cost.

## 4. Results after changes

Pool = 10 (indexes only): c=100 `GET /customers` p95 **1127 ms** (was 1622),
order write p95 **1285 ms** (was 3936), c=250 customers p95 **2386 ms**
(was 4246). inbox-counts remained noisy (4527 ms in that run).

Pool = 30 (`DB_POOL_MAX=30`), c=100: customers p95 **1342 ms**, inbox-counts
p95 **679 ms**, order write p95 **1298 ms** → **all ordinary operations under
the 2 s target**. At c=250: customers **1587 ms**, inbox-counts **1874 ms**
(under the 3 s target); order writes **3942 ms** (over target, see §6).

Caveat: a workstation run-to-run variance is ~30%; these are relative
comparisons from the same script, not production capacity guarantees.

## 5. Connection budgets (recommended)

| Process | `DB_POOL_MAX` | Notes |
|---|---|---|
| Web API | 20–30 | Serves request latency; 30 measured well at 100–250 conc. |
| Worker | 5–10 | Drains are bounded (webhook batch 1, outbound 10). |
| Migrations/maintenance | 1–2 | Owner role. |
| Reserved for psql/PITR | 5 | Never run the cluster at `max_connections`. |

Sum must stay below the server `max_connections` (default 100) with headroom.

## 6. Remaining bottlenecks / next steps

- Order writes at 250+ concurrency: the order transaction takes row locks on
  hot inventory rows (deliberate: oversell is impossible). Options: shorter
  transactions, per-item advisory sharding, or queueing order writes.
- AG4/inbox aggregate queries: consider pre-aggregation or materialized
  counters if a workspace exceeds ~100k conversations.
- `pg_stat_statements` is not enabled locally; enable it in production to
  rank queries by total time.
- Re-run this report against the managed production database before launch;
  the local instance is not a capacity model for it.
