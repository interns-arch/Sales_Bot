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
