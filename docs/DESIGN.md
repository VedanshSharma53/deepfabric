# Design: Order Promising & Inventory Control Tower

> Written before the code (8 Dec) and kept in step with it since. The decisions (D1–D15) are in §13; each one
> says what was chosen, what was rejected, and why. The code refers to them by number (e.g. `// D6`).

---

## 1. What we are building (one paragraph)

A planner tool for a small distribution business. Stock sits in a few warehouses (**on-hand**), more is on the way
(**inbound receipts**), and customers place **orders**. For every order line the system decides *where* it ships from,
*how much* can be covered (**allocated**), *how much is short* (**backordered**), and *when* it can ship
(**promised date**) with a human-readable **reason**. Lines in trouble appear in an **exceptions queue**, where the
planner can act. Every change is audited. Two AI helpers propose actions but never apply anything without a human click.

---

## 2. Glossary (say these the same way every time)

| Term | Meaning |
|---|---|
| SKU | A product we stock (`sku_code`, e.g. `SKU-1001`) |
| Location | A warehouse (`HYD`, `BLR`, `PUN`) |
| On-hand | Units physically in a location right now |
| Receipt | An inbound shipment: SKU, location, qty, expected arrival, status |
| Allocation | "These N units from this supply bucket are reserved for this order line" |
| Supply bucket | One source of units: the on-hand of a location (available today) or one open receipt (available on its ETA) |
| ATP | Available-to-promise = on-hand + open receipts − allocated. Also shown **time-phased** (how much is free on each date) |
| Backorder | Part of a line no current supply can cover |
| Promised date | Date the whole line can ship, computed from the latest supply bucket it uses |
| Soft allocation | Allocation of a CONFIRMED order: re-planned every run, can be taken by higher priority |
| Hard allocation | Allocation of a FULFILLING order: frozen, never re-planned |
| Replan | Re-running the engine for one SKU and replacing that SKU's soft allocations |
| Split shipment | Ship what's ready now; the rest moves to a follow-up order that keeps the original's priority and queue place |

---

## 3. Architecture

```
React + TS + Redux Toolkit (RTK Query)   ──HTTP /api/v1──►   NestJS API   ──Prisma──►   MySQL 8
   pages: Orders, Order detail,                              modules (see §9)            tables (see §4)
   Supply, Exceptions, AI assist                             PlanningService ─► engine (pure function, no DB)
```

**Core idea:** the allocation engine is a **pure function**. Same inputs → same outputs, no DB, no clock, no randomness.
Everything that changes supply or demand goes through `PlanningService.run(skuIds, userId, work)`: one transaction that locks the SKU rows, applies the change, replans those SKUs and syncs exceptions.

---

## 4. Data model (MySQL, via Prisma migrations)

**Rule for every column:** it exists because of (a) the brief, (b) a screen or query that needs it, or (c) a
correctness guarantee. If we can't say which, we delete it. Values we can calculate from other columns are **not**
stored, unless a list must sort or filter by them in SQL. In that case the table below says so.

Conventions: `id` is an auto-increment primary key on every table. Quantities are whole units (integers).
Timestamps are UTC.

| Group | Tables | Serves |
|---|---|---|
| Master data | `skus`, `locations` | core objects |
| Supply | `inventory_balances`, `inventory_movements`, `receipts`, `returns` | on-hand, adjustments with reason, inbound receipts, customer returns, timeline |
| Demand | `orders`, `order_lines`, `allocations` | orders, lines, computed per-line plan |
| History & monitoring | `exceptions`, `audit_log`, `ai_interactions` | exceptions queue, audit trail, AI logs |
| Access | `users` | who acted (audit) and what they may do (D10) |

### 4.1 `skus`: products we stock
| Column | Why it exists |
|---|---|
| `sku_code` UNIQUE | Brief. People search by code; UNIQUE blocks duplicates |
| `name` | Brief. Display |
| `uom` | Brief (optional). **Unit of measure**: `EA` = "each" (single pieces); others would be BOX, KG. Display only: "20 EA" |
| `lead_time_days` NULL | Brief (optional). Shown on the SKU pages; never used to invent a promise date (D5) |

### 4.2 `locations`: warehouses
| Column | Why it exists |
|---|---|
| `code` UNIQUE | Brief (HYD, BLR) |
| `name` | Brief. Display |

