# Inventory Intelligence — Formulas

Every number the engine shows is computed by code from stored rows, never by the language model. Each section names the file that implements it and the test that pins it.

## M7 — Weekly demand (`src/core/inventoryIntelligence/history.js`, `npm run test:inv-history`)

**Week**: Monday 00:00 to Sunday 23:59, India time (`weekOf`).

**Per part, per week:**

| Field | Rule |
|---|---|
| `enquired` | sum of enquiry qty asked that week (every ask, repeats included) |
| `so_qty` | Σ over sales orders confirmed that week of max(0, confirmed qty − cancelled qty). A cancellation is taken off the **confirm** week, never booked in the cancel week. |
| `cancelled` | Σ min(cancelled, confirmed), by confirm week |
| `fulfilled` | NULL — no per-line fulfilment source exists yet |
| `qualified_lost` | see below; only once the window has passed |
| `lost_pending` | same rule, window not yet passed — **not** demand |
| `unconverted` | asked while in stock, not ordered in the window — pipeline, **not** demand |
| `demand` | `so_qty + qualified_lost` — the series classification and forecasting use |

**Qualified lost demand** (window W = 14 days, policy `windowDays`):

1. Group a customer's enquiries for one part: an ask within W of the group's first ask joins it. The group counts once, in the week of its first ask.
2. Shortfall S = the largest of: qty (outcome `na`), or qty − available (outcome `partial`). Available-at-ask A = the largest in-stock qty offered.
3. Ordered O = net SO qty for the **same customer and part** confirmed between the first ask and first ask + W.
4. Lost = max(0, S − max(0, O − A)) — what they bought beyond what was in stock came out of the shortfall.
5. Lost = 0 if an M3 link ties an enquiry in the group to an order.
6. No customer on the ask (an agent's enquiry with no account): it cannot be checked, so by default it is **not** counted (reported as `lostNoCustomer`); policy `lostNeedsCustomer=false` counts it.

**Never counted as demand:** unconverted asks, pending asks, outcome `unknown`, a cancel with no confirm (reported as `orphanCancels`).

**Rebuild**: `rebuild({ from, to })` reads events from the start of `from`'s week to `to` + W, and replaces that week range in one statement (upsert + delete of rows no longer produced). Each rebuild is an `inv_runs` row (`demand_history`) with its counts.

## M8 — ABC / XYZ / demand pattern (`src/core/inventoryIntelligence/classify.js`, `npm run test:inv-classify`)

**Input**: each part's weekly `demand` (M7), zeros filled, over the last 52 **complete** weeks (the current week is still filling and would read as a dip) — or from the week capture began, if later (weeks before that are unknown, not zero). MRP = the part's latest `inv_stock_snapshots.mrp`.

**Too little history**: fewer than 8 weeks, or fewer than 2 weeks with demand → `insufficient` (pattern and XYZ). No demand at all → `none`.

**Demand pattern** (Syntetos–Boylan; picks forecasting candidates in M9):
- ADI = weeks ÷ weeks with demand
- CV² = (population sd ÷ mean)² of the **non-zero** weeks
- smooth: ADI < 1.32 and CV² < 0.49 · erratic: ADI < 1.32, CV² ≥ 0.49 · intermittent: ADI ≥ 1.32, CV² < 0.49 · lumpy: both ≥. A value equal to a cut-off falls in the upper class.

**XYZ** (variability; M12 uses it for safety stock — Z by bootstrap):
- CV = population sd ÷ mean of the **whole** series, zeros included
- X: CV < 0.5 · Y: 0.5 ≤ CV < 1.0 · Z: CV ≥ 1.0

**ABC** (value; on MRP until a cost basis is approved — purchase cost is confidential):
- value = demand over the period × MRP; parts ranked by value, ties by part key
- A part is A if the cumulative share of the parts **before** it is < 80 %, B if < 95 %, else C (so the part crossing 80 % is A, and the top part is always A)
- no known MRP → `unpriced` (left out of the ranking, never guessed) · no demand → `N`

All cut-offs are policy values (`classify.POLICY`). Each run stores one `inv_part_classes` row per part with the numbers behind its class.

## M9 — Forecast per week (`src/core/inventoryIntelligence/forecast/`, `npm run test:inv-forecast`)

**Input**: the same weekly series as M8 (complete weeks, from capture start, ≤ 52) and the part's M8 pattern.

**Methods** (`methods.js`; fitted[t] uses weeks before t only; never negative):
- MA(n): mean of the last n weeks (n = 3, 6, 12)
- SES(α): level ← α·y + (1−α)·level; starts at week 0; forecast = level
- Holt, damped: forecast = level + φ·trend; level ← α·y + (1−α)(level + φ·trend); trend ← β(level − previous level) + (1−β)·φ·trend; φ = 0.9; trend starts at week1 − week0
- Croston(α): only in weeks with demand — size z ← z + α(y − z), interval p ← p + α(q − p), q = weeks since the last demand; first demand sets z = y, p = weeks from the start; forecast = z / p
- SBA: Croston × (1 − α/2)
- TSB(α, β): every week d ← d + β(1[y>0] − d); in weeks with demand z ← z + α(y − z); first demand sets z = y, d = 1 / (weeks to it); forecast = d·z (falls when a part stops selling)

**Candidates by pattern** (`select.js`):
- smooth: MA3, MA6, SES α 0.1/0.2/0.3/0.5, Holt α 0.2/0.3 (β 0.1)
- erratic: MA3, MA6, MA12, SES α 0.1/0.2/0.3
- intermittent, lumpy: MA6, Croston α 0.1/0.2, SBA α 0.1/0.2, TSB (α, β) = (0.1, 0.05), (0.1, 0.1), (0.2, 0.2)

**Choice**: test weeks k = ⌊n/3⌋, kept between 4 and 13 — the last k weeks. Each candidate's one-step forecasts there give MAE = mean |f − y|, RMSE = √mean (f − y)², bias = mean (f − y), WAPE = Σ|f − y| ÷ Σy. Lowest WAPE wins; if the test weeks had no demand, lowest MAE; a tie goes to the candidate listed first (simpler). The method and its constant are picked on the same weeks, so the score is a little optimistic; M24 measures the real error later.

**Not enough to test**: fewer than 8 weeks, or pattern `insufficient` → `mean_floor` = total ÷ weeks, confidence low. No demand → `none`, 0.

**Confidence**: high if ≥ 26 weeks and WAPE < 0.3; medium if ≥ 13 weeks and WAPE < 0.6; otherwise low (always low when WAPE can't be computed).

**Stored** (`inv_forecasts`, one row per part per run): method, per_week, MAE, WAPE, bias, RMSE (M12 uses it), weeks, confidence; `params` holds the constants, test-week count, pattern and every candidate tried with its score.

## M10 — Inventory position (`src/core/inventoryIntelligence/position.js`, `npm run test:inv-position`)

**position = on hand + incoming − reserved (known only)**. Computed when needed; nothing stored.

**On hand** — the latest daily warehouse file (`stock_csv`) on or before today, policy warehouses only (default `BIJWASAN WAREHOUSE`; Plan §9 q6 open):
- part in the file → sum of its rows in those warehouses (basis `file`)
- part not in the file → 0 (basis `absent_from_file`), because the file lists only stock above 0 — **only if** the file has at least 50 % of the previous file's rows; a shorter file → `unknown` (position NULL), never a made-up 0
- no file at all → the latest live portal total (all warehouses together), basis `live_only`, with a warning
- a live reading on or after the file's day that differs from it → shown as a warning; the file stays the basis
- file older than 2 days → warning with its age

**Incoming** — portal incoming-shipment lines (M5) with remaining qty > 0, each with its ETA; past its ETA and not received → `overdue`, still counted, with a warning; no ETA → counted, with a warning. Part-status PO lines have no outstanding qty and are not counted. `incomingBy(pos, day)` = remaining qty with ETA ≤ day (M13 counts only what lands before the stockout).

**Reserved** — no source (Plan §9 q3): NULL, nothing taken off, always said in a warning. Unallocated customer orders: no source either.

Supplier names are not part of the position.

## M11 — Lead time (`src/core/inventoryIntelligence/leadTime.js`, `policies.js`, `npm run test:inv-leadtime`)

**What can be measured**: a shipment line's first-seen day (the daily sync sees it when the supplier dispatches) and the day its received qty first goes above 0 (M5). That is **dispatch → receipt** (transit). Order → dispatch cannot be measured (PO dates don't join to shipments). Every result says which span it `covers`.

**Samples**: per incoming line, days = received day (observed) − first-seen day, both India dates; and, separately, ETA − first-seen day. Lines first seen on the first day of tracking are left out (they were already on the way). Lines received before tracking (`before_tracking`) have no date and are not used.

**Order of preference** (first that applies):
1. **Policy** `lead_days` (part → supplier → brand → class → global; number or `{mean, sd}`) — basis `policy`, covers order → receipt, confidence medium. No sd given → variation not counted, warning.
2. **Observed** transit with ≥ 3 samples — the part's own, else its supplier's (supplier = the one on its latest shipment line), else all suppliers. Mean and sample sd (n − 1). Confidence medium at ≥ 5 samples on part/supplier level, otherwise low.
3. **Estimated from ETAs** (≥ 3 samples, same levels) — basis `estimated_eta`, low, warning.
4. Nothing → basis `unknown`, no number (M13 then cannot set a reorder point).

For 2 and 3, a policy `order_to_dispatch_days` (same scopes) is **added** to the mean and the result covers order → receipt; without it the result covers transit only and says so.

**Policies** (`inv_policies`): the highest version of a (scope, key) is in force; scopes `part:<KEY>`, `supplier:<NAME>`, `brand:<BRAND>`, `class:<A|AX…>` (AX falls back to A), `global`; most specific wins. There are no built-in numbers.

## M12 — Safety stock (`src/core/inventoryIntelligence/safetyStock.js`, `npm run test:inv-safetystock`)

**Protection interval** P = L + R, in weeks. L = lead time mean from M11 (days ÷ 7). R = policy `review_days` ÷ 7; none entered → R = 0 (continuous review), warning.

**Service level** = policy `service_level` (part → supplier → brand → class `AX`/`A` → global), a fraction strictly between 0.5 and 1. None entered or out of range → **no safety stock**, warning. z = inverse normal of the service level (Acklam; 0.95 → 1.6449, 0.98 → 2.0537).

**X / Y parts (and Z parts with < 8 weeks) — normal formula**:
SS = z × √(P·σd² + d²·σL²)
- d = forecast per week (M9); σd = the forecast's one-step RMSE (M9). No RMSE → sample sd of the weekly series, warning; < 2 weeks → no SS.
- σL = lead-time sd (M11) in weeks; unknown → 0, warning (only demand variation counted).
- Example: z 1.6449, d 10, σd 4, L 2 wk, σL 1 wk → 1.6449 × √(2·16 + 100·1) = **18.90**.

**Z parts with ≥ 8 weeks — bootstrap**: 2,000 draws; each draws a protection time (N(P, σL), floored at 0, when σL is known, else P), then adds that many past weeks picked at random with replacement (a part-week counts its fraction). SS = the service-level quantile of the totals (nearest rank) − d × P, floored at 0. Seed fixed per part (FNV-1a of the part key ⊕ 20261207): the same input always gives the same SS.

**No SS** when: no service level, lead time unknown, or no measure of spread. **SS = 0** when there is no demand at all (`no_demand`). SS is never negative. Every result carries its inputs (z, P, L, σL, d, σd and its basis) and its warnings.

## M13 — Reorder point and stockout date (`src/core/inventoryIntelligence/reorder.js`, `npm run test:inv-reorder`)

**Reorder point**: ROP = d × P + SS — d = forecast per week (M9), P = lead + review in weeks and SS from M12. No SS → no ROP, said so.

**Reorder now** when position (M10: on hand + all incoming, overdue lines included) ≤ ROP. `gap` = ROP − position (> 0: that far below). Stock unknown → no call.

**Stockout date**: start with on hand today, use d ÷ 7 a day, add each incoming line on its ETA in ETA order. A line lands only if stock is still above 0 the day before its ETA; a line landing the day stock reaches 0 is too late. Lines past their ETA or without one are **not** counted for the date (said so) — they still count in the position. Stockout day = last arrival day (or today) + ⌊stock ÷ daily demand⌋.
- Example: 10 on hand, 1 a day, 5 arriving 10 Dec (3 days) → 7 left + 5 = 12 → 12 more days → **22 Dec**.
- No forecast demand → no stockout date. `days_of_cover` = on hand ÷ daily demand (incoming not counted).

**Order-by date** = stockout date − lead time (days, rounded up). Past → `late`: an order placed today arrives after the stockout, said so. Lead time unknown → no order-by date. A lead time covering transit only (M11, no `order_to_dispatch_days` policy) is said to make this date possibly too late.

Nothing is stored here; M19 turns these into recommendations.

## M14 — Target stock (`src/core/inventoryIntelligence/targetStock.js`, `npm run test:inv-target`)

**Order-up-to level**: S = ROP + d × cover, where cover = policy `order_cover_weeks` (weeks of demand one order carries beyond the reorder point). No cover entered → cover 0, S = ROP (the order only brings stock back to the reorder point; with a review period that is the usual periodic order-up-to), said so.
- `min_stock` policy (pcs always kept) raises S to at least that.
- `max_cover_weeks` policy caps S at d × that many weeks, never below the ROP; ignored when d = 0.
- Policies use the usual scope order (part → supplier → brand → class → global); a value that is not a number ≥ 0 is ignored, said so.
- Example: ROP 19, d 7, cover 2 → S = 19 + 14 = **33**.

**Raw quantity** (before MOQ / pack / budget, M15): qty_if_now = ⌈S − position⌉, never below 0. `raw_qty` = that when M13 says reorder, otherwise 0. `over_target` = position − S (> 0: stock above target, for M16).
- Example: position 15, S 33 → order **18**.

No ROP → no target. Stock unknown → target only, no quantity. No economic order quantity: holding and ordering costs are not approved (Plan §9 q4).

## M15 — Purchase quantity (`src/core/inventoryIntelligence/purchaseQty.js`, `npm run test:inv-purchaseqty`)

From M14's raw quantity, in this order:
1. policy `do_not_reorder` true → **0**, flagged (discontinued / blocked).
2. raw 0 → 0 (MOQ is not applied to nothing).
3. q = max(raw, `moq`).
4. q = ⌈q ÷ `pack_size`⌉ × `pack_size` (a whole number ≥ 1).
- Example: raw 18, MOQ 25, pack 10 → 25 → **30**.

Policies use the usual scope order (part → supplier → brand → class → global); a value of the wrong kind is ignored, said so. No MOQ / pack entered → raw kept, said so.

**Shown with it**: rounded_by = q − raw; round_share = rounded_by ÷ raw; adds_weeks = q ÷ d; cover_after_weeks = (position + q) ÷ d. Over policy `max_round_up_share` → flag `heavy_round_up` (look before ordering). d = 0 (order only from `min_stock`) → flag `no_forecast_demand`.

`bySupplier` totals lines, pcs and flagged lines per supplier (unknown supplier named as such). No prices or budget: purchase cost is not approved (Plan §9 q4). Advice only — nothing drafts or places a purchase order.

## M16 — Stock health (`src/core/inventoryIntelligence/stockHealth.js`, `npm run test:inv-health`)

One status per part, the first that applies:

| Status | When |
|---|---|
| `unknown` | stock unknown (M10); or stock known, no forecast, and not dead |
| `out` | nothing on hand and the part has demand: forecast > 0, or demand within the last `dead_weeks` (any demand if no `dead_weeks`) |
| `short` | M13 `late`: an order placed now lands after the stockout date |
| `dead` | stock on hand and no demand in the last `dead_weeks` (policy) weeks; needs at least that many weeks of history |
| `reorder` | position ≤ ROP (M13) |
| `excess` | position > target (M14) + d × `excess_weeks` (policy) |
| `ok` | none of the above |

Shown with it: weeks_of_cover = position ÷ d; over_target_pcs = position − target (≥ 0); excess_pcs = position − (target + d × excess_weeks); last_demand_week and weeks_since_demand (M7 series, ending at the last complete week); the reason in words.
- Example: target 33, d 7, excess_weeks 4 → limit 61; position 70 → **excess 9**; position 50 → ok, 17 over target.

No `dead_weeks` entered → no part is dead; no `excess_weeks` → no part is excess (pcs over target still shown); both said so. `summary` counts parts and on-hand pcs per status. Pcs only — rupee value waits for an approved cost basis (Plan §9 q4).

## M17 — Supplier scorecard (`src/core/inventoryIntelligence/suppliers.js`, `npm run test:inv-suppliers`)

Measured only, from incoming-shipment lines (M5), per supplier (names trimmed and upper-cased):

| Measure | How |
|---|---|
| lines, parts, pcs | count, distinct parts, sum of dispatched qty |
| on-time share | lines received (observed date) on or before their ETA ÷ observed lines with an ETA |
| ETA bias | mean of received day − ETA (+ = later than promised) |
| transit | first seen → received, mean and sample sd — the same samples as M11 (tracking-start lines left out) |
| overdue | lines with qty still to come and ETA before today; their pcs |
| damaged share | damaged pcs ÷ dispatched pcs |
| received before tracking | lines already received when first seen (no date, not in the above) |

Example: ACME received 3 lines vs ETA −2, 0, +4 days → on time 2 / 3 = **0.67**, bias **+0.67** days; transit 8, 10, 14 → mean **10.67**, sd **3.06**.

**Ranking** — plain, stated order: higher on-time share, then shorter mean transit, then lower damaged share, then name. Only suppliers with at least policy `min_supplier_lines` on-time checks are ranked; none entered → nothing ranked, said so. Lines without a supplier name are shown apart, never ranked.

No price, quality or overall score: there is no cost or quality data and any weighting would be made up (Plan §9). Supplier names are internal — staff screens only, never customers.

## M19 — Recommendations (`src/core/inventoryIntelligence/recommend.js`, `npm run test:inv-recommend`)

Per part: M12 safety stock → M13 ROP / stockout → M14 target → M15 quantity → M16 health, then one action:

| Action | When |
|---|---|
| `insufficient_data` | health unknown; or health ok but no reorder point (service level, lead time or forecast missing) |
| `order` | health out / short / reorder and M15 qty > 0 — `urgent` when out or short; overdue shipment lines add "chase N lines, X pcs" |
| `hold` | out / short / reorder but nothing to order: do_not_reorder, already at target, or no qty — the reason says which |
| `reduce` | health dead or excess: stop buying, review clearing stock |
| `watch` | ok, but the order-by date falls within the next review period (`review_days`; none → never) |
| `none` | ok |

Example (SS 14.80, ROP 28.80, target 42.80, pack 10): position 15 → **order 30**; 3 on hand, nothing coming → stockout before an order can land → **urgent order 40**.

**Confidence** = the lowest of forecast confidence, lead-time confidence, and low when stock is unknown.

**Stored** (`run`): one `inv_recommendations` row per part under an `inv_runs` row (kind `recommend`): action, rec_qty, numbers (every figure: d, on hand, incoming, position, SS and method, ROP, target, raw and final qty with steps, cover, stockout, order-by, health, lead days, flags, urgent), reasons, warnings, inputs (forecast and class run ids, lead basis, stock basis and file day, supplier, its on-time share and rank). Reads the latest ok classify and forecast runs. Sorted for display: urgent orders, orders, hold, watch, reduce, insufficient, none; earlier stockout first.

Advice only: nothing is ordered, drafted or sent, and nothing here reaches a customer. A person's decision goes in `inv_decisions` (M21 / M23).

## M20 — Daily chain (`src/core/inventoryIntelligence/orchestrator.js`, `npm run test:inv-orchestrator`)

No new numbers — the order things run in, and what stops what:

| Step | Module | Runs | Needs |
|---|---|---|---|
| stock | M4 snapshot of today's warehouse file | daily | — |
| incoming | M5 incoming shipments | daily | — |
| sweep | M2 bot orders of the last 30 days → events (same idem keys as the hooks: no double count) | daily | — |
| history | M7 rebuild the last 8 weeks (from the first event, up to 52 weeks, the first time) | daily | — |
| classify | M8 | weekly: last ok run 6+ days old | history |
| forecast | M9 | after classify runs, else weekly | history, classify |
| recommend | M19 | daily | history, classify, forecast |

A **failed** step marks the steps that need it `blocked`. A **skipped** step (switched off, no file today, not due) blocks nothing — later steps use the last good data, and their warnings say how old it is (e.g. M10's stale-file warning). One `inv_runs` row of kind `daily` keeps every step's status, timing and counts; status `ok`, `partial` (some failed or blocked) or `failed`; the error names the step.

Runs only with INVENTORY_INTELLIGENCE_ENABLED on, only when the `inv_` tables exist (022 applied), one at a time. Scheduled by core/scheduler.js at `INVENTORY_DAILY_TIME` (default 11:30, after the 10:30 stock mail) — and only scheduled when the switch is on at start-up.

## M21 — Dashboard (`src/console/inventoryRoutes.js`, `web/src/pages/Replenishment.jsx`, `npm run test:inv-api`)

No new numbers: it shows M19's rows as they were stored. Dashboard → Records → **Replenishment**.

- Rows sorted: urgent orders, orders, hold, watch, reduce, not enough data, nothing to do; earlier stockout first. Filter by advice, search by part number, name or brand.
- A row opens to its working: demand, on hand, incoming, position, safety stock (and method), reorder point, target, needed, lead time, cover, runs out, order by, the quantity steps (raw → MOQ → pack), the reasons, the warnings, and what it was worked out from (forecast method, class, lead-time basis, stock file day, supplier and its on-time share).
- **Decisions** (Super Admin only) go to `inv_decisions`: accept (the recommended qty), change quantity (new qty + reason required), reject (reason required); who and when kept. Nothing is ordered.

API (signed-in dashboard, INVENTORY_DASHBOARD_ENABLED): `GET /api/inventory/status | recommendations | part/:key | health | suppliers`, `POST /api/inventory/recommendations/:id/decision`. Switch off → 404 "switched off"; no database → 503; tables missing → 503 "not set up yet"; any other error → 500 "could not read" (logged, no SQL in the answer).

## M22 — PDFs (`src/core/inventoryIntelligence/reports.js`, `npm run test:inv-reports`)

No new numbers: the plan PDF prints M19's latest stored rows, the same as the Replenishment page.

- **Stock plan PDF** (`GET /api/inventory/plan.pdf`, page button "Plan PDF"): A4 landscape. Counts line, then Urgent (order now), Orders grouped by supplier (supplier = the one on the part's latest incoming shipment, with its measured on-time share; "Supplier not known" last), Hold / watch, Reduce (dead / excess), Not enough data (what is missing). "Nothing to do" parts are counted, not listed. No prices, costs or margins.
- **Staff guide PDF** (`GET /api/inventory/guide.pdf`, page button "How to read it"): one page; each advice, each number, how to decide, which settings change the plan.
- Every page: "Advice only - nothing here is an order. Staff only: supplier names are internal; never share with customers." and page x of y. Built on request for a signed-in admin; never sent anywhere by itself.
- Built-in PDF fonts only: arrows, ≤, ≥, dashes and × are written as ->, <=, >=, - and x; other characters outside the font are dropped.

## M23 — Staff WhatsApp tools (`src/core/inventoryIntelligence/tools.js`, `planRead.js`, `npm run test:inv-tools`)

No new numbers: the same stored plan as the page and the PDF (`planRead.js` is now shared by the API and these tools).

Admins (ADMIN_NUMBERS), one-to-one chat with any bot line, behind INVENTORY_INTELLIGENCE_ENABLED + INVENTORY_WHATSAPP_ENABLED:

| Message | Answer |
|---|---|
| `STOCK PLAN` | the latest plan as the M22 PDF; caption "Stock plan of <day>: N urgent, M to order. Advice only." |
| `STOCK GUIDE` | the one-page staff guide PDF |
| `REORDER <part no>` | one part in a few lines: advice (and qty, URGENT), on hand, coming, reorder at, target, runs out, order by, supplier and on-time share, why, check, a decision already taken. An alias finds its part. |
| `STOCK HELP` | the commands |

- Read only: nothing is ordered or decided on WhatsApp; decisions stay on the Replenishment page.
- Exact shapes only ("stock plan bhejo" is not taken). Anyone not an admin, a group, or a switch off: not taken, and the message goes on to the bot as before.
- Problems are answered in plain words (not available / not set up yet / could not read); the detail goes to the log only.
- Attached in `src/index.js` next to `core/admin`; customer paths never load it.

## M24 — How the plan did (`src/core/inventoryIntelligence/evaluate.js`, `npm run test:inv-evaluate`)

Measured checks only; nothing here changes the advice.

**Forecast vs sold.** A forecast (M9) speaks for the weeks from the week it was made until the part's next forecast (two in one week: the later one). Each complete, built week is one pair: forecast `per_week` vs that week's `demand` bucket (no bucket = sold 0).

- MAE = Σ|f − a| / part-weeks; WAPE = Σ|f − a| / Σa; bias = Σ(f − a) / Σa (above 0 = forecast too high). WAPE and bias are empty when nothing sold.
- **Settled** weeks are older than the daily history rebuild (orchestrator `historyWeeks`, 8: the current week and the 7 before it). Only settled pairs are written to `inv_evaluations` (append-only, `ON CONFLICT DO NOTHING`), so a stored row never goes stale. Newer complete weeks are worked out when asked and shown as "may still change".
- Worked example (test): forecasts 10/wk then 6/wk against sold 8, 12, 6, 3, plus 4/wk against 0, 2, 0, 0 → Σ|f − a| = 21, Σa = 31, Σf = 48 → MAE 2.625, WAPE 67.7 %, bias +54.8 %.

**Stockouts warned of.** A stockout starts on a day with a complete warehouse file (M10 rule: at least `minFileShare` of the file before; short files are skipped, never read as 0) where the part has 0 in the policy warehouses, after a complete day with stock (or on the first day looked at). Its verdict comes from the part's latest advice made BEFORE that day (a plan made the same day already saw the 0): order or watch → **warned**; hold, reduce or nothing to do → **missed**; not enough data, or no advice → **no advice**.

**Decisions.** Accepted / quantity changed / rejected, each with how many parts ran out on a later day: a count to look at, not a verdict on the person.

Window: the last 8 complete weeks by default (`?weeks=1..52` on the API). The daily chain runs `evaluate` after `recommend` (needs `history`); it only writes settled pairs. Shown in a "How the plan did" card on the Replenishment page (`GET /api/inventory/evaluation`) and at the end of the plan PDF (left out, not an error, when it cannot be read).

## M3 — Enquiry → order links (`src/core/inventoryIntelligence/matcher.js`, `npm run test:inv-matcher`)

Ties an enquiry to the order that came of it, with the evidence, in `inv_demand_links`. History (M7) counts a linked enquiry (status auto or confirmed) as ordered, so it is never also counted as lost demand.

**Who is who.** Enquiries are keyed by the customer's number (`ph:91…`), bot orders by the portal account (`acct:…`) when one was chosen. They are tied only by what the events say: an order or an answered enquiry that has both (M2 now keeps `attrs.phone_ref` on new order and answer events; older answers give the number from the chat they came in). A number tied to more than one account is ambiguous. **The same part number alone never links**: an ask with no customer is not linked.

**Methods**
- `session`: the customer said "order" on the enquiry (enquiry_answered, outcome ordered). The first order of that part by the same customer at or after the answer, within the window (14 days, history's), is the one; their asks for the part in the window before the answer link to it. Score 1, auto.
- `evidence`: otherwise, the first order of the part by the same customer after the ask, within the window. Score = who × when × qty:
  - who: 1 same key, 0.9 tied through their number, 0.6 ambiguous;
  - when: 1 − 0.5 × days / 14 (0.5 … 1);
  - qty: 1 when ordered ≤ asked (or no qty asked), else asked ÷ ordered, at least 0.5.
  - Score ≥ 0.7 → auto; below → review (a person decides on the Replenishment page: "Same order" / "Not related", Super Admin).
  - Worked: same account, ordered 3 of 4 asked, 2 days later → 1 × 0.9286 × 1 = 0.9286 auto. Through their number, 7 days → 0.9 × 0.75 = 0.675 review.
- `order_id`: kept for an exact enquiry → order id; nothing records one yet.

`linked_qty` = the smaller of asked and ordered (ordered when no qty was asked). A fully cancelled order links nothing. Links are only added (`ON CONFLICT DO NOTHING`), so a person's confirmed / rejected is never overwritten. A rejected link stops counting, but history's own rule (same customer key, order in the window) still applies.

Daily chain: `match` runs after `sweep` and before `history`, over the last 8 weeks (all events the first time).

## M18 — Money check (`src/core/inventoryIntelligence/profit.js`, `costs.js`, `npm run test:inv-profit`)

Super Admin only. Advisory; nothing is bought.

- **Unit cost**: part-scope policy `unit_cost` (entered) wins; else the newest portal `base_price` for the part (qty-weighted over allocations, highest when no qty). None → `not_costed`, never estimated.
- **Sell price**: Σ(rate × qty) / Σqty over bot orders (`so_confirmed`, attrs `rate`, `rate_qty`), optionally the last `sell_price_weeks`. None → `no_price`.
- landed = cost × (1 + landed_cost_pct/100); order_value = landed × qty
- margin_pct = (price − landed) / price × 100; contribution = (price − landed) × qty
- cover_weeks = qty / d_per_week; carrying = order_value/2 × (holding + capital + obsolescence)% × cover_weeks/52
- net = contribution − carrying; emergency_extra (urgent lines only) = order_value × emergency_cost_pct/100 — what buying late would add
- Flags: loss (price < landed), low_margin (< min_margin_pct), net_negative, no_cost, no_price. Every setting not entered counts as 0 and is named in warnings.
- **Budget** (`purchase_budget`): urgent lines first, then by net / order_value; first fit → `in_budget`, else `over_budget`. No budget → `no_budget`.
- Settings resolve part → supplier → brand → class (AX → A) → global; no built-in values.
