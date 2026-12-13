# Read cache: design and measurement

## Why reads were already cheap

The plan is computed when data changes, not when someone looks at it. Every write runs the
engine once and stores the result (`order_lines` promise columns, `allocations`). A read only
loads stored rows. In the browser, RTK Query keeps every GET result and refetches only when a
change invalidates its tag.

So the server cache below is an addition on top of a read path that was already light, and it was
measured before and after.

## Design (`api/src/common/read-cache.ts`)

- **One version number for all data.** Every write goes through the API. When any
  POST/PATCH/DELETE finishes (success or error), the version goes up.
- **Cache key = version + planning date + URL.** After a write, old entries are never read again.
  There are no per-endpoint invalidation rules to forget.
- **The version is read before the database.** If a write lands while a read is running, the
  answer is stored under the old version, which nobody asks for any more. A cached answer is
  never older than its key.
- **The planning date is part of the version**, because promise dates and risk depend on "today".
- **ETag = the version.** If the browser already has the current version, the API answers
  `304 Not Modified` without touching the database or sending a body.
- **Guards run first.** A cached answer is only returned after the user check (401) and role check
  (403), as for any request.
- **Safety nets:** 60 s TTL for writes that skip the API (seed script, manual SQL), at most 500
  entries (least recently used dropped first), `READ_CACHE=off` to disable.
- **Not cached:** `/health`, `/admin/plan-check`, `/ai/status` (`@NoCache()`).
- **Tested:** `api/test/cache.e2e-spec.ts` (hit on the second read, a write is visible on the very
  next read, 304, auth still checked).

## Measurement

`npm run bench` (`api/scripts/bench.js`, autocannon, 10 connections, 8 s per endpoint) on a laptop
(Ryzen 7 6800H, local MySQL 8, dev server), seeded demo data (24 orders).

| Endpoint | Before: req/s | Before: p50 / p99 | After: req/s | After: p50 / p99 |
|---|---|---|---|---|
| `GET /orders?pageSize=20&sort=risk` | 1,253 | 7 / 13 ms | 4,535 | 2 / 4 ms |
| `GET /orders/:id` | 1,309 | 7 / 11 ms | 5,475 | 1 / 3 ms |
| `GET /exceptions` | 1,259 | 7 / 13 ms | 4,362 | 2 / 4 ms |
| `GET /inventory` | 1,731 | 5 / 9 ms | 6,605 | 1 / 3 ms |

About 3.5–4× more reads per second and about 4× lower median latency on repeated reads.

**What's left on a cache hit:** the auth stub still looks the user up by primary key on every
request. Real login with a signed token (JWT) would remove that query too.

## Limits and what I would do at scale

- **One process.** With several API servers, the version counter and the entries move to Redis,
  so every server sees the same version.
- **The orders list sorts in memory.** Caching hides that for repeated reads, but the first read
  after each write still loads every matching order. At scale: store `risk` and the promised date
  on the `orders` row during the replan, index them, and paginate in SQL.
- **Read replicas: not used, on purpose.** A replica lags the primary slightly. A planner who clicks
  Receive and refetches could see the exception they just fixed. Planning screens must read the
  primary. A replica would suit audit history and reports, where a second of lag is acceptable.
  (Prisma's `@prisma/extension-read-replicas` 0.4.1 supports our Prisma 6; it sends transactions
  to the primary automatically.)
