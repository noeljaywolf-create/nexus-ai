# NEXUS AI — Load Test Report

Command: `npm run test:load` (`scripts/test-load.ts`). In-process Fastify
`inject` against real PostgreSQL on a development workstation, so numbers
measure **application + database** latency without network or the ngrok
tunnel. They are a relative baseline, not a production capacity guarantee.
Levels: 10 / 50 / 100 concurrent workers; 4× concurrency requests per read
level, 2× for writes; 40 seeded customers.

## Results (latest run, 2026-12-16)

| Endpoint | Concurrency | Requests | p50 | p95 | p99 | RPS | Errors |
|---|---|---|---|---|---|---|---|
| GET /customers | 10 | 60 | 97ms | 702ms | 801ms | 58 | 0 |
| GET /operations/inbox-counts | 10 | 60 | 82ms | 127ms | 145ms | 115 | 0 |
| POST /orders (write) | 10 | 30 | 118ms | 332ms | 344ms | 55 | 0 |
| GET /customers | 50 | 200 | 479ms | 614ms | 622ms | 99 | 0 |
| GET /operations/inbox-counts | 50 | 200 | 816ms | 1350ms | 1414ms | 54 | 0 |
| POST /orders (write) | 50 | 100 | 974ms | 1710ms | 1747ms | 44 | 0 |
| GET /customers | 100 | 400 | 1944ms | 2412ms | 3055ms | 52 | 0 |
| GET /operations/inbox-counts | 100 | 400 | 1085ms | 1453ms | 1487ms | 86 | 0 |
| POST /orders (write) | 100 | 200 | 1397ms | 2233ms | 2409ms | 60 | 0 |

Earlier run on the same machine: GET /customers at c=100 was p95 1793ms,
p99 2001ms. Run-to-run variance on a workstation is ~30%, so treat the order
of magnitude as the signal.

## Observations

- **Zero errors at every level**, including writes.
- Reads are DB-bound and scale sub-linearly: at c=100, latency grows while
  throughput plateaus (connection pool + single Postgres instance are the
  bottleneck, as expected on one workstation).
- Writes (order creation with inventory + attribution) stay under 2.5 s p99 at
  c=100; the tenant transaction and row locks serialize hot inventory rows by
  design (correctness over raw throughput).
- `inbox-counts` runs several aggregate queries; it is the first candidate for
  index tuning at higher volume.

## Extended ladder to 250/500 concurrency (`LOAD_LEVELS=10,50,100,250,500`)

One request per worker above 100 concurrency. All 15 levels completed with
**0 errors**.

| Endpoint | c | p50 | p95 | p99 | RPS |
|---|---|---|---|---|---|
| GET /customers | 250 | 3288ms | 4246ms | 4296ms | 58 |
| GET /operations/inbox-counts | 250 | 3183ms | 3902ms | 3960ms | 63 |
| POST /orders | 250 | 4932ms | 7360ms | 7413ms | 34 |
| GET /customers | 500 | 4526ms | 6075ms | 6184ms | 81 |
| GET /operations/inbox-counts | 500 | 5129ms | 6082ms | 6179ms | 81 |
| POST /orders | 500 | 6606ms | 8289ms | 8424ms | 59 |

**Bottleneck analysis**: latency grows while throughput plateaus (RPS ~50–100
across all levels) → saturation of the single PostgreSQL instance and its
connection pool, not of Fastify. Order writes degrade most because the order
transaction takes row locks (correctness by design: oversell is impossible).
Mitigations before scale: pool sizing, indexes for aggregate endpoints,
PgBouncer / read replicas for reads, and a dedicated worker process.

## What was NOT tested

- 250/500 concurrent users (requires production-class infrastructure; the
  assertion ceilings here are p95 < 5 s on reads and zero errors).
- Network/tunnel latency (ngrok adds seconds; not app latency).
- Browser rendering performance (no browser harness).
- Long-running AI provider calls under load (mocked elsewhere; real providers
  need credentials).

## Bottlenecks / next steps

1. DB pool sizing and index review for aggregate endpoints at >100 concurrency.
2. AI calls are deliberately outside DB transactions (already structured);
   keep it that way.
3. Re-run this script against a staging deployment before launch and record
   the numbers here.
