# Order Promising & Inventory Control Tower

A planning tool for a small distribution business. Stock sits in warehouses, more is inbound, and customers place orders.
For every order line the system decides **where** it ships from, **how much** is covered, **how much is short**, and
**when** it can ship, with a reason. Lines in trouble go to an exceptions queue. Every change is audited.

- **Backend:** NestJS 10, Prisma 6, MySQL 8
- **Frontend:** React 18, TypeScript, Redux Toolkit + RTK Query, Vite
- **Design and decisions:** [`docs/DESIGN.md`](docs/DESIGN.md) · ERD: [`docs/diagrams/erd.md`](docs/diagrams/erd.md)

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

- **Allocation engine** (`api/src/planning/engine/engine.ts`) is a pure function: same input, same output, no DB or clock.
  Lines are served by priority, then order creation time, then order number, then line number.
- **Concurrency:**
  - per-SKU row locks
  - a `version` column for stale edits (409)
  - idempotent receive (conditional `UPDATE … WHERE status IN (PLANNED, IN_TRANSIT)`)
  - `GET /api/v1/admin/plan-check` compares the stored plan with a fresh engine run
- **Exceptions:**
  - types: late promise, backorder, supply risk, high-priority short, promise slipped (with its cause)
  - lifecycle: OPEN → ACKNOWLEDGED → RESOLVED, where RESOLVED is set by the replan
- **Auth:** stub (D10). The UI picks a user ("Acting as") and sends `X-User-Id`; two roles, PLANNER and SUPERVISOR.

### AI features

1. **Planner note → actions.** Free text such as "R-101 slipped to the 22nd, move SO-2003 to BLR" becomes proposed actions.
2. **Explain an exception.** What happened, the current plan, and recommended actions.

Both follow the same steps:
- The AI only proposes.
- The server checks each proposal against the database and previews it with the engine (a dry run, nothing saved).
- The planner applies the ones they want, through the same services the buttons use.
- Audit rows link to the logged AI interaction.

Without `ANTHROPIC_API_KEY`, a rule-based reader is used, so everything runs without a key.

## Run locally

Needs Node 20+ and MySQL 8.

```bash
# API
cd api
cp .env.example .env          # set DATABASE_URL
npm install
npx prisma migrate deploy
npm run seed                  # demo data (wipes the database)
npm run start:dev             # http://localhost:3000/api/v1/health

# Web (second terminal)
cd web
cp .env.example .env
npm install
npm run dev                   # http://localhost:5173
```

Pick a user in **Acting as** (top right). Meera is the supervisor.

## Tests

```bash
cd api
npm test            # engine + AI rule reader unit tests (no database)
npm run test:e2e    # API tests against a real MySQL test DB (control_tower_test)
```

The API tests cover:
- double-click and parallel receive
- parallel confirms that must not oversell
- stale versions → 409
- the exception lifecycle
- preemption by priority
- cancel and split
- the AI propose / apply / audit flow

## Known limits and next steps

- Partial receipts, warehouse time zones, transfer orders and real login (JWT) are not built (DESIGN.md §14).
- The orders list sorts by risk in memory. That's fine for hundreds of orders; at scale, risk would be stored and sorted in SQL.
- The rule-based note reader understands short, direct notes only.

## How I built this

I wrote the design and the decisions first (`docs/DESIGN.md`, §13 lists each decision and the alternative I rejected),
then the schema and the engine with its tests, then the API, the UI and the AI features.
I used Claude Code as a pair programmer for much of the implementation. I reviewed the code, ran and extended the tests,
and checked every flow in the browser.
