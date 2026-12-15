# AutoFlow Inventory Intelligence — Implementation Plan (Phase 0)

Status: **Phase 0 complete — audit and plan only. No application code written yet.**
Date: 7 Dec 2026. Live build at time of audit: `e14c05e`.

This plan is based on reading the code, not on the brief's description. Every "current" fact below has a file reference.
Where the brief assumes data that does not exist, this plan says so and proposes an adapter instead of inventing it.

---

## 1. Current implementation (what exists today)

### 1.1 Part Trend tab

| Piece | Where |
|---|---|
| React page | `web/src/pages/PartTrend.jsx` (rendered from `web/src/pages/Dashboard.jsx:385`, tab entry `:612`) |
| API | `GET /api/part-trend` (`src/console/server.js:411`), `POST /api/part-trend/pdf` (`:421`) — admin login (`guard`), cached 10 min per `from` |
| Engine | `src/core/monthTrend.js` `build()` (`:101`) |
| Monthly PDF to WhatsApp | `monthTrend.send()` (`:250`), scheduled `scheduler.js:82`, time `MONTHLY_TREND_TIME` (default 20:00, last day of month) |

**Exact minimum-stock formula** (`monthTrend.js:150-161`):

```
monthly demand(m) = max(pieces enquired in m, pieces ordered in m)
current month     × (days in month ÷ day of month)   unless today is the last day   ("pacing")
minStock          = ceil( average of months with demand > 0, current month always included )
trend             = current vs average of earlier months with demand:
                    ≥125% Up · ≤75% Down · else Steady · no earlier demand → New
```

Parts with minStock 0 are dropped. Sort: number of customers, then this month's demand, then minStock.
Not-in-stock count = enquiries with outcome `na` or `partial` (`monthTrend.js:128`).

**Weaknesses this project fixes**

1. `max(enquired, ordered)` treats the two as alternatives. They overlap (an enquiry that became an order) and they also differ (an enquiry that never converted). Neither the overlap nor the difference is measured.
2. It averages only the months *with* demand. That overstates demand for intermittent parts: one 50-piece month in three gives minStock 50, not about 17.
3. There is no lead time, no current stock, no incoming stock and no service level. "Minimum stock" is really one month of demand.
4. It covers 3 months by default and at most 24.

### 1.2 Demand data sources

| Source | What it holds | Retention | Notes |
|---|---|---|---|
| `state.json` → `inquiries` (`src/core/inquiries.js:29-58`) | one row per part enquiry: `id`, `key`, `partNo`, `qty`, `customer` (phone), `chatId`, `outcome` (available/partial/na/unknown), `available`, `forCustomer`, `at` | **90 days, at most 5,000 rows** | The source Part Trend uses. Written from customerBot and `agent/tools/commerce.js:149`. |
| Postgres `bot_customer_events` type `part_enquiry` (`inquiries.js:64`, `behavior/events.js:116`) | same enquiry: phone, chatId, partNo, item, qty, outcome | no delete found (read window 365 days) | **Best long-history enquiry source.** Falls back to `behavior-events.jsonl` if the DB is down. |
| chatState `enquiry.session` (`src/core/enquirySession.js`) | per-chat enquiry lines with `state` open/ordered/declined/dropped, `answeredAt`, buyerId | 7 days | The only place that records "this enquiry became an order", but **with no order id**. |

### 1.3 Sales-order data sources

| Source | What it holds | Notes |
|---|---|---|
| Dealer Portal `ordersList` (`dealerPortal.js:2740`, `GET /orders/?order_status=all`) | `order_id`, `parent_order_id`, `status`, `order_date`, customer name, `lines[]` part/qty, internal-transfer and inter-branch flags | **Source of truth for SOs**, including orders punched directly on the portal. Part Trend reads 6,000. No buyer id is used today. |
| `state.json` → `orders` (`src/core/orders.js`) | bot drafts and confirmed orders: lines, `soNumber`, `placed[]`, `cancelledAt`, `portalCustomer.buyerId` | Closed orders move to Postgres `bot_orders_archive` after 30 days (`orderArchive.js`). |
| Postgres `bot_order_map` (`orderMap.js:25`) | bot order id ↔ portal order id ↔ odoo SO ↔ account, chat, punched_at | Joins bot orders to portal orders. |
| Delivery stage | portal fields `tracker_status`, `invoice_no`, `dispatched_at`, `do_status` (`customerLookup.js:185-203`); signed bill `podFor` | Gives fulfilled vs open, per order. |

