# Inventory Intelligence — Implementation Progress

Read this first when resuming. Plan: `IMPLEMENTATION_PLAN.md`.

## Next exact task

**All modules M1–M24 are built and switched off.** Next, in this order, only on the founder's word:
1. Apply migrations 022, then 023, on the live database by hand (founder's OK; `migrate up` is not run automatically).
2. Switch on INVENTORY_INTELLIGENCE_ENABLED, then the daily chain runs at 11:30; enter the policies the plan asks for (service level, lead time, order cover weeks …; Plan §9).
3. After a week of plans: INVENTORY_DASHBOARD_ENABLED, then INVENTORY_WHATSAPP_ENABLED.
4. INVENTORY_COST_CAPTURE_ENABLED to start keeping the portal cost from the bot's priced checks; the Super Admin enters landed %, holding/capital/obsolescence %, emergency %, minimum margin and the purchase budget on the money check.

## Status

| # | Module | Status | Files | Tests | Notes |
|---|---|---|---|---|---|
| 0 | Audit + plan | ✅ done (7 Dec) | docs/inventory-intelligence/IMPLEMENTATION_PLAN.md | — | data sources mapped with file refs |
| 6 | Schema (migration 022) | ✅ built, **not applied** (7 Dec) | migrations/022_inventory_intelligence(.down).sql | checked in PGlite: up ×2, constraints, down, up | 13 `inv_*` tables. Nothing applies it at boot. Live `_migrations` drift: apply 022 alone, by hand, only on the founder's OK |
| 1 | Part master / normalisation | ✅ built (7 Dec) | src/core/inventoryIntelligence/parts.js, config.js | `npm run test:inv-parts` (31 checks); repo SQL also run in PGlite | key = same as core/inquiries; ≥3 letters/digits (no digit rule: 19 real catalogue codes have none, e.g. MBULB, FLB HONDA); aliases only by a person/portal, chains resolved, loops refused; phrases stay in `bot_part_aliases` |
| 2 | Demand event collector + backfill | ✅ built (7 Dec), **off** | events.js, backfill.js; hooks in core/inquiries.record, core/enquirySession.close, core/orders.recordPlaced + cancel | `npm run test:inv-events` (40 checks); INSERT checked in PGlite | queue → `inv_demand_events`, idem keys, capped (5,000), retries then drops, never throws. Other confirm paths (portal queue, loss billing, advance) caught by `botOrderEvents` sweep (same keys) — to run nightly in M20. Backfill dry-run by default; `until` required. Agent enquiries with no account chosen were never in `bot_customer_events` |
| 3 | Enquiry → SO matcher | ✅ built (7 Dec), **off** | inventoryIntelligence/matcher.js; `match` step in orchestrator.js; history.js reads links; events.js keeps the customer's number on new order / answer events; GET /api/inventory/links + POST …/links/:id/decision; "to check" card on the Replenishment page; app rebuilt | `npm run test:inv-matcher` (20 checks, made-up customers); `test:inv-api` +3; PGlite: links written once, a confirmed link survives a rerun, history no longer counts a linked ask as lost | session (said "order") → score 1; else evidence score, below 0.7 to review; part number alone never links. No live-code change: the order id on session close (`order_id` method) is not needed for this |
| 4 | Inventory collector | ✅ built (7 Dec), **off** | inventory.js | `npm run test:inv-stock` (25 checks); 9,000-row run in PGlite (0.8 s, rerun idempotent); parser run read-only on the live 7 Dec file | daily file → `inv_stock_snapshots` (source stock_csv, per warehouse), duplicates summed, higher MRP kept + clash counted; a part absent from the file is NOT written as 0 (M10 decides); `reserved` always NULL; live `partStatus` for ≤50 parts → warehouse `ALL`, source portal_live; each daily run in `inv_runs`. Not scheduled yet (M20) |
| 5 | Purchase / supplier collector | ✅ built (7 Dec), **off** | purchases.js; 022 `inv_purchase_lines` reshaped (consignment, received/damaged/remaining qty, received_at_source) | `npm run test:inv-purchases` (21 checks); received-date logic over 4 simulated days in PGlite; live parse read-only | incoming shipments → one row per PO × consignment × part; receipt date = first day received qty seen > 0 ('observed'), already-received on first sight = 'before_tracking' (no date); partStatus POs (no PO no.) keyed 'date:<po_date>', shortlist ≤50; no cost stored. Needs a daily run (M20) |
| 7 | Demand history | ✅ built (7 Dec) | history.js; 022 `inv_demand_buckets` reshaped (so_qty, fulfilled NULL, lost_pending, demand…); INVENTORY_FORMULAS.md | `npm run test:inv-history` (33 checks); rebuild end to end in PGlite with M2's writer (rerun stable, stale rows removed) | demand = net SO qty + qualified lost (14-day window, same customer, repeats once); unconverted and pending never demand; no-customer asks not counted by default. Real engine caught a DELETE+INSERT-in-one-statement bug the fake could not |
| 8 | ABC / XYZ | ✅ built (7 Dec) | classify.js; 022 `inv_part_classes` added | `npm run test:inv-classify` (21 checks, hand-worked numbers); events → history → classify end to end in PGlite | pattern by Syntetos–Boylan (ADI 1.32 / CV² 0.49), XYZ by CV of the whole series (0.5 / 1.0), ABC on demand × latest MRP (80/95 %); unpriced and insufficient never guessed; series starts when capture began |
| 9 | Forecasting | ✅ built (7 Dec) | forecast/methods.js, select.js, index.js; 022 `inv_forecasts.rmse` | `npm run test:inv-forecast` (29 checks: hand-worked values, no-peeking for every method, choice rules); events → history → classify → forecast end to end in PGlite | MA / SES / damped Holt / Croston / SBA / TSB by pattern; lowest WAPE on the last ⌊n/3⌋ (4–13) weeks, MAE if those weeks had no demand; < 8 weeks → mean floor, low. Series now end at the last complete week (M8 too) |
| 10 | Inventory position | ✅ built (7 Dec) | position.js | `npm run test:inv-position` (20 checks); `load` against real tables in PGlite fed by M4/M5 writers | on hand from the latest complete file (policy warehouses), absent → 0 only if the file is ≥ 50 % of the previous one, else unknown; live total only as cross-check or when no file; incoming = remaining qty with ETA, overdue flagged; reserved NULL + warning. Nothing stored |
| 11 | Lead time | ✅ built (7 Dec) | leadTime.js, policies.js (shared policy reader) | `npm run test:inv-leadtime` (19 checks); `load` against real tables in PGlite | policy `lead_days` first; else observed transit (≥3: part → supplier → all), else ETA estimate (low), else unknown. Transit only unless `order_to_dispatch_days` policy is entered — every result says what it covers. Tracking-day lines excluded |
| 12 | Safety stock | ✅ built (7 Dec) | safetyStock.js | `npm run test:inv-safetystock` (39 checks, hand-worked numbers) | normal z × √(P·σd² + d²·σL²) for X/Y; bootstrap quantile (2,000 draws, fixed seed per part) for Z with ≥ 8 weeks; P = lead + review; no service level / lead time → no SS, never a built-in level |
| 13 | ROP + stockout date | ✅ built (7 Dec) | reorder.js | `npm run test:inv-reorder` (25 checks, hand-worked dates; M10 → M12 → M13 together) | ROP = d × P + SS; reorder when position ≤ ROP; stockout day walks on hand + incoming by ETA (overdue / no-ETA lines left out of the date, kept in the position); order-by = stockout − lead, late flagged. Nothing stored |
| 14 | Target stock | ✅ built (7 Dec) | targetStock.js | `npm run test:inv-target` (18 checks, hand-worked; M10 → M13 → M14 together) | S = ROP + d × `order_cover_weeks` (none → S = ROP, said so); `min_stock` floor, `max_cover_weeks` cap never below ROP; raw qty = ⌈S − position⌉ when M13 says reorder. No EOQ (no approved costs) |
| 15 | Purchase quantity | ✅ built (7 Dec) | purchaseQty.js | `npm run test:inv-purchaseqty` (24 checks, hand-worked; M14 → M15 together) | raw → MOQ → whole packs (policies `moq`, `pack_size`); `do_not_reorder` → 0; heavy round-up flagged over `max_round_up_share`; per-supplier totals. No prices / budget; advice only |
| 16 | Stock health | ✅ built (7 Dec) | stockHealth.js | `npm run test:inv-health` (19 checks, hand-worked) | one status per part: unknown / out / short / dead / reorder / excess / ok, with the reason; dead and excess only with `dead_weeks` / `excess_weeks` entered; pcs only, no rupee value yet |
| 17 | Supplier scorecard | ✅ built (7 Dec), measured only | suppliers.js | `npm run test:inv-suppliers` (17 checks, hand-worked); `load` against real tables in PGlite | per supplier: on-time share, ETA bias, transit mean/sd, overdue lines/pcs, damaged share; ranked plainly (on time → transit → damage) only with `min_supplier_lines` entered. No price / quality / overall score — no data |
| 18 | Profit optimiser | ✅ built (7 Dec), **off** | migration 023 (inv_part_costs, inv_profit); costs.js (hook in dealerPortal.commercialAnalyze, no extra call); profit.js; `profit` step after recommend; events.js keeps the sold rate on bot orders; GET /api/inventory/profit, GET/POST …/money-settings (Super Admin only); money check card; app rebuilt | `npm run test:inv-profit` (hand-worked numbers, made-up parts); PGlite with 022+023: same figures, inv_runs counts only | cost = portal base_price (founder 7 Dec), a cost a person enters wins; sell price = average rate sold on bot orders. Missing settings add nothing and are named; no cost → not_costed, never estimated |
| 19 | Recommendation engine | ✅ built (7 Dec) | recommend.js | `npm run test:inv-recommend` (20 checks, hand-worked); `run` end to end in PGlite (classify + forecast runs, buckets, stock, incoming, policies → 3 rows, numbers match) | chain M12→M16 per part, one action: order (urgent when out/short, chase overdue) / hold / reduce / watch / insufficient_data / none, with every number, reason, warning and input run id in `inv_recommendations`. Advice only |
| 20 | Orchestrator | ✅ built (7 Dec), **off** | orchestrator.js; 9-line hook in core/scheduler.js (only when the switch is on) | `npm run test:inv-orchestrator` (18 checks, fakes); whole chain twice in PGlite (7 steps ok, then weekly steps skipped, re-sweep wrote no duplicates, order qty matches hand maths) | stock → incoming → sweep → history → classify / forecast (weekly) → recommend; failed step blocks what needs it, skipped doesn't; one `daily` run row; needs 022 applied; one at a time; INVENTORY_DAILY_TIME (11:30) |
| 21 | API + dashboard | ✅ built (7 Dec), **off** | console/inventoryRoutes.js (+1 mount line in console/server.js); web/src/pages/Replenishment.jsx (+ tab in Dashboard.jsx); app rebuilt | `npm run test:inv-api` (22 checks: switch, sign-in, Super Admin, decision checks, plain errors); page checked in the browser on a local preview (made-up TEST parts in PGlite through the real chain): list, filters, working, a changed-qty decision saved | read for signed-in admins; accept / change / reject Super Admin only → inv_decisions; behind INVENTORY_DASHBOARD_ENABLED |
| 22 | PDFs (guide + report) | ✅ built (7 Dec), **off** | inventoryIntelligence/reports.js; 2 routes in console/inventoryRoutes.js; 2 buttons on the Replenishment page; app rebuilt | `npm run test:inv-reports` (14 checks, made-up TEST rows: sections, supplier groups, no money words, footer on every page, empty plan, guide one page); `test:inv-api` +3 (PDF download, switch off → 404); sample PDFs looked at | plan PDF = latest stored run; guide = one page; staff only, on request only, behind INVENTORY_DASHBOARD_ENABLED |
| 23 | Staff WhatsApp tools | ✅ built (7 Dec), **off** | inventoryIntelligence/tools.js + planRead.js (plan reading moved out of console/inventoryRoutes.js, now shared); 1 line in src/index.js; INVENTORY_WHATSAPP_ENABLED in inventoryIntelligence/config.js | `npm run test:inv-tools` (24 checks, fake database and sends: switches, admins only, DM only, exact commands, PDFs, part text, alias, plain errors, read only); `test:inv-api` still passes after the move | admins only; STOCK PLAN / STOCK GUIDE / REORDER <part> / STOCK HELP; read only |
| 24 | Evaluation | ✅ built (7 Dec), **off** | inventoryIntelligence/evaluate.js; `evaluate` step in orchestrator.js; GET /api/inventory/evaluation; "How the plan did" card on the Replenishment page; section at the end of the plan PDF; app rebuilt | `npm run test:inv-evaluate` (23 checks, hand-worked numbers); `test:inv-orchestrator` (new step, blocked when history fails); `test:inv-api` +1; PGlite with made-up TEST parts (settled pairs written once, second run writes none, stockouts warned / missed, short file skipped, whole chain ok); card checked in the browser preview | forecast vs sold (settled stored, newer shown), stockouts warned / missed, decisions and later stockouts; measured only |

## Blockers / open questions

See Plan §9. Biggest: no goods-receipt data (lead time can't be measured), no reserved-stock field, no MOQ/pack/landed cost, and the cost basis needs a decision.

## Log

- 7 Dec 2026 — M18 built (money check). Cost is kept only from priced checks the bot already makes: every priced portal call adds an enquiry row on the portal, so no calls are made just to learn costs. Parts nobody asked about have no cost until one is entered. Money stays out of inv_runs, the staff PDF and the WhatsApp tools.
- 7 Dec 2026 — M3 built (enquiry → order links). Found while building: enquiries are keyed by the number and bot orders by the account, so history's own "same customer ordered" check missed those orders and counted the ask as lost AND the order as sold; links fix it. Card not seen in the browser (the preview has no links to check).
- 7 Dec 2026 — M24 built (how the plan did). The PGlite run caught "written 0" (PGlite counts inserted rows as affectedRows, pg as rowCount; both read now). The sample PDF caught an M22 gap: an empty plan had no staff-only footer; fixed.
- 7 Dec 2026 — M23 built (staff WhatsApp tools, read only). Not tried on a real WhatsApp line: needs 022 applied and the switches on.
- 7 Dec 2026 — M22 built (plan PDF + staff guide PDF). Looking at the sample caught a blank last page (the footer written below the margin started a page) and part number and name run together; both fixed before commit.
- 7 Dec 2026 — M21 built (API + Replenishment page). The preview caught an M19 bug: a part missing from the stock file (out of stock) got no position and showed "not enough data"; recommend.run now loads positions for every forecast part. Fixed before commit.

- 7 Dec 2026 — M20 built (orchestrator.js). core/scheduler.js gains one block that schedules the chain only when INVENTORY_INTELLIGENCE_ENABLED is on at start-up (it is off on EC2). Not deployed.

- 7 Dec 2026 — M19 built (recommend.js). A part with stock but no reorder point (no service level entered) says insufficient_data, not none. M18 skipped: no cost basis.

- 7 Dec 2026 — M17 built as a measured scorecard (suppliers.js). Price and quality scores wait for data (Plan §9); min_supplier_lines still to be entered.

- 7 Dec 2026 — M16 built (stockHealth.js). dead_weeks / excess_weeks still to be entered.

- 7 Dec 2026 — M15 built (purchaseQty.js). MOQ and pack sizes still to be entered (Plan §9); until then the raw quantity is kept and said so.

- 7 Dec 2026 — M14 built (targetStock.js). Needs policies order_cover_weeks / min_stock / max_cover_weeks entered; until then S = ROP.

- 7 Dec 2026 — M13 built (reorder.js). Pure; no table.

- 7 Dec 2026 — M12 built (safetyStock.js). Service levels and review period still to be entered (Plan §9 q5); until then every part says "no service level entered".

- 7 Dec 2026 — M11 built (leadTime.js) with a shared policy reader (policies.js: highest version, part → supplier → brand → class → global, no built-in numbers).

- 7 Dec 2026 — M10 built (position.js). Read-only; no table. Open: warehouses (Plan §9 q6), reserved stock (q3).

- 7 Dec 2026 — M9 built (forecast/). A test showed the current unfinished week was read as a zero week; M8 and M9 now end at the last complete week. 022 gains `inv_forecasts.rmse` (still not applied anywhere).

- 7 Dec 2026 — M8 built (classify.js). New table `inv_part_classes` in 022 (still not applied anywhere). ABC uses MRP until a cost basis is approved (Plan §9 q4).

- 7 Dec 2026 — M7 built (history.js + INVENTORY_FORMULAS.md). No fulfilment source, so the bucket table now says what it holds: net SO qty, fulfilled NULL. Rebuild first written as DELETE+INSERT in one statement; PGlite showed Postgres can't free keys that way → upsert + stale delete. 022 still not applied anywhere.

- 7 Dec 2026 — M5 built (purchases.js). Found: incoming shipments carry per-part items with received/damaged/remaining qty (Plan §2, §9 q1–2 updated). Live 7 Dec (read-only): 21 shipments → 135 lines, 110 parts, 13 suppliers, 3,086 pcs to come, 111 lines already received (no date). partStatus POs have no PO number (voucher_no null). 022 changed before being applied anywhere.

- 7 Dec 2026 — M4 built (inventory.js). Live file profile (read-only): 8,924 rows, one warehouse (BIJWASAN WAREHOUSE), qty > 0 only, 3 parts listed twice (1 with two MRPs), 19 codes without digits → M1 digit rule removed. Parsed result: 8,921 parts, 151,360 pcs. Not scheduled, not deployed.

- 7 Dec 2026 — M2 built: events.js (builders, queue, writer), backfill.js (bot_customer_events before `until`, bot orders, portal order list minus the bot's own), 4 one-line hooks behind INVENTORY_DEMAND_CAPTURE_ENABLED (off). Existing tests that load the hooked files give the same results as on HEAD (6 already failing there: bhupendra-fixes, escalation, group-bugs, list-first, long-list, part-aliases). Not deployed.

- 7 Dec 2026 — M6 + M1 built. Migration 022 (13 tables) written and checked in an in-memory Postgres (PGlite, scratch only); not applied anywhere. `parts.js` (key, display, alias resolve/check, merge, repo with injected query) and `config.js` (3 switches, all off; sub-switches need the master). Flags listed in `.env.example`. Nothing wired into live code; nothing deployed.

- 7 Dec 2026 — Phase 0 audit done (Part Trend, enquiries, orders, portal stock, purchases, Odoo, PDF, Postgres, auth, scheduler, flags, tests). Plan written. No code changed.
