# Purchase history API — for the Dealer Portal team

The Dealer Portal sends the bot **which parts each customer usually buys from Cartrends**. The bot uses this list to remind customers on WhatsApp about parts they buy often, when those parts are in stock at their branch:

> Sir, ye parts aap aksar humse lete hain … Kya main aapke liye ye bhej dun? (haan / nahi)

If the customer says "haan", the bot punches the order at once.

From now on, this list is the **only** source the bot uses for these reminders. A customer the portal hasn't sent gets no reminder.

## Address and key

```
POST http://52.66.83.8:3011/api/portal/purchase-history
Content-Type: application/json
x-api-key: <the same key as the order status API>
```

## Body

```json
{
  "customers": [
    {
      "buyer_id": 7741,
      "customer_name": "Vinod Automobile Reg",
      "parts": [
        { "part_no": "42420M69R00", "part_name": "Link Rod", "times_bought": 12, "total_qty": 30, "last_bought": "2026-11-20" },
        { "part_no": "16510M68K00", "times_bought": 5, "total_qty": 10, "last_bought": "2026-10-01" }
      ]
    }
  ]
}
```

| Field | Needed | What |
|---|---|---|
| `buyer_id` | **yes** | The customer's **account id**: the `dealer_portal_customer_id`, **not** the dealer id. This is the same as `buyer_id` in the order status API. |
| `customer_name` | optional | The customer's name. It only makes the logs easier to read. |
| `parts` | **yes** | The parts this customer buys. Send an empty list `[]` to clear the customer. |
| `parts[].part_no` | **yes** | The part number. |
| `parts[].part_name` | optional | The part's name. |
| `parts[].times_bought` | recommended | How many bills the part was on. The bot offers the most-bought parts first. If missing, it counts as 1. |
| `parts[].total_qty` | recommended | Total pieces bought. The bot offers the usual pieces per bill, which is `total_qty` ÷ `times_bought`, rounded up. |
| `parts[].last_bought` | recommended | The last date the part was bought, as `YYYY-MM-DD`. The bot doesn't offer a part bought in the last 14 days. |

**Rules**
- Each call **replaces** what was sent earlier for the customers in it. Always send a customer's full list, not just what changed.
- Customers you leave out of a call are not changed.
- One call can hold up to 500 customers, 300 parts per customer and 5 MB. For more, send several calls.
- Once a day, for example at night, is enough.

## Answer

`200` when the call was read:
```json
{ "ok": true,
  "results": [
    { "buyer_id": 7741, "accepted": true, "parts": 2 },
    { "buyer_id": 9002, "accepted": true, "parts": 1, "skipped": [ { "part_no": "B2", "why": "last_bought must be a date, YYYY-MM-DD" } ] },
    { "buyer_id": null, "accepted": false, "why": "buyer_id (a whole number, the customer on the portal) is missing" }
  ],
  "stored": { "customers": 412, "parts": 9830, "updatedAt": "2026-12-14T07:10:00.000Z" } }
```
When some customers or part rows have a problem, the good ones are still kept and the bad ones say why.

Errors, all as `{ "ok": false, "error": "…" }`:
- `400`: the body isn't valid JSON, has no customers, or has more than 500 customers. In a call with a single customer, that customer's problem also comes back as a 400.
- `401`: the `x-api-key` is wrong or missing.
- `413`: the body is larger than 5 MB.
- `429`: too many wrong keys. Wait 15 minutes.
- `503`: the API is switched off on the bot's server.

## Example

```
curl -X POST http://52.66.83.8:3011/api/portal/purchase-history \
  -H "Content-Type: application/json" -H "x-api-key: <key>" \
  -d '{"customers":[{"buyer_id":7741,"parts":[{"part_no":"42420M69R00","times_bought":12,"total_qty":30,"last_bought":"2026-11-20"}]}]}'
```
