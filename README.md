# Order Promising & Inventory Control Tower

[![CI](https://github.com/VedanshSharma53/deepfabric/actions/workflows/ci.yml/badge.svg)](https://github.com/VedanshSharma53/deepfabric/actions/workflows/ci.yml)

A planning tool for a small distribution business. Stock sits in warehouses, more is inbound, and customers place orders.
For every order line the system decides **where** it ships from, **how much** is covered, **how much is short**, and
**when** it can ship, with a reason. Lines in trouble go to an exceptions queue. Every change is audited.

**Stack:** NestJS 10 · Prisma 6 · MySQL 8 · React 18 · TypeScript · Redux Toolkit + RTK Query · Vite

**Live demo:** https://deepfabric.vercel.app (pick a user under **Acting as**, top right). Hosted on Vercel + Render + Aiven + Groq; see [`docs/DEPLOY.md`](docs/DEPLOY.md).
The API is on Render's free plan, kept awake during the review window by a scheduled health check; if it has
slept, the first request takes about a minute.

![Orders sorted by risk](docs/screenshots/orders.jpg)

## Start here

| If you have… | Read |
|---|---|
| 2 minutes | The tour below |
| 10 minutes | [Where to look](#where-to-look), then [`docs/DESIGN.md`](docs/DESIGN.md) §6 (engine), §8 (concurrency) and §13 (decisions) |
| The app running | API docs at `http://localhost:3000/api/docs` (Swagger, with "try it out") |
| To deploy it | [`docs/DEPLOY.md`](docs/DEPLOY.md): Aiven → Render → Vercel, with an optional Groq key for the AI |

### 2-minute tour

Pick a user in **Acting as** (top right): Asha and Vikram are planners, Meera is the supervisor.

1. **Orders** are sorted by risk. SO-2004 is first: a HIGH order whose inbound monitors (R-102) are delayed.
2. **Open SO-2004.** You'll see:
   - where each unit is reserved from: 6 on the shelf at BLR, 2 from inbound R-102
   - why the promise is late
   - its exceptions and history
   - the SKU timeline

   **Start fulfillment** is refused because 2 units are still inbound. **Split shipment** is the way out.
3. **Exceptions:** on SO-2004's "Promise slipped", click **Explain**. It suggests expediting R-102, and the engine preview
   shows SO-2004 and SO-2005 getting their dates back. Apply it, and the exceptions resolve on the replan.
4. **AI assist:** click the first example note, then **Suggest actions**. Each suggestion is checked against the database
   and previewed before you apply it.
5. **Supply:** receive R-105 (overdue). Stock goes up once, even on a double click, and the dependent exceptions close.
   As Asha, try to cancel SO-2018 (being packed). It's refused, but Meera can do it.

## Where to look

| File | What it shows |
|---|---|
| [`api/src/planning/engine/engine.ts`](api/src/planning/engine/engine.ts) | The allocation engine: a pure function, same input → same output |
| [`api/src/planning/planning.service.ts`](api/src/planning/planning.service.ts) | `run()`: lock the SKU rows, apply the change, replan, sync exceptions, in one transaction |
| [`api/src/receipts/receipts.service.ts`](api/src/receipts/receipts.service.ts) | `receive()`: the idempotent receive |
| [`api/src/orders/orders.service.ts`](api/src/orders/orders.service.ts) | Order state machine, split shipment, cancel rules |
| [`api/src/ai/ai.service.ts`](api/src/ai/ai.service.ts) | AI: propose → validate → preview → apply through the normal services |
| [`api/src/ai/providers/hosted.provider.ts`](api/src/ai/providers/hosted.provider.ts) | Hosted model (Groq `gpt-oss-20b`, or any OpenAI-compatible API) with strict structured output |
| [`api/src/ai/providers/local.provider.ts`](api/src/ai/providers/local.provider.ts) | Local open model through Ollama, output forced into the same schema |
| [`api/scripts/eval.js`](api/scripts/eval.js) | The AI evaluation: fixed notes, expected actions, "unsafe action" count |
| [`api/src/common/read-cache.ts`](api/src/common/read-cache.ts) | The versioned read cache and ETag |
| [`api/test/control-tower.e2e-spec.ts`](api/test/control-tower.e2e-spec.ts) | API tests: parallel receive, no oversell, 409s, exception lifecycle |
| [`api/prisma/schema.prisma`](api/prisma/schema.prisma) | Data model ([ERD](docs/diagrams/erd.md)) |
| [`web/src/api/api.ts`](web/src/api/api.ts) | Every API call, and the cache tags that refresh the screens after a change |

Folders: `api/src/<area>/` holds one module per business area (controller → DTO → service). `web/src/pages/` holds one file per screen.

## How it works

```
React (RTK Query) ──HTTP /api/v1──► NestJS: guard → controller → DTO validation → service
                                                                       │
                                     PlanningService.run(skuIds, userId, work)
                                       1. one transaction
                                       2. SELECT … FOR UPDATE on the SKU rows (sorted, no deadlocks)
                                       3. apply the change
                                       4. planSku() per SKU → replace soft allocations, write promises
                                       5. open / resolve exceptions, write audit rows
```

- **Allocation:** lines are served by priority, then order creation time, then order number, then line number.
  A HIGH order can take stock from a LOW one until that order is being packed (FULFILLING).
  Full rules and edge cases: [Allocation, ATP and promise rules](#allocation-atp-and-promise-rules).
- **Concurrency:**
  - per-SKU row locks
  - a `version` column for stale edits (409)
  - idempotent receive (conditional `UPDATE … WHERE status IN (PLANNED, IN_TRANSIT)`)
  - `GET /api/v1/admin/plan-check` compares the stored plan with a fresh engine run
- **Exceptions:**
  - types: late promise, backorder, supply risk, high-priority short, promise slipped (with its cause)
  - lifecycle: OPEN → ACKNOWLEDGED → RESOLVED, where RESOLVED is set by the replan
- **Returns (D14):** a shipped order's goods can come back. RESTOCK puts them on the shelf through the same
  lock → change → replan path as a receipt, so a return can clear a backorder at once; SCRAP only records it.
  Never more than shipped, and a double submit gets 409. Refunds are out of scope (no prices in this system).
- **Read cache:** GET responses are cached under one data version that goes up after every write, so a write is
  visible on the very next read; the ETag is that version, so unchanged pages get `304`. About 4× more reads per
  second, measured: [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) (and why there are no read replicas).
- **Auth:** stub (decision D10). The UI sends `X-User-Id`; there are two roles, PLANNER and SUPERVISOR. Real login would replace only the guard.
- **New day:** promises depend on "today", so when the date changes every SKU is replanned once (at startup and
  within a minute of midnight UTC). Audit rows from that replan show "System". Found on the deployed site, where
  yesterday's plan was still showing; covered by an API test.

## Scope: core vs stretch

| | What | Where |
|---|---|---|
| Core | SKUs and locations (list + detail) | `api/src/catalog`, Catalog pages |
| Core | On-hand with reasoned adjustments; receipts with idempotent receive | `api/src/inventory`, `api/src/receipts`, Supply page |
| Core | Orders, lines, state machine, promise / location / allocated / backordered per line | `api/src/orders`, Orders + Order detail pages |
| Core | Allocation engine and ATP | `api/src/planning/engine/engine.ts` |
| Core | Order timeline (promise + reason, SKU supply/demand events) | Order detail page |
| Core | Exceptions queue + 4 planner actions (expedite, reassign, override, split), all audited | `api/src/exceptions`, Exceptions page |
| Core | Search, filters, sort | `GET /orders` |
| Core | 2 AI features: note → actions, explain an exception | `api/src/ai` |
| Stretch | Exception acknowledge, priority preemption with the cause named, supervisor-only cancel while packing | D1, D7, D12 |
| Stretch | Customer returns (restock replans, scrap records only) | D14, `api/src/returns` |
| Stretch | Hosted + local models, AI evaluation, rate limit, answer cache | `docs/EVAL.md` |
| Stretch | Read cache with ETag, measured | `docs/PERFORMANCE.md` |
| Stretch | Swagger, CI, Docker MySQL, deployment | `/api/docs`, `.github/workflows`, `docs/DEPLOY.md` |
| Not built | AI customer message draft, AI shortage insights | Next steps |

## Data model and migrations

MySQL 8 through Prisma. The schema is [`api/prisma/schema.prisma`](api/prisma/schema.prisma), drawn in the
[ERD](docs/diagrams/erd.md); [`docs/DESIGN.md`](docs/DESIGN.md) §4 gives the reason for every column.

| Group | Tables |
|---|---|
| Master data | `skus`, `locations` |
| Supply | `inventory_balances` (one row per SKU + location, with `version`), `inventory_movements` (append-only: every stock change, with reason), `receipts` |
| Demand | `orders` (with `version`), `order_lines` (stored plan: location, backorder, promise + reason, override), `allocations` (which supply covers which line) |
| History | `exceptions` (lifecycle), `audit_log` (who, what, before/after, reason, linked AI interaction), `ai_interactions` (every AI call) |
| Other | `users` (auth stub), `returns` |

- **Migrations:** plain SQL files in [`api/prisma/migrations/`](api/prisma/migrations), created by `prisma migrate dev`
  and committed. `npx prisma migrate deploy` applies them in order; the deployed API runs it on every start
  (`npm run start:prod`). Migrations are only added, never edited after commit.
- **Invariant:** `on_hand` always equals the sum of its movements, like a bank balance and its statement.
- Allocations are stored, but always rebuilt from the other tables, so they can be checked: `GET /api/v1/admin/plan-check`
  re-runs the engine and compares.

## Allocation, ATP and promise rules

The engine (`planSku`) is a pure function: the same stored data and the same "today" always give the same plan.
Every change goes through `PlanningService.run()`: lock the SKU rows, apply the change, replan, sync exceptions,
all in one transaction.

- **ATP** per SKU, location and date = on-hand + open receipts (PLANNED / IN_TRANSIT, at their arrival date) − allocations.
- **Tie-breaker:** priority (HIGH > MED > LOW) → order created time → order number → line number. No two lines can tie.
- **Location:** a preferred location is strict (D2). Without one: the location that covers the whole line earliest,
  else the one covering most, else the lowest code (D3). One location per line; splitting is the planner's action.
- **Promise:** a fully covered line is promised on the latest date its supply is available. A short line gets no
  date, only a reason ("4 units short; no inbound supply"), because promising stock nobody ordered is wrong (D5).
  A planner override with a reason replaces the date and is audited.

| Situation | What happens | Test |
|---|---|---|
| Two orders want the last units | The tie-breaker decides. Parallel requests queue on the SKU row lock | engine "last units"; API "parallel confirms never oversell" |
| Receipt received twice | Conditional update `WHERE status IN (PLANNED, IN_TRANSIT)`: the second call returns the same result, stock goes up once. Receiving a canceled receipt → 409 | API "receive is idempotent" (sequential and 5 in parallel) |
| Receipt ETA or qty edited | Only while PLANNED / IN_TRANSIT, with its version. The SKU is replanned; a later ETA raises SUPPLY_RISK and PROMISE_SLIPPED naming the receipt | API "a delayed receipt moves the promise" |
| Receipt canceled after it was used | Replan: the lines lose that supply and get BACKORDER / PROMISE_SLIPPED with the receipt as the cause | engine "canceled receipt"; seed R-103 |
| Partial allocation, inbound arrives later | The line keeps its partial allocation and a backorder. Any new supply (receipt, adjustment, return) replans and completes it; the exception resolves itself | API "adding stock re-plans" |
| Order edited after confirmation | Versioned PATCH with the full line list (edit, add, remove) → replan. A stale version → 409 | API "order edits after confirmation", "second save gets 409" |
| Reassign a line's location | The dialog runs the engine once per location (dry run) and shows the line's promise or shortage from each, the best one, and how many other orders would get worse. Reassigning pins the line there (D2) and replans | API "reassign location" |
| Order canceled | Its allocations are released and the next order in line gets the units. While packing: supervisor only (D12) | API "cancelling an order releases its stock" |
| Out-of-order updates | The engine always plans from the current stored data, not from the last result, so the order changes arrive in doesn't matter. Stale client saves fail on `version` | engine "determinism (shuffled input)" |
| Rapid edits | Per-SKU lock serializes them; a replan replaces allocations (delete + insert), never adds to them | API concurrency tests |
| Bulk create | One transaction, each SKU replanned once at the end. A duplicate order number rejects the whole batch | API "bulk create" |
| Re-running allocation | Idempotent: `POST /admin/replan` changes nothing on a correct plan, and `plan-check` proves it | `planIsReproducible()` after most API tests |
| The date changes | Daily replan; a promise moving from yesterday to today is not a slip | API "a new day replans" |

### AI features

1. **Planner note → actions.** Free text such as "R-101 slipped to the 22nd, move SO-2003 to BLR" becomes proposed actions.
2. **Explain an exception.** What happened, the current plan, and recommended actions.

Both follow the same steps:
- The AI only proposes.
- The server checks each proposal against the database and previews it with the engine (a dry run, nothing saved).
- The planner applies the ones they want, through the same services the buttons use.
- Audit rows link to the logged AI interaction.

**Prompts:** [`api/src/ai/prompts.ts`](api/src/ai/prompts.ts), versioned (`note-actions-v3`; the version is stored with
every call). The fixed instructions and the facts come first, the planner's note last, marked as data to read, not
instructions to follow. The model must answer in a JSON schema generated from the same zod schema the server parses
with, so a malformed answer is rejected, not guessed at. Models give day counts ("in 10 days" → 10); the server turns
them into dates.

**Safety:** the model can only pick from 5 action types; every ID is checked against the database; state rules are
checked again when the planner applies; at most 5 actions per note; a receipt moved the opposite way from the note's
words is rejected; nothing is written without a click.

**Audit:** every call is a row in `ai_interactions`: who, input, prompt version, provider, the output with
its latency, any error, and the planner's decision (proposed → applied, partly applied or rejected). Applied actions
write the normal audit rows with `ai_interaction_id` set, so every change made from a suggestion links back to the
note or summary it came from. The AI activity log is at the bottom of the AI assist page.

Four readers sit behind one interface, with the same prompt, output schema and checks:

| Reader | Setting | Notes |
|---|---|---|
| Rules | default | No model. Also the automatic fallback when a model fails, times out or hits a rate limit. |
| Hosted model (Groq) | `AI_PROVIDER=hosted`, `LLM_API_KEY` | Used on the deployed site. `openai/gpt-oss-20b` by default; any OpenAI-compatible API works via `LLM_BASE_URL` / `LLM_MODEL`. Free tier, so limited requests per day. |
| Local open model (Ollama) | `AI_PROVIDER=local`, `OLLAMA_MODEL=qwen3:4b` | Runs on your own machine. No key, no data leaves it. |
| Claude | `ANTHROPIC_API_KEY` | Written from the official SDK docs. Not run: I had no API key. |

`GET /api/v1/ai/status` (and the AI assist page) says which reader is active and, for a model, whether it's ready
and what to fix if not.

**Few calls on a free tier** (Groq's limit that bites first is tokens per minute):
- the same note on the same data is answered from memory (models run at temperature 0, so the answer wouldn't change);
- after a `429`, the API waits as long as Groq asks before calling again, and the rules answer meanwhile;
- the prompt puts the fixed parts first and the note last, so Groq's automatic prompt caching applies;
- the setup check is remembered for 5 minutes; Groq's remaining quota is logged on every call.

**Evaluation:** [`docs/EVAL.md`](docs/EVAL.md) scores every reader on the same 22 notes (plain requests, paraphrases,
two requests in one note, notes it must refuse, prompt injections). `npm run eval` reruns it.
Latest run (prompt v3): **Groq gpt-oss-20b 21/22 at 0.6 s** (1 unsafe action, explained in the report), qwen3:4b 19/22 with no
unsafe actions at 7.6 s, rules 15/22. qwen3:8b scored 12/22 on v2: bigger was worse here, so the local default is 4B.
Each round of the evaluation found a mistake that was then fixed in code: dates are computed by the server, a note can
produce at most 5 actions, and a proposal that moves a receipt the opposite way from the note's words ("slipped" →
expedite) is rejected.
AI calls are limited to 20 per user per minute (`AI_RATE_LIMIT`).

| Explain an exception | Note → actions |
|---|---|
| ![Explain](docs/screenshots/exception-explain.jpg) | ![AI assist](docs/screenshots/ai-assist.jpg) |

## Run locally

Needs Node 20+ and either Docker or your own MySQL 8.

```bash
docker compose up -d          # MySQL 8 on localhost:3307 (skip if you use your own MySQL)

cd api
cp .env.example .env          # already points at the Docker MySQL
npm install
npx prisma migrate deploy
npm run seed                  # demo data (wipes the database)
npm run start:dev             # http://localhost:3000/api/v1/health · docs at /api/docs

cd ../web                     # second terminal
cp .env.example .env
npm install
npm run dev                   # http://localhost:5173
```

### Use a local LLM for the AI features (optional)

Without this, the AI features use the built-in rules, and everything else works the same.
With it, an open model runs on your own machine: no API key, no cost, and no data leaves your computer.

**1. Install Ollama** from https://ollama.com/download (Windows, macOS or Linux). It starts in the background.

**2. Download a model.** The one we tested and recommend:

```bash
ollama pull qwen3:4b      # about 2.5 GB; fast with a GPU that has 4 GB+ of memory, slower on CPU only
```

Any other Ollama model works the same way, but check it with the evaluation below: in our run, `qwen3:8b` scored
lower than `qwen3:4b` (see `docs/EVAL.md`).

**3. Find the exact model name.** List what is installed:

```bash
ollama list
```

```
NAME           ID              SIZE      MODIFIED
qwen3:4b       359d7dd4bcda    2.5 GB    2 hours ago
llama3.2:3b    a80c4f17acd5    2.0 GB    3 months ago
```

Use the value in the **NAME** column exactly, including the part after the colon (`qwen3:4b`, not `qwen3`).
A name without a tag means `:latest`.

**4. Point the API at it.** In `api/.env`:

```bash
AI_PROVIDER=local
OLLAMA_MODEL=qwen3:4b
# OLLAMA_URL=http://127.0.0.1:11434   # only if Ollama runs on another machine
```

Restart the API (`npm run start:dev`).

**5. Check it.** Open http://localhost:3000/api/v1/ai/status (or the **AI assist** page):

```json
{ "provider": "LOCAL", "model": "qwen3:4b", "ready": true, "problem": null, "installed": ["qwen3:4b", "llama3.2:3b"] }
```

If `ready` is `false`, `problem` says what to do, for example
`Model "qwen3" is not installed. Run: ollama pull qwen3` or `Ollama is not reachable … Start the Ollama app`.
The AI assist page shows the same message. Until it's fixed, the rules answer, so nothing breaks.

**6. Try it.** On the AI assist page, the chip shows **Local model · qwen3:4b**. The first request loads the model
(about 20 seconds); after that, a note takes a few seconds with a GPU.

**7. Measure your model (optional).** The evaluation runs the same 22 notes against any reader, on its own database
so your demo data is untouched:

```bash
cd api
node scripts/with-db.js control_tower_eval npx prisma migrate deploy
node scripts/with-db.js control_tower_eval npm run seed
# in a second terminal: an API on port 3012 using that database and your model
PORT=3012 AI_PROVIDER=local OLLAMA_MODEL=qwen3:4b AI_RATE_LIMIT=1000 node scripts/with-db.js control_tower_eval npm run start
# back in the first terminal
EVAL_TARGETS="my-model=http://127.0.0.1:3012" npm run eval   # writes docs/EVAL.md
```

These are bash commands (Git Bash on Windows works). In PowerShell, set each variable first, e.g.
`$env:PORT=3012; $env:AI_PROVIDER="local"; …` and then run the command without the prefix.

| Problem | Fix |
|---|---|
| `ready: false`, "not reachable" | Start the Ollama app, or run `ollama serve` |
| `ready: false`, "not installed" | `ollama pull <name>`, or set `OLLAMA_MODEL` to a name from `ollama list` |
| Very slow answers | The model doesn't fit in GPU memory: use a smaller model, or lower `OLLAMA_NUM_CTX` (default 4096) |
| Answers come from the rules | See the error column in the AI activity log (bottom of AI assist), e.g. a timeout (`OLLAMA_TIMEOUT_MS`, default 120000) |

### Environment variables

| Variable | App | Required | Default | Purpose |
|---|---|---|---|---|
| `DATABASE_URL` | api | yes | none | MySQL connection string |
| `CORS_ORIGIN` | api | no | `http://localhost:5173` | Allowed frontend origins, comma-separated |
| `PORT` | api | no | `3000` | API port |
| `PLANNING_TODAY` | api | no | real date | Pin "today" (`YYYY-MM-DD`) for reproducible demos |
| `AI_PROVIDER` | api | no | none | `hosted` = Groq / OpenAI-compatible API; `local` = Ollama model; `fallback` = rules even if a model is configured |
| `LLM_API_KEY` | api | for `hosted` | none | API key of the hosted service (Groq: console.groq.com/keys). Never commit it |
| `LLM_BASE_URL` / `LLM_MODEL` | api | no | `https://api.groq.com/openai/v1` / `openai/gpt-oss-20b` | Any OpenAI-compatible service and model |
| `LLM_TIMEOUT_MS` / `LLM_REASONING_EFFORT` | api | no | `30000` / `low` for gpt-oss | Hosted request timeout; thinking effort for models that support it |
| `OLLAMA_MODEL` / `OLLAMA_URL` | api | no | `qwen3:4b` / `http://127.0.0.1:11434` | Local model (after `ollama pull qwen3:4b`) |
| `OLLAMA_NUM_CTX` / `OLLAMA_TIMEOUT_MS` | api | no | `4096` / `120000` | Local model context window (tokens) and request timeout |
| `ANTHROPIC_API_KEY` | api | no | none | Use Claude for the AI features |
| `AI_RATE_LIMIT` | api | no | `20` | AI calls per user per minute |
| `READ_CACHE` | api | no | on | `off` disables the GET cache (to compare speed) |
| `TEST_DATABASE_URL` | api tests | no | `DATABASE_URL` with db `control_tower_test` | Database for the API tests |
| `VITE_API_URL` | web | no | `http://localhost:3000/api/v1` | API base URL, baked in at build time |

## Tests

```bash
cd api
npm test            # engine, AI rule reader and local-model provider unit tests (no database)
npm run test:e2e    # API tests against a real MySQL test DB (control_tower_test)
npm run bench       # load test of the main reads (API running)
npm run eval        # AI evaluation (see docs/EVAL.md for how to point it at each reader)
```

CI runs lint, both builds, the unit tests and the API tests (with a MySQL service container) on every push.
79 tests: 40 unit (engine, AI rule reader, model providers, answer cache) and 39 API tests on a real MySQL.
The API tests cover:
- double-click and parallel receive
- order edits after confirmation (qty change, add and remove lines) and bulk create (all or nothing)
- catalog create / edit (audited, codes fixed)
- reassign location: the per-location preview, then the reassign
- a new day: promises move to the new date with no false "promise slipped"
- parallel confirms that must not oversell
- stale versions → 409
- the exception lifecycle
- preemption by priority
- cancel and split
- the AI propose / apply / audit flow and the rate limit
- the read cache (a write is visible on the next read, 304, auth still checked)
- returns (restock clears a backorder, scrap adds no stock, never more than shipped, double submit → 409)

## Screenshots

| Order detail | Supply |
|---|---|
| ![Order detail](docs/screenshots/order-detail.jpg) | ![Supply](docs/screenshots/supply.jpg) |

## Tradeoffs, known limits and next steps

Tradeoffs I chose (each with the rejected alternative in [`docs/DESIGN.md`](docs/DESIGN.md) §13):
- **Replan the whole SKU on every change** instead of patching allocations incrementally. Slower per write, but
  there is one code path, it can't drift, and `plan-check` can prove it. Fine at this scale; at thousands of lines per
  SKU it would need incremental planning.
- **One location per line, no automatic split** (D3). Simpler promises; the planner splits when it's worth it.
- **Short lines get no promise date** (D5), only a reason and a lead-time hint, instead of a guessed date.
- **Tie-breaker on created time** (D4), as the brief suggests. The alternative is confirmation time, so a draft that
  sat for a week doesn't jump ahead of orders confirmed before it.
- **Ship complete, plus split shipment** (D6) instead of line-level shipping states.
- **Exceptions are stored** with a lifecycle (D7), so an acknowledgement and its note survive replans.
- **Auth is a stub** (D10): the brief allows it; the guard is the only piece a real login would replace.

Not built yet:

- Partial receipts, warehouse time zones, transfer orders and real login (JWT) are not built (DESIGN.md §14).
- The orders list sorts by risk in memory. That's fine for hundreds of orders; at scale, risk would be stored and sorted in SQL.
- The rule-based note reader understands short, direct notes only (see the paraphrase rows in `docs/EVAL.md`).
- The cache lives in one process. With several API servers, the version counter and entries would move to Redis.
- The deployed demo uses Groq's free tier: limited requests per day. When the limit is reached, the rules answer
  (and the AI activity log shows why). The local model needs a machine with Ollama.

## How I built this

I wrote the design and the decisions first (`docs/DESIGN.md`, §13 lists each decision and the alternative I rejected),
then the schema and the engine with its tests, then the API, the UI and the AI features.
I used Claude Code as a pair programmer for much of the implementation. I reviewed the code, ran and extended the tests,
and checked every flow in the browser.

After the first version, I added a local LLM and an evaluation (`docs/EVAL.md`). The first evaluation run found two real
problems: the model got date arithmetic wrong, and a prompt injection made it write until it timed out. I fixed both in
code (the server now does the date math and refuses more than 5 actions per note) and re-ran the same evaluation.
I also added the read cache and measured it before and after (`docs/PERFORMANCE.md`).
