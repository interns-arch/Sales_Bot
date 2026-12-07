# Inventory Intelligence — Implementation Progress

Read this first when resuming. Plan: `IMPLEMENTATION_PLAN.md`.

## Next exact task

**M4 — inventory collector**: `inventory.js` writing a daily `inv_stock_snapshots` row per part from the daily stock CSV (core/stockLists), `reserved` left NULL; on-demand `partStatus` only for a shortlist. Then M5 (purchase lines adapter).
Before any of M2 runs live: founder's OK to apply 022 by hand, then switch capture on, then run the backfill dry-run with `until` = the switch-on time.

## Status

| # | Module | Status | Files | Tests | Notes |
|---|---|---|---|---|---|
| 0 | Audit + plan | ✅ done (7 Dec) | docs/inventory-intelligence/IMPLEMENTATION_PLAN.md | — | data sources mapped with file refs |
| 6 | Schema (migration 022) | ✅ built, **not applied** (7 Dec) | migrations/022_inventory_intelligence(.down).sql | checked in PGlite: up ×2, constraints, down, up | 13 `inv_*` tables. Nothing applies it at boot. Live `_migrations` drift: apply 022 alone, by hand, only on the founder's OK |
| 1 | Part master / normalisation | ✅ built (7 Dec) | src/core/inventoryIntelligence/parts.js, config.js | `npm run test:inv-parts` (32 checks); repo SQL also run in PGlite | key = same as core/inquiries; needs a digit and ≥3 chars; aliases only by a person/portal, chains resolved, loops refused; phrases stay in `bot_part_aliases` |
| 2 | Demand event collector + backfill | ✅ built (7 Dec), **off** | events.js, backfill.js; hooks in core/inquiries.record, core/enquirySession.close, core/orders.recordPlaced + cancel | `npm run test:inv-events` (40 checks); INSERT checked in PGlite | queue → `inv_demand_events`, idem keys, capped (5,000), retries then drops, never throws. Other confirm paths (portal queue, loss billing, advance) caught by `botOrderEvents` sweep (same keys) — to run nightly in M20. Backfill dry-run by default; `until` required. Agent enquiries with no account chosen were never in `bot_customer_events` |
| 3 | Enquiry → SO matcher | ⏳ | — | — | needs order id stored on the enquiry session close (small change in live code) |
| 4 | Inventory collector | ⏳ | — | — | daily CSV snapshots from day 1; reserved stock unavailable |
| 5 | Purchase / supplier collector | ⏳ | — | — | adapter only; receipts source unknown |
| 7 | Demand history | ⏳ | — | — | |
| 8 | ABC / XYZ | ⏳ | — | — | |
| 9 | Forecasting | ⏳ | — | — | |
| 10 | Inventory position | ⏳ | — | — | |
| 11 | Lead time | ⏳ | — | — | estimated until receipts exist |
| 12 | Safety stock | ⏳ | — | — | |
| 13 | ROP + stockout date | ⏳ | — | — | |
| 14 | Target stock | ⏳ | — | — | |
| 15 | Purchase quantity | ⏳ | — | — | MOQ / pack from policy table |
| 16 | Stock health | ⏳ | — | — | |
| 17 | Supplier ranking | ⏳ | — | — | blocked on supplier evidence |
| 18 | Profit optimiser | ⏳ | — | — | blocked on cost basis + policies |
| 19 | Recommendation engine | ⏳ | — | — | |
| 20 | Orchestrator | ⏳ | — | — | |
| 21 | API + dashboard | ⏳ | — | — | |
| 22 | PDFs (guide + report) | ⏳ | — | — | |
| 23 | Staff WhatsApp tools | ⏳ | — | — | |
| 24 | Evaluation | ⏳ | — | — | |

## Blockers / open questions

See Plan §9. Biggest: no goods-receipt data (lead time can't be measured), no reserved-stock field, no MOQ/pack/landed cost, and the cost basis needs a decision.

## Log

- 7 Dec 2026 — M2 built: events.js (builders, queue, writer), backfill.js (bot_customer_events before `until`, bot orders, portal order list minus the bot's own), 4 one-line hooks behind INVENTORY_DEMAND_CAPTURE_ENABLED (off). Existing tests that load the hooked files give the same results as on HEAD (6 already failing there: bhupendra-fixes, escalation, group-bugs, list-first, long-list, part-aliases). Not deployed.

- 7 Dec 2026 — M6 + M1 built. Migration 022 (13 tables) written and checked in an in-memory Postgres (PGlite, scratch only); not applied anywhere. `parts.js` (key, display, alias resolve/check, merge, repo with injected query) and `config.js` (3 switches, all off; sub-switches need the master). Flags listed in `.env.example`. Nothing wired into live code; nothing deployed.

- 7 Dec 2026 — Phase 0 audit done (Part Trend, enquiries, orders, portal stock, purchases, Odoo, PDF, Postgres, auth, scheduler, flags, tests). Plan written. No code changed.
