# Order status API — for the Dealer Portal team

The Dealer Portal calls this API whenever an order changes. The bot then tells the customer on WhatsApp. Make one call each time something happens:
- the order is punched and its SO is made
- the bill is made
- the order is dispatched
- the order is delivered
- the signed bill (POD) is uploaded
- the order is cancelled or returned

## Address and key

```
POST http://52.66.83.8:3011/api/portal/order-status
Content-Type: application/json
x-api-key: <the key Cartrends gives you>
```

## Body

| Field | Needed | What |
|---|---|---|
| `order_id` | **yes** | The portal order number, for example `4178`. |
| `status` | **yes** | One of `confirmed`, `invoiced`, `dispatched`, `delivered`, `pod_uploaded`, `cancelled`, `returned`. |
| `buyer_id` | for orders punched on the portal | The customer's **account id**: the `dealer_portal_customer_id`, **not** the dealer id. |
| `parent_order_id` | if the order is part of another order | The parent order number. |
| `invoice_no` | with `invoiced` and later | The bill number. |
| `odoo_so_name` | if known | The ERP SO, for example `S12345`. |
| `transporter`, `vehicle_no` | with `dispatched` | Who carries the order, and the vehicle number. |
| `pod_id` | with `pod_uploaded` | The signed bill's id. The bot fetches the file itself. |
| `dispatched_at`, `delivered_at`, `pod_uploaded_at` | if known | India time, for example `2026-11-20T11:44:00`. |
| `customer_name` | optional | The customer's name. |

Example: the order was dispatched.
```json
{ "order_id": 4178, "status": "dispatched", "buyer_id": 1234, "invoice_no": "INV/2026/0912",
  "odoo_so_name": "S12345", "transporter": "Kuldeep", "vehicle_no": "DL1L1234",
  "dispatched_at": "2026-11-20T11:44:00" }
```

Example: the signed bill was uploaded.
```json
{ "order_id": 4178, "status": "pod_uploaded", "buyer_id": 1234, "pod_id": "981", "pod_uploaded_at": "2026-11-20T16:05:00" }
```

You can also send several events in one call: `{ "events": [ {…}, {…} ] }` (up to 100).

## Answer

```json
{ "ok": true, "results": [ { "order_id": "4178", "accepted": true, "order": "bot" } ] }
```
- `200`: the bot accepted the event. It answers straight away and sends the WhatsApp messages after that.
- `400`: a field is missing or wrong. `error` says which one.
- `401`: the key is wrong or missing. After 10 wrong keys, the caller has to wait 15 minutes (`429`).
- `503`: the API is not switched on.

## What the bot sends

- **`confirmed`**: the order is punched and its SO is made. The bot sends the **SO PDF**, to the customer's group or else to the customer and their agent. Send it once the SO exists, with `odoo_so_name` if you have it. If the SO isn't ready, the bot looks for it again after 2 and 10 minutes.
- **`invoiced`**: the bill PDF, to the customer's group, or to the customer and their agent.
- **`dispatched`**: a "dispatch ho gaya" message with the bill number and transporter.
- **`delivered` / `pod_uploaded`**:
  - A customer with a group gets the delivered message and the signed bill in the group. Nothing goes to the group until the signed bill is on the portal, which is why the `pod_uploaded` call matters.
  - A customer without a group gets a text, and so does their agent.
- **`cancelled` / `returned`**: no message. The bot only keeps a note.

**Always send the date** (`dispatched_at`, `delivered_at`, `pod_uploaded_at`, or `invoiced_at` for a bill). Without a date, the bot can't tell whether an order punched on the portal is new, so it only records the event and sends nothing.

Each message goes out **once**, so calling again with the same event is safe. An event more than 48 hours old is only noted and not sent, so loading old orders won't message customers.