### 1.4 Enquiry → order link

Only a partial link exists. When a customer says yes, `agent/tools/enquiry.js:53-81` puts the session lines in the cart, and `enquirySession.close()` marks the lines `ordered`. **No order id or SO number is stored**, and the session expires after 7 days. The `inquiries` rows and orders share only `chatId` and phone.

### 1.5 Inventory data

| Source | Gives | Limits |
|---|---|---|
| `commercialAnalyze` / `analyze` (`dealerPortal.js:3174`, `:3292`) | per requested part: home-branch available qty, other-branch qty, MRP, customer rate, `tat_days` per allocation, and `allocations[].base_price` (**our purchase cost**; code comment `:3171`) | **Per-part only**; `commercialAnalyze` needs a customer `account_id`; concurrency capped (2–4) with a 502 brake. Not usable to sweep the whole catalogue. |
| `partStatus(part)` (`:2932`, `GET /masterpurchase/part-status/{part}`) | `stock.bal_qty`, `purchase_orders[].{po_qty, po_date}`, `sales_orders[].{so_qty, so_date}` | one part per call |
| `incomingShipments()` (`:2940`) | incoming POs: `po_no`, `supplier`, `item_count`, `status`, `eta` | header level (item count), **no part lines seen in the code** |
| `shortages()` (`:2925`, `GET /out-of-stock/`) | part, requested, available, shortfall, customer, created_at | the portal's own lost-demand list |
| Daily warehouse stock CSV (`src/core/stockLists.js`) | **every part with qty > 0**: part_no, part_name, quantity, mrp, brand, warehouse | one warehouse (Bijwasan), files only, deleted daily, marked "not evidence" for live stock |

**Not found anywhere:** reserved stock, blocked/damaged stock, stock movements, historical stock snapshots.

### 1.6 Purchase and supplier data

- **Odoo** (`src/integrations/odoo.js`) is used only for customers, customer invoices and receivables. **No `purchase.order`, `stock.picking` or product models are called.**
- **Portal**: PO quantity and date per part (`partStatus`), incoming shipments with supplier and ETA, `tat_days` per allocation, `etaMapping(part)` (an ETA, not a measured lead time), and `base_price` (purchase cost) inside analyze responses.
- **ProcureHub** (30414) is not called by AutoFlow; the code forbids it (`etaInquiry.js:4`). `docs/api/README.md:520-530` describes a `procureHub.js` that does not exist (stale).
- **Not found:** goods-receipt dates, received quantities, partial receipts, landed cost, MOQ, pack size, supplier payment terms, returns to supplier.

### 1.7 Platform facts

| Topic | Finding |
|---|---|
| PDF | `src/core/pdf.js`, pdfkit 0.15, Helvetica only (writes "Rs." — no ₹ glyph), helpers `table()`, `heading()`, `toBuffer()`. No logo asset in pdf.js. |
| Postgres | `src/core/kb/db.js`: lazy pool, `query()` never throws, `tx()`. Migrations `migrations/NNN_name.sql` + `.down.sql`, runner `scripts/migrate.js` with `_migrations` table. 001–021 exist. **Known inconsistency:** live `_migrations` records only 001–004; later tables were made by runtime DDL. `bot_llm_calls` and `bot_order_map` exist only as runtime DDL. |
| Auth | password-only: `DASHBOARD_KEY` = admin, `SUPER_ADMIN_KEY` = super; `requireSuper` middleware; frontend hides super tabs unless `data.superAdmin`. No per-user accounts. |
| Scheduling | `scheduler.js` `schedule(hhmm, fn, name)` on node-cron; dashboard-timed reports on a 30 s tick; the only run record is `state.json.reportSent`. No DB job table. |
| Flags | `bool()` helper and `=== 'true'` / `!== 'false'` patterns in `src/config.js`; module flags read env directly. |
| Tests | 180 plain `node scripts/test-*.js` scripts with a hand-rolled `check()`; no aggregate `npm test`, no CI. DB tests use `db._setPoolForTests`. |

---

## 2. Data source mapping (brief's inputs → reality)

