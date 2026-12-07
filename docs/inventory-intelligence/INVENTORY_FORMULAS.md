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

**Input**: each part's weekly `demand` (M7), zeros filled, over the last 52 weeks — or from the week capture began, if later (weeks before that are unknown, not zero). MRP = the part's latest `inv_stock_snapshots.mrp`.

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
