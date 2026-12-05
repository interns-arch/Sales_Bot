# Loss billing and discount approval APIs — for the Dealer Portal team

When someone raises a **loss billing request** or a **discount rule** on the Dealer Portal, the portal calls one of these APIs. The bot sends the request to Prateek Sir on WhatsApp. When he replies OK or NO, the bot approves or rejects it on the portal with the Super Admin login. It then checks the portal shows the new status, and tells the person who raised it.

Make one call each time a request is **created** (and again if a request is changed and needs a fresh approval).

## Address and key

Both use the same key as the order status API.

```
POST http://52.66.83.8:3011/api/portal/loss-approval
POST http://52.66.83.8:3011/api/portal/discount-approval
Content-Type: application/json
x-api-key: <the key Cartrends gives you>
```

## 1. Loss billing — `/api/portal/loss-approval`

| Field | Needed | What |
|---|---|---|
| `request_number` | **yes** | The portal's request number, for example `REQ-20261130-AB12CD` — the one `/finance/approval-requests/{id}/approve` takes. |
| `customer_name` | yes | The customer. |
| `dealer_id` | if known | The customer's dealer id. |
| `customer_mobile` | if known | The customer's mobile. |
| `order_reference` | if known | The order it is for. |
| `branch` | if known | The branch. |
| `reason` | if given | Why it was raised. |
| `remarks` | if any | The request's remarks. |
| `total_loss` | yes | The loss in rupees, for the whole request. |
| `raised_by_login` | yes | The portal login that raised it. |
| `raised_by_mobile` | yes | Their mobile — they are told the answer on WhatsApp. |
| `lines` | yes | One per part: `part_no`, `part_name`, `qty`, `mrp`, `sale_price`, `gst_percent`, `purchase_cost`, `margin_percent`, `min_price`, `loss`. |

```json
{ "request_number": "REQ-20261130-AB12CD", "customer_name": "Kalra Motors", "dealer_id": 1002,
  "customer_mobile": "9000000444", "order_reference": "4790", "branch": "Bijwasan",
  "reason": "old stock clearance", "total_loss": 412.50,
  "raised_by_login": "ronak_sales", "raised_by_mobile": "9000000222",
  "lines": [ { "part_no": "51000M82P10", "part_name": "Front bumper", "qty": 2, "mrp": 1500,
               "sale_price": 900, "gst_percent": 28, "purchase_cost": 1100,
               "margin_percent": -18.2, "min_price": 1150, "loss": 400 } ] }
```

## 2. Discount — `/api/portal/discount-approval`

| Field | Needed | What |
|---|---|---|
| `rule_id` | **yes** | The discount rule id — the one `/discount-rules/{id}/review` takes. |
| `discount_percent` | **yes** | The discount asked for. |
| `customer_name` | yes, unless for all | The customer. |
| `dealer_id` | if known | The customer's dealer id. |
| `all_customers` | if so | `true` when the rule is for every customer. |
| `brand` / `part_no` | one of them | What the discount is on. |
| `old_percent` | when changing a rule | The discount it has now. |
| `valid_from`, `valid_to` | if set | Dates, for example `2026-12-01`. |
| `reason` | if given | Why it was raised. |
| `raised_by_login` | yes | The portal login that raised it. |
| `raised_by_mobile` | yes | Their mobile — they are told the answer on WhatsApp. |

```json
{ "rule_id": 6200, "customer_name": "Arjun Motors", "dealer_id": 1188, "brand": "MARUTI",
  "discount_percent": 12, "old_percent": 10, "valid_from": "2026-12-01", "valid_to": "2026-12-31",
  "reason": "bulk order", "raised_by_login": "seema_sales", "raised_by_mobile": "9000000333" }
```

## Try it with curl

Replace `YOUR_KEY` with the key Cartrends gives you.

**Loss billing**

```bash
curl -X POST http://52.66.83.8:3011/api/portal/loss-approval \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_KEY" \
  -d '{ "request_number": "REQ-20261130-AB12CD", "customer_name": "Kalra Motors", "dealer_id": 1002,
        "customer_mobile": "9000000444", "order_reference": "4790", "branch": "Bijwasan",
        "reason": "old stock clearance", "total_loss": 412.50,
        "raised_by_login": "ronak_sales", "raised_by_mobile": "9000000222",
        "lines": [ { "part_no": "51000M82P10", "part_name": "Front bumper", "qty": 2, "mrp": 1500,
                     "sale_price": 900, "gst_percent": 28, "purchase_cost": 1100,
                     "margin_percent": -18.2, "min_price": 1150, "loss": 400 } ] }'
```

**Discount**

```bash
curl -X POST http://52.66.83.8:3011/api/portal/discount-approval \
  -H "Content-Type: application/json" \
  -H "x-api-key: YOUR_KEY" \
  -d '{ "rule_id": 6200, "customer_name": "Arjun Motors", "dealer_id": 1188, "brand": "MARUTI",
        "discount_percent": 12, "old_percent": 10, "valid_from": "2026-12-01", "valid_to": "2026-12-31",
        "reason": "bulk order", "raised_by_login": "seema_sales", "raised_by_mobile": "9000000333" }'
```

**Check the key without sending anything** — an empty body is refused with `400`, never sent to WhatsApp. A wrong key gives `401`.

```bash
curl -X POST http://52.66.83.8:3011/api/portal/loss-approval \
  -H "Content-Type: application/json" -H "x-api-key: YOUR_KEY" -d '{}'
```

The example values above are made up. A real call with them **would** reach Prateek Sir on WhatsApp — test with real requests only.

## Several at once

Either API also takes `{ "events": [ … ] }` with up to 50 requests.

## What the bot answers

Straight away, before anything goes on WhatsApp:

```json
{ "ok": true, "results": [ { "ref": "REQ-20261130-AB12CD", "accepted": true } ] }
```

- The same request sent twice: `"already": true` — Prateek Sir gets it only once. Retrying is safe.
- A request the bot raised itself is accepted and skipped (it already went to Prateek Sir).
- `400` a needed field is missing · `401` wrong or missing key · `429` too many wrong keys (wait 15 minutes) · `503` the API is switched off.

## If a call is missed

Every 30 minutes the bot also reads the portal's pending loss requests and discount rules. A new one it has not seen is sent then. A request approved or rejected on the portal by hand is closed on WhatsApp.