Timezone is optional in the brief and we don't use it in calculations (D11), so it's left out and listed as a next step.

### 4.3 `inventory_balances`: one row per SKU per warehouse
| Column | Why it exists |
|---|---|
| `sku_id` + `location_id` = **primary key** | A *composite* key: the pair identifies the row, so a SKU can't have two balances in one warehouse |
| `on_hand` (never below 0) | Units physically on the shelf right now |
| `version` | Optimistic locking: an adjustment based on an old value gets 409 (§8) |

### 4.4 `inventory_movements`: the stock "bank statement"
Append-only: rows are never updated or deleted. Every change to `on_hand` writes exactly one row.

| Column | Why it exists |
|---|---|
| `sku_id`, `location_id` | Which shelf changed |
| `type` | Why it changed: `ADJUSTMENT` (manual correction), `RECEIPT` (a receipt arrived), `SHIPMENT` (an order left the building), `RETURN` (a customer sent goods back, D14). These are *stock events*, not order statuses |
| `delta` | The change, plus or minus: +20 receipt, −8 shipment, −2 damaged |
| `reason` | Brief: adjustments need a reason ("cycle count: 2 damaged"). For receipts/shipments the system writes it ("Received R-104") |
| `receipt_id` NULL, `order_id` NULL | The record that caused it, so the timeline can say "+20 from R-104" |
| `user_id`, `created_at` | Who, and when (timeline order) |

> **Invariant** = a rule that must always be true. Here: `on_hand` = sum of `delta` for that SKU + warehouse.
> Same as a bank: balance = sum of all transactions. A test checks it.
> Why both tables? `inventory_balances` is quick to read and lock; `inventory_movements` is the history behind it.

### 4.5 `receipts`: inbound shipments (supply arriving later)
| Column | Why it exists |
|---|---|
| `receipt_code` UNIQUE | Brief (R-104) |
| `sku_id`, `location_id`, `qty` | Brief: what, where, how many |
| `expected_arrival_date` | Brief. Drives promise dates |
| `original_arrival_date` | Set once at creation. If expected > original, the receipt is **delayed** (SUPPLY_RISK). Without it we can't tell "delayed" from "always planned for that day" |
| `status` | Brief: PLANNED → IN_TRANSIT → RECEIVED, or CANCELED |
| `version` | A stale edit gets 409 |

### 4.6 `orders`: what a customer asked for (demand)
| Column | Why it exists |
|---|---|
| `order_number` UNIQUE | Brief. UNIQUE also blocks duplicate creates from double submits |
| `customer_name` | Brief |
| `priority` | Brief: LOW / MED / HIGH. Tie-breaker #1 |
| `status` | Brief: state machine (§5) |
| `requested_ship_date` NULL | Brief. LATE_PROMISE compares against it |
| `parent_order_id` NULL | Set when "split shipment" moves the not-ready part into a follow-up order (D6) |
| `version` | A stale edit gets 409 |
| `created_at` | Tie-breaker #2 (D4). A split-off order copies its parent's value, so it keeps its place in the queue |