| Brief input | Status | Source / plan |
|---|---|---|
| Customer enquiries | ✅ verified | `bot_customer_events` (long), `inquiries` (90 d) |
| Enquiry quantities | ✅ verified | same; qty is "pieces asked" (may be a default 1 when unstated — `enquirySession.qtyKnown`) |
| Quotes / customer responses | ⚠️ partial | enquiry session `state` (7 days only) — start capturing as events |
| Confirmed SOs | ✅ verified | portal `ordersList` |
| Cancelled orders | ✅ verified | portal `status`, bot `cancelledAt` |
| Fulfilled quantities | ⚠️ partial | portal delivery stage per order, **not per line**; invoice qty unknown |
| Out-of-stock enquiries | ✅ verified | enquiry `outcome` na/partial; portal `shortages()` |
| Physical stock | ⚠️ partial | daily CSV (one warehouse, qty > 0 only); per-part live calls |
| Reserved / blocked stock | ❌ unavailable | adapter; treated as unknown, not zero |
| Incoming supply | ✅ verified (7 Dec) | `incomingShipments` items per part: dispatched / received / damaged / remaining qty, status; header: PO, consignment, supplier, ETA. `partStatus.purchase_orders`: qty + date, no PO number |
| Stock history | ❌ unavailable | **start snapshots from the daily CSV** on day 1 |
| PO number, supplier, qty, date | ⚠️ partial | `partStatus` (qty + date), `incomingShipments` (po_no, supplier) |
| Purchase price | ⚠️ partial | `base_price` in analyze responses (confidential) |
| Landed cost, MOQ, pack size, payment terms | ❌ unavailable | policy table, entered by staff; never guessed |
| Actual receipt date / received qty | ⚠️ partial (7 Dec) | received qty per part ✅ (incoming items); **no receipt date** → recorded as the day received qty is first seen above 0 (daily sync). Dispatch→receipt measurable from switch-on; PO→receipt still not (PO date can't be joined) |
| Supplier performance | ❌ unavailable | derived only once receipts exist |

**Consequence:** Phases 1–3 (demand, forecasting, inventory position, ROP, target, purchase quantity) can be built on real data.
Supplier ranking (Module 17) and parts of the profit optimiser (Module 18) can only run on data staff enter, until a receipts source is found.
Lead time starts from `etaMapping` / `tat_days` / a policy default, **labelled "estimated", never "actual"**, with low confidence.

---

## 3. Proposed architecture

One new folder, no new services:

```
src/core/inventoryIntelligence/
  config.js            flags, policies (read from env + inventory_policies table)
  parts.js             M1  canonical part key, aliases (reuses bot_part_aliases), brand
  events.js            M2  demand-event writer (async queue → Postgres), idempotency
  backfill.js          M2  one-off import from bot_customer_events + portal ordersList
  matcher.js           M3  enquiry ↔ SO linking with evidence scores
  inventory.js         M4  snapshots from daily CSV + on-demand partStatus
  purchases.js         M5  portal PO / incoming adapter; receipts adapter (empty until a source exists)
  history.js           M7  monthly/weekly demand buckets per part
  classify.js          M8  ABC / XYZ
  forecast/            M9  methods.js (MA, SES, damped Holt, Croston, SBA, TSB), select.js (walk-forward), index.js (run)
  position.js          M10
  leadTime.js          M11
  safetyStock.js       M12
  reorder.js           M13–M14 (ROP, target, stockout date)
  purchaseQty.js       M15
  health.js            M16
  suppliers.js         M17 (runs only on entered/derived evidence)
  profit.js            M18
  recommend.js         M19
  orchestrator.js      M20 (one nightly job + one inventory-sync job, persistent run rows)
  api.js               M21 Express routes mounted from server.js
  pdf/guide.js, pdf/report.js   M22
  tools.js             M23 staff tools (read-only)
  evaluate.js          M24
```

**Pure functions for all maths** (M7–M16, M18): inputs in, numbers out, no I/O. These can be tested without a database.
I/O is only in collectors, the orchestrator and the API.

**Hooks into live code** are limited to one fire-and-forget call each, behind `INVENTORY_DEMAND_CAPTURE_ENABLED`:
- `inquiries.recordMany` (enquiry made),
- `enquirySession.close` (enquiry answered: ordered/declined),
- order confirm in `orders.js` (SO punched, with the bot order id and portal SO),
- order cancel.

Each hook pushes onto an in-memory queue drained by a timer into Postgres; a failure never reaches the WhatsApp path.
The portal side (orders punched outside the bot) comes from the nightly `ordersList` pull, not from hooks.

---

## 4. Module dependencies and order

```
M6 schema ─┬─ M1 parts ─┬─ M2 events ── M3 matcher ── M7 history ── M8 classify ── M9 forecast ─┐
           │            ├─ M4 inventory ──────────────────────────── M10 position ──────────────┤
           │            └─ M5 purchases ── M11 lead time ───────────────────────────────────────┤
           │                                                    M12 SS ─ M13 ROP ─ M14 target ─ M15 qty ─ M16 health
           │                                                    M17 suppliers ─ M18 profit ─ M19 recommend ─ M20 orchestrator
           └─ M21 API ─ dashboard ─ M22 PDFs ─ M23 staff tools ─ M24 evaluation
```

The schema (M6) goes first in practice because M1–M5 write to it. The brief lists it sixth; the content is the same.

---

## 5. Database design (migration `022_inventory_intelligence.sql`, not run against production)

All tables are prefixed `inv_`. Key points (full DDL in `DATABASE_SCHEMA.md` when M6 is built):

| Table | Purpose | Key constraints |
|---|---|---|
| `inv_parts` | canonical part key, display no., name, brand, first/last seen | PK `part_key` |
| `inv_part_aliases` | alias → part_key (from `bot_part_aliases` + learned) | unique alias |
| `inv_demand_events` | immutable events: `event_type` (enquiry, enquiry_answered, so_confirmed, so_cancelled, so_fulfilled, stockout), source, source_id, part_key, customer_ref, qty, warehouse, occurred_at, recorded_at | **unique `idem_key`**; index (part_key, occurred_at) |
| `inv_demand_links` | enquiry event ↔ SO event, `linked_qty`, `method` (session / order-id / evidence-score), `score`, `status` (auto / review / confirmed / rejected) | unique (enquiry_id, so_id) |
| `inv_demand_buckets` | per part per week: enquired, net SO qty, cancelled, fulfilled (NULL: no source), qualified lost, lost pending, unconverted, demand | PK (part_key, week) — rebuilt, not appended |
| `inv_stock_snapshots` | per part per warehouse per day: on_hand, source, captured_at | PK (part_key, warehouse, day) |
| `inv_purchase_lines` | PO no., supplier, part, qty, po_date, eta, source, received_at/qty (nullable) | unique (source, po_no, part_key) |
| `inv_policies` | versioned policy rows (service level by class, review period, MOQ/pack/cost per part or brand) | PK (scope, key, version) |
| `inv_runs` | each job run: kind, started, finished, status, counts, error, input hash | — |
| `inv_part_classes` | per run per part: ABC, XYZ, pattern + ADI, CV², CV, MRP, value | append-only, unique (run, part) |
| `inv_forecasts` | per run per part: method, params, forecast, MAE/WAPE/bias, coverage, version | append-only |
| `inv_recommendations` | per run per part: every number in §19 of the brief + reasons + warnings + inputs JSON | append-only, FK run |
| `inv_decisions` | human decision on a recommendation: accepted/rejected/modified, qty, reason, who | append-only |
| `inv_evaluations` | forecast vs actual per part per period | append-only |

`inv_demand_history` from the brief becomes `inv_demand_buckets` (derived, rebuildable).
`inv_movements` and `inv_supplier_performance` are deferred: no movement source exists, and supplier performance is a query over `inv_purchase_lines` once receipts exist.

Migration safety: the live `_migrations` table is out of step (only 001–004 recorded). Before 022 is applied, `migrate:status` must be reconciled, or 022 is applied alone by hand. This needs the founder's go-ahead; it is not part of any deploy.

---

## 6. API contracts (draft; admin login; cost fields super-admin only)

| Method | Path | Returns |
|---|---|---|
| GET | `/api/inventory/summary` | overview cards; freshness of each source |
| GET | `/api/inventory/parts?filters…` | latest run's recommendation rows (paged) |
| GET | `/api/inventory/parts/:part` | detail: history, forecast vs actual, position, SS/ROP/target workings, recommendation history |
| GET | `/api/inventory/guide.pdf` | methodology guide (all dashboard users) |
| POST | `/api/inventory/report.pdf` | procurement report from saved rows (super admin) |
| POST | `/api/inventory/decisions` | record accept/reject/modify (super admin) |
| GET | `/api/inventory/runs` | job history |

The existing `/api/part-trend` stays unchanged until the new tab replaces its view.

---

## 7. Algorithm design (summary; formulas in `INVENTORY_FORMULAS.md`)

- **Demand basis** = net confirmed SO qty + qualified lost demand, by week (fulfilment per line has no source; see `INVENTORY_FORMULAS.md` M7). Unconverted enquiries are a separate pipeline figure, never added to history.
  - *Qualified lost demand*: an enquiry with outcome `na`/`partial` that was **not** followed by an SO for the same customer and part within N days (policy, default 14), capped at the shortfall.
- **Matching (M3)**, in order of evidence: (1) enquiry session closed `ordered` → the order that the same chat confirmed next (exact); (2) same customer + part, SO within window, qty ≤ enquiry qty (scored); (3) otherwise unmatched. Scores below a threshold go to review; same part number alone never links.
- **XYZ** on weekly demand: share of zero weeks and CV² (Syntetos–Boylan cut-offs 1.32 / 0.49, configurable). **ABC** on 12-month consumption value at MRP, until a cost basis is approved (cost is confidential).
- **Forecast**: candidates MA(3/6), SES, Holt, Croston, SBA, TSB; selection by walk-forward WAPE/MAE on the last k periods; fewer than 8 weeks of history → "insufficient", with a floor forecast and low confidence.
- **Safety stock**: normal formula for X/Y parts; for Z parts the empirical lead-time-demand quantile via bootstrap of weekly demand (fixed seed, reproducible).
- **ROP / target / qty / health**: as in the brief; incoming stock counts only if its ETA is before the projected stockout date.

---

## 8. Dashboard changes

The Part Trend page becomes "Inventory Intelligence & Replenishment" with two views: **Demand** (today's Part Trend table and filters, unchanged) and **Replenishment** (new table, cards, detail panel).
The tab is shown only when `INVENTORY_DASHBOARD_ENABLED` is on. Purchase cost, purchase value and supplier columns render only for super admin.

---

## 9. Missing information (needs the founder or another team)

1. **Goods receipts**: incoming shipments give received qty per part (found 7 Dec) but no receipt date. Is there a GRN endpoint with the date? Until then the date is observed daily (to the day).
2. **Incoming PO lines**: ✅ answered 7 Dec — `incomingShipments` carries `items` per part. Open: can `partStatus` POs (voucher_no null) be tied to a PO number, so PO date → receipt can be measured?
3. **Reserved stock**: does the portal reserve stock against confirmed-but-undispatched SOs? Is the CSV quantity before or after reservations?
4. **Purchase cost basis**: may `base_price` be stored in AutoFlow's database (super admin only)? Or should ABC use MRP? — *Answered 7 Dec (founder): yes, kept from the portal answer, Super Admin only, a staff-entered cost overrides; sell price = average actual rate. ABC stays on MRP.*
5. **Policies**: target service level per class, review period (weekly?), budget limit, holding-cost rate. Needed before purchase quantities are shown.
6. **Warehouses**: Bijwasan only, or more?
7. **MOQ / pack size / supplier terms**: who will enter them, and where?

---

## 10. Risks and assumptions

- **Short enquiry history in state.json (90 days)**; the Postgres events table should hold longer history. To verify on the live DB before backfill (read-only count).
- **Portal load**: no per-part stock sweep. Nightly position uses the daily CSV; live `partStatus` only for the shortlist (parts near reorder), with the existing concurrency limits.
- **Migration drift** (above).
- **No per-user auth**: "who decided" can only be "admin" or "super admin" unless staff are asked to type a name.
- **Cost confidentiality**: costs never leave super-admin routes; staff tools never show cost or margin; customer paths never import this module.
- **Context limits**: this is a multi-session project; `IMPLEMENTATION_PROGRESS.md` holds the next exact task.

Assumptions (to confirm): weeks Monday–Sunday IST; quantities in pieces; one SKU = one canonical part key (normalised upper-case alphanumerics, as the rest of AutoFlow does).