### 4.7 `order_lines`: one product inside an order ("10 × SKU-A")
| Column | Why it exists |
|---|---|
| **What the customer wants** | |
| `order_id`, `line_no` | Which order, which row. `line_no` is the last tie-breaker |
| `sku_id`, `qty` | Brief |
| `preferred_location_id` NULL | Brief. Strict (D2): if set, ship only from here. "Reassign location" changes it |
| **The plan: written by every replan (a cache of the engine's result)** | |
| `planned_location_id` | Brief: shown per line |
| `backordered_qty` | Brief: shown per line. Allocated = `qty − backordered_qty`, so allocated is **not** stored |
| `promised_date` NULL | Brief. Stored, not computed on read, so the orders list can **sort/filter** by it in SQL and a replan can compare old vs new to spot a slip |
| `promise_reason` | Brief: "Waiting for inbound R-104 arriving 15 Dec" |
| **Planner override** | |
| `promised_date_override` NULL, `override_reason` | Brief: override with a reason. Separate from `promised_date`, so a replan never erases the planner's decision |

### 4.8 `allocations`: which supply covers which line
A line can have several rows. A102 (6 units) = 2 from HYD on-hand + 4 from R-104.

| Column | Why it exists |
|---|---|
| `order_line_id` | Which line |
| `sku_id` | Lets replan delete "all soft allocations of this SKU" in one query |
| `location_id` | Which warehouse |
| `receipt_id` NULL | NULL = from on-hand; set = from that receipt |
| `qty` | How many |

Hard vs soft is **not** stored. It follows from the order's status (FULFILLING = hard).

### 4.9 `exceptions`: a "ticket" for a line in trouble
| Column | Why it exists |
|---|---|
| `order_line_id` | Which line (the order is reached through the line) |
| `type` | §7 |
| `status` | `OPEN` (problem exists, nobody looked) → `ACKNOWLEDGED` (a planner is handling it) → `RESOLVED` (problem gone) |
| `details` JSON | Numbers and reason at that moment ("short 4 units") |
| `note` | The planner's note when acknowledging |
| `opened_at`, `resolved_at` | Lifecycle. Replan resolves it automatically when the condition is no longer true |

No duplicate OPEN exceptions: replan holds the SKU lock and checks for an open one of that type before inserting.

### 4.10 `audit_log`: who changed what, when, and why
| Column | Why it exists |
|---|---|
| `user_id`, `action`, `entity_type`, `entity_id` | Who did what to which record. `user_id` is NULL only for the automatic daily replan (D15) |
| `before`, `after` JSON | What exactly changed |
| `reason` | Brief: planner actions need reasons |
| `ai_interaction_id` NULL | Links a change to the AI suggestion it came from |
| `created_at` | When |

### 4.11 `ai_interactions`: every AI call
| Column | Why it exists |
|---|---|
| `feature` | NOTE_TO_ACTIONS or EXCEPTION_SUMMARY |
| `user_id` | Who asked |
| `input`, `output` JSON | What we sent, what came back |
| `prompt_version` | When the prompt changes, we know which version produced each output |
| `provider` | FALLBACK (rules) or CLAUDE |
| `status` | PROPOSED → APPLIED / PARTIALLY_APPLIED / REJECTED |
| `error`, `created_at` | Failure details, and when |


### 4.12 `users`: the people using the tool (auth stub, D10)
| Column | Why it exists |
|---|---|
| `name` | Shown in the "Acting as" dropdown and in the audit trail |
| `role` | PLANNER or SUPERVISOR. Only a SUPERVISOR may cancel a FULFILLING order (D12) |

No passwords: this is a stub. Real login (JWT, RBAC, 2FA) would replace only the guard.

### 4.13 `returns`: goods a customer sent back (D14, added 13 Dec)
| Column | Why it exists |
|---|---|
| `return_code` | Unique, `RMA-<order>-<n>`, so the customer and the warehouse use the same reference |
| `order_id`, `order_line_id` | Which shipped line came back; "returned so far" is the sum per line |
| `sku_id`, `location_id` | The goods come back to the warehouse they shipped from |
| `qty` | UNSIGNED; never more than shipped minus earlier returns (checked in the transaction) |
| `condition` | RESTOCK (back on the shelf, adds a `RETURN` movement and replans) or SCRAP (recorded only) |
| `reason`, `note` | DAMAGED, WRONG_ITEM, NOT_NEEDED, OTHER, plus what the customer said |
| `user_id`, `created_at` | Who recorded it, and when |

`inventory_movements` gained the `RETURN` type and a `return_id`, so the ledger points at the return.

---

## 5. State machines

### Order
```mermaid
stateDiagram-v2
  [*] --> DRAFT
  DRAFT --> CONFIRMED: confirm (starts allocation)
  CONFIRMED --> FULFILLING: start fulfillment (only if fully covered by on-hand)
  FULFILLING --> SHIPPED: ship (on-hand decremented)
  DRAFT --> CANCELED
  CONFIRMED --> CANCELED: releases soft allocations
  FULFILLING --> CANCELED: releases hard allocations (reason required)
```
| Status | Editable? | Allocations |
|---|---|---|
| DRAFT | Yes, freely | None (not planned) |
| CONFIRMED | Yes, via versioned edit → replan | Soft |
| FULFILLING | No | Hard (frozen) |
| SHIPPED / CANCELED | No (terminal) | None |

Illegal transitions return **409 Conflict** with a clear message.

### Receipt
```mermaid
stateDiagram-v2
  [*] --> PLANNED
  PLANNED --> IN_TRANSIT
  PLANNED --> RECEIVED
  IN_TRANSIT --> RECEIVED: on-hand += qty (exactly once)
  PLANNED --> CANCELED
  IN_TRANSIT --> CANCELED
```
ETA and qty are editable only while PLANNED / IN_TRANSIT.

---

## 6. Allocation engine (the heart)

### 6.1 Signature
```ts
planSku(input: {
  today: string;                    // injected, never read from the clock → deterministic
  balances: { locationId; onHand }[];
  openReceipts: { id; code; locationId; qty; eta }[];        // PLANNED + IN_TRANSIT
  hardAllocations: { locationId; qty; source; receiptId? }[]; // from FULFILLING orders
  lines: { lineId; orderNumber; priority; createdAt; lineNo; qty; preferredLocationId? }[]; // CONFIRMED only
}): { lines: LinePlan[]; atp: AtpRow[] }
```

### 6.2 Steps
1. **Build supply buckets** per location: on-hand (available `today`), then each open receipt (available
   `max(eta, today)`), sorted by date → receipt code.
2. **Subtract hard allocations** from their buckets first. They are frozen.
3. **Sort demand lines** by the tie-breaker: priority (HIGH > MED > LOW) → `created_at` ↑ → `order_number` ↑ → `line_no` ↑.
   This is a *total* order: no two lines can tie, so the result never depends on DB row order.
4. **For each line, choose one location** (rules in D2/D3) and take units from that location's buckets in date order.
5. **Output per line:** allocations, `allocated_qty`, `backordered_qty`, `planned_location`, `promised_date`, `reason`.
   - Fully covered → `promised_date` = latest `available_date` among its allocations.
   - Reason examples: "In stock at HYD" · "Waiting for inbound R-104 arriving 15 Dec" · "4 units short; no inbound supply".
6. **ATP** per location and date = what is left in the buckets.

### 6.3 Worked example (tested in `engine.spec.ts`)
SKU A @ HYD: on-hand 10, R-104 +20 on 15 Dec. Today 8 Dec.

| Line | Priority | Qty | Allocation | Backorder | Promise | Reason |
|---|---|---|---|---|---|---|
| A101-1 | HIGH | 8 | 8 on-hand | 0 | 8 Dec | In stock at HYD |
| A102-1 | MED | 6 | 2 on-hand + 4 R-104 | 0 | 15 Dec | Waiting for inbound R-104 arriving 15 Dec |
| A103-1 | LOW | 20 | 16 R-104 | 4 | — | 4 units short after R-104 |

ATP after: HYD 0 today, 0 on 15 Dec.

---

## 7. Exceptions

Recomputed after every replan for the affected lines.

| Type | Condition |
|---|---|
| `LATE_PROMISE` | promised date > requested ship date |
| `BACKORDER` | backordered qty > 0 |
| `SUPPLY_RISK` | line relies on a receipt that is delayed (ETA later than original) or overdue (ETA passed, not received) |
| `HIGH_PRIORITY_SHORT` | HIGH priority and not fully covered by on-hand today |
| `PROMISE_SLIPPED` | this replan made the promise later (or added a backorder). Reason names the cause: receipt canceled or delayed, or "stock went to higher-priority order X" (from a before/after diff of allocations) |

**Lifecycle:** condition true → OPEN (only if no open one of that type exists for the line). Planner may ACKNOWLEDGE (with note).
Condition false after a replan → RESOLVED (AUTO). Every transition is audited.

**Risk score** (for "sort by risk"): `priorityWeight × (daysLate + (backordered > 0 ? 5 : 0)) + openExceptions`
with weights HIGH 3, MED 2, LOW 1. Simple and explainable; tune later.

---

## 8. Concurrency & correctness

| Threat | Defence |
|---|---|
| Two requests replan the same SKU at once | Transaction + `SELECT … FROM skus WHERE id IN (…) ORDER BY id FOR UPDATE`. Row lock = per-SKU mutex. Sorted order prevents deadlocks when an order has several SKUs |
| Rapid edits double-applying | Replan **replaces** soft allocations (delete + insert); it never adds to the old result. Running it twice = running it once |
| Out-of-order / stale saves | `version` column on orders, receipts, balances. Client sends the version it saw; `UPDATE … WHERE id = ? AND version = ?`. 0 rows → **409**, the UI says "changed by someone else, reload" |
| Double "Receive" click | `UPDATE receipts SET status='RECEIVED' … WHERE id=? AND status IN ('PLANNED','IN_TRANSIT')`. 0 rows + already RECEIVED → return the same result (idempotent, no second increment). 0 rows + CANCELED → 409 |
| Receipt canceled after it was used in a plan | Cancel → replan SKU → lines lose that supply → PROMISE_SLIPPED / BACKORDER exceptions |
| Two orders want the last units | The tie-breaker decides; always the same answer |
| Duplicate order creation | `order_number` UNIQUE → 409; bulk create runs in one transaction and replans each affected SKU **once** at the end |
| Adjustment would drop on-hand below hard allocations | Rejected with 409 (you can't remove stock that's being packed) |
| "Is the stored plan correct?" | `POST /api/v1/admin/replan` rebuilds every SKU from scratch; a test asserts the result equals the stored plan |

---

## 9. Backend (NestJS) modules

| Module | Responsibility |
|---|---|
| `common` | ActorGuard + RolesGuard (auth stub), Prisma exception filter, clock, dates, version check, risk score |
| `catalog` | SKUs, locations (create, edit; codes fixed) |
| `inventory` | balances, adjustments, ATP view, SKU timeline |
| `receipts` | CRUD + transitions (receive, cancel, update ETA) |
| `orders` | CRUD, lines, transitions, search/filter/sort |
| `planning` | `engine.ts` (pure) + `PlanningService.run()` (lock → change → engine → persist → exceptions), plan check, dry-run `simulate()`, daily replan (D15) |
| `returns` | customer returns (D14) |
| `exceptions` | queue, acknowledge, planner actions |
| `audit` | `AuditService.record()` used by every module, read API |
| `ai` | provider interface (`HostedProvider`, `LocalProvider`, `ClaudeProvider`, `FallbackProvider`), the two features, validation, answer cache, interaction log |

### 9.1 API (`/api/v1`)
```
GET  /skus · POST /skus · PATCH /skus/:id   GET /locations · POST /locations · PATCH /locations/:id
GET  /inventory            (balances + ATP)  POST /inventory/adjustments {skuId, locationId, delta, reason, version}
GET  /skus/:id/timeline    (supply + demand events)
GET  /receipts · POST /receipts · PATCH /receipts/:id {expectedArrivalDate?, qty?, status?, reason, version}
POST /receipts/:id/receive · POST /receipts/:id/cancel {reason}
GET  /orders?q=&status=&priority=&exceptionType=&from=&to=&sort=newest|oldest|promised|risk&page=&pageSize=
POST /orders · POST /orders/bulk · GET /orders/:id · PATCH /orders/:id {…, version}
POST /orders/:id/confirm | /start-fulfillment | /ship   {version}
POST /orders/:id/cancel                  {reasonCode, note, version}
GET  /order-lines/:id/location-options   (dry run: the line's promise from each location)
POST /order-lines/:id/reassign-location {locationId, reason}
POST /order-lines/:id/override-promise   {date, reason}
POST /orders/:id/split-shipment          {shipNow: [{lineId, qty}], reason, version} → creates follow-up order
POST /orders/:id/returns                 {lineId, qty, condition, reason, note, version}  (D14)
POST /receipts/:id/expedite              {expectedArrivalDate, reason, version}
GET  /exceptions?type=&status=&priority=  · GET /exceptions/:id · POST /exceptions/:id/acknowledge {note}
GET  /audit?entityType=&entityId=
POST /ai/note-actions {note} → proposals    POST /ai/interactions/:id/apply {actionIds}
POST /ai/exceptions/:id/summary             POST /ai/interactions/:id/reject
GET  /ai/status · GET /ai/interactions
GET  /exceptions/summary · GET /users · GET /health
POST /admin/replan (supervisor) · GET /admin/plan-check
```
Errors: 400 validation · 404 not found · 409 version / state conflict. Same JSON shape everywhere.

---

## 10. AI features (propose → preview → confirm → audit)

### A. Planner note → structured actions
"R-104 slipped to the 20th, move A103 to Pune" → list of proposed actions, each with
`type` (one of five planner actions: delay receipt, expedite receipt, reassign location, override promise, change priority), target, params, `confidence`, and `evidence` (the words it came from).
- The server **validates** each proposal: do the receipt and order exist, is the date valid, is the state legal?
- **Preview:** run the pure engine on a copy (dry run) to show before/after promises. This is possible only
  because the engine has no side effects.
- The user ticks actions → **Apply** calls the *same* planner-action services as the buttons → audit rows link to the
  `ai_interaction_id`.

### B. Exception summary
For one exception: **What happened · Current plan · Next best actions**. Built from real facts (order, allocations,
stock per location, open receipts). Our code builds the candidate actions and previews each with the engine; the AI writes the text and picks which candidates to recommend. The planner ticks and applies them; each is re-validated at apply time. Nothing is auto-applied.

### Safety
LLM output is **never trusted**: schema-validated, IDs checked against the DB, numbers recomputed by our code.
User text is passed as data, not instructions. Every call is logged in `ai_interactions` (input, prompt version,
output, latency, decision). **No API key → `FallbackProvider`** (rules/templates), so reviewers can run everything.

### Providers (one interface, `AiProvider`)
| Provider | `AI_PROVIDER` | Where it's used |
|---|---|---|
| `HostedProvider` | `hosted` | Deployed site: Groq `openai/gpt-oss-20b` with strict JSON-schema output (any OpenAI-compatible API via `LLM_BASE_URL`) |
| `LocalProvider` | `local` | Own machine: Ollama (`qwen3:4b` evaluated best in `docs/EVAL.md`) |
| `ClaudeProvider` | (Anthropic key set) | Written, not run (no key) |
| `FallbackProvider` | default / `fallback` | Always available; also answers whenever a model fails, times out or is rate-limited |

Few calls on a free tier: identical model inputs are answered from an in-memory cache (`answer-cache.ts`), a `429`
starts a cooldown for as long as the service asks, and the prompt keeps fixed text first so provider-side prompt
caching applies.

Added after evaluation rounds: the server does all date arithmetic (models return day counts), a note may produce at
most 5 actions, model output is capped in length, and a receipt proposal whose direction contradicts the note's words
("slipped" → expedite) is rejected. See `docs/EVAL.md`.

---

## 11. Frontend

| Page | Content |
|---|---|
| Orders | Search, filters (status, priority, exception type, date range), sort (promised, risk, oldest), pagination, bulk create |
| Catalog | SKU and location lists with create; detail pages with edit, stock per location, open receipts and (SKU) the timeline |
| Order detail | Header + transitions · lines (requested / allocated / backordered / location / promise + reason) · SKU timeline · planner actions · audit trail |
| Supply | Balances + time-phased ATP · receipts with receive / cancel / expedite · adjustments with reason |
| Exceptions | Queue with filters, acknowledge, actions, AI summary panel |
| AI assist | Note box → proposals with confidence and evidence → before/after preview → apply selected |

State: **RTK Query** for server data (cache tags invalidate after mutations), a small **UI slice** (filters, actor),
`useState` for form fields. Every page has loading, empty and error states. A 409 shows a "reload" prompt.

---

## 12. Testing

- **Engine unit tests** (no DB): the worked example · tie-breaker · last units · hard allocations untouched ·
  canceled receipt · delayed receipt · determinism (shuffle input → same output) · preferred location.
- **API tests** (real MySQL test DB, supertest): receive is idempotent · stale version → 409 · order edit triggers
  replan · cancel releases ATP · exception opens → acknowledged → auto-resolves · reproducibility (`/admin/replan` = stored plan).
- Added later: bulk create, catalog edits, the daily replan (D15), returns, AI validation and rate limit, the read cache.
  The README's "Tests" section lists them all.

---

## 13. Decisions

| # | Decision | Status |
|---|---|---|
| D1 | **Preemption.** Higher priority can take soft allocations; FULFILLING allocations are frozen. A displaced line gets a `PROMISE_SLIPPED` exception naming the cause. Locking orders and customer tiers are next steps. | ✅ Decided |
| D2 | **Preferred location is strict:** if set, the line ships only from there; the planner's "reassign" changes it. Rejected alternative: *soft* (try it first, fall back to others) — more engine branches and "reassign" would mean little. | ✅ Decided |
| D3 | **One location per line**, no automatic splitting (splitting is the planner's "split shipment"). With no preferred location: pick the location that covers the full qty earliest → else the one covering the most → else lowest location code. Always the same answer for the same data. | ✅ Decided |
| D4 | **Tie-breaker uses `created_at`**, as the brief says. Known alternative (in README): confirmation time, so a draft that sat for a week doesn't jump ahead of orders confirmed before it. | ✅ Decided |
| D5 | **Backordered line has no promised date.** Reason says "N units short". Lead time is stored and shown on the SKU page, but never turned into a date. Rejected: promising `today + lead time`, because that would be promising stock nobody has ordered. | ✅ Decided |
| D6 | **Ship complete + split shipment.** An order starts fulfilling only when every line is in stock. To avoid one missing line blocking everything, the planner can split: ready quantities ship now, the rest moves to a follow-up order (`SO-2020-S1`, `parent_order_id`) with the same priority and `created_at`, so it keeps its queue place. Rejected: (a) ship complete only, where one missing line blocks the order; (c) line-level statuses, which add more states and tests. | ✅ Decided |
| D7 | **Exceptions are stored** with a lifecycle (OPEN → ACKNOWLEDGED → RESOLVED, auto-resolved by replan), not computed on the fly. The brief asks for an exception lifecycle, and a planner's acknowledgement and note must be remembered. | ✅ Decided |
| D8 | **Receive full quantity only.** Partial receipts are a next step. | ✅ Decided |
| D9 | **Adjustments** are deltas with a required reason **and** the balance version, so a double click makes the second request fail with 409. | ✅ Decided |
| D10 | **Auth stub with two roles.** No real login. A `users` table (`id`, `name`, `role`: PLANNER \| SUPERVISOR) is seeded with 3–4 people. The UI has a "Acting as" dropdown; every request sends header `X-User-Id`. An `ActorGuard` rejects unknown users and attaches the user to the request; a `RolesGuard` + `@Roles('SUPERVISOR')` decorator protects sensitive endpoints. Audit rows store the user. A real system swaps only the guard for JWT login. | ✅ Decided |
| D11 | **Dates in UTC days.** Location timezones are not stored or used (next step). | ✅ Decided |
| D12 | **Cancel needs a reason; cancel from FULFILLING needs a supervisor.** Every cancel requires a reason code (CUSTOMER_REQUEST, STOCK_DAMAGED, ADDRESS_ISSUE, DUPLICATE_ORDER, OTHER) plus a note. Cancelling a FULFILLING order (goods already being packed) is allowed only for SUPERVISOR (D10). The hard allocations are released and the SKU replanned, so other orders can get that stock. | ✅ Decided |
| D13 | **Hosting.** Local: MySQL (own install or `docker-compose.yml`) + optional Ollama. Deployed: Aiven (MySQL) + Render (API) + Vercel (web) + Groq free tier (AI), all free plans, steps in `docs/DEPLOY.md`. Rejected: hosting on a home or office machine (uptime and security depend on one box) and paying for an API for a demo. Trade-offs accepted: Render's free plan sleeps when idle (a scheduled health check keeps it awake during the review window), and Groq's free tier caps requests per day (the rules answer when it does). | ✅ Decided |
| D14 | **Returns are supply, refunds are out of scope.** Only SHIPPED orders; never more than shipped (sum of earlier returns, checked inside the locked transaction); the order's `version` must match, so a double submit gets 409. RESTOCK goes through `PlanningService.run()` like a receipt: stock up, `RETURN` movement, replan, so returned units can clear a backorder in the same transaction. SCRAP records the return without stock. Rejected: (a) returns as a plain stock adjustment, which loses the link to the order and the "not more than shipped" rule; (b) refunds, because the system has no prices or payments: billing would act on a "return recorded" event. | ✅ Decided |
| D15 | **A new day replans everything (added 14 Dec, found on the deployed site).** Promises depend on "today", so a plan stored yesterday still promised in-stock lines for yesterday, `plan-check` reported mismatches, and the next write would have opened a false PROMISE_SLIPPED on every in-stock line. Now `DailyReplanService` replans each SKU (one transaction per SKU, in the background) shortly after startup and when the UTC date changes; a promise moving from a past day to today doesn't count as a slip; audit rows from it have no user ("System"). Rejected: computing promises at read time, which would make stored plans, exceptions and `plan-check` disagree with what the screen shows. | ✅ Decided |

---

## 14. Out of scope (README "next steps")
Order locking / customer tiers · partial receipts · timezone-aware promise dates · transfer orders between
warehouses · refunds (billing system; returns are in, D14) · real auth (JWT + roles) · AI shortage insights (feature 4) · AI customer messages (feature 2) ·
event-sourcing the whole plan.
