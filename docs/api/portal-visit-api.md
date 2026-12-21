# Customer visit API — for the Dealer Portal team

When a sales agent checks in at a customer's shop and later checks out, the visit app calls this API both times. The bot then:
- **at check-in:** keeps the visit. Nothing is sent to anyone.
- **at check-out:** reads what the agent wrote about the visit (the "Communication" / visit output) and sends **one short message to that customer's WhatsApp group**. For example, thanks for the visit and a request to post the payment photo in the group on the day they said.

The no-order message names the agent and the visit time; the others say "our sales team". No message mentions an amount, a due or a credit term.

## Address and key

The same address and key as the order status API.

```
POST http://52.66.83.8:3011/api/portal/visit
Content-Type: application/json
x-api-key: <the key Cartrends gives you — written in the copy sent to the portal team, never in git>
```

## Body

| Field | Needed | What |
|---|---|---|
| `event` | **yes** | `"check_in"` or `"check_out"`. |
| `visit_id` | recommended | The visit's own id in your app. Send the **same id** at check-in and check-out. A check-out sent twice with the same id gets only one message. |
| `buyer_id` | **yes**, or `customer_mobile` | The customer's **account id** (`dealer_portal_customer_id`, not the dealer id). |
| `customer_mobile` | **yes**, or `buyer_id` | The customer's 10-digit mobile (the "No" in the check-in post). |
| `customer_name` | optional | For example `Dev Enterprises`. |
| `agent_name` | recommended | For example `Jaibir Sales`. Shown in the no-order message as "Jaibir Ji". |
| `agent_login`, `agent_mobile` | optional | The agent's portal login and mobile. |
| `check_in_at` | **yes** for `check_in` | India time, for example `2026-12-16T12:17:00`. |
| `check_out_at` | **yes** for `check_out` | India time, for example `2026-12-16T12:40:00`. |
| `communication` | **yes** for `check_out` | What the agent wrote about the visit: one text, or a list (`["1. Payment Monday ko", "2. No order"]`). The numbering is ignored. |
| `distance_km` | optional | Distance from the previous check-in. |
| `auto_closed` | optional | `true` when your app closed the visit by itself (for example at 11:00 PM, with "visit output was not submitted"). Nothing is sent for it. |

### Check-in
```json
{ "event": "check_in", "visit_id": "VST-20261216-0042",
  "customer_mobile": "7611091413", "customer_name": "Dev Enterprises",
  "agent_name": "Jaibir Sales", "check_in_at": "2026-12-16T12:17:00", "distance_km": 2.56 }
```

### Check-out
```json
{ "event": "check_out", "visit_id": "VST-20261216-0042",
  "customer_mobile": "7611091413", "customer_name": "Dev Enterprises",
  "agent_name": "Jaibir Sales", "check_in_at": "2026-12-16T12:17:00", "check_out_at": "2026-12-16T12:40:00",
  "communication": ["1. Payment Monday ko", "2. No order"] }
```

Several visits in one call: `{ "visits": [ { … }, { … } ] }`, 1 to 50.

## What the customer's group receives

The bot reads the agent's words, however they are spelt ("Pament Monday ko", "No ordar", "Orner not aveavel"), and picks the message:

| The agent wrote, for example | Message in the customer's group |
|---|---|
| "Payment Monday ko", "Evening me payment denge" | Thanks for meeting our sales team. You said payment on *Monday*: after paying, please post the UPI / cheque photo here in the group. |
| "Cash", "Upi", "Today give payment" | Thanks. Your payment has been received; we'll confirm here once it's updated in your account. |
| "Order give on group" | Thanks. Please send your order list (part number and quantity) here; we'll check stock and rate at once. |
| "Yes order" | Thanks. Your order is noted; we'll confirm here once it's punched. |
| "No order", "Stocks available" | *Jaibir Ji Visited you today at 12:17 PM, we did not receive any Order. Please share us your Order, we shall be happy to Service you.* — and at the next such visit, in turn: *Jaibir Ji Visited you today at 12:17 PM, we understand you did not have any Order at that time. Bataiyega, kuch order ho toh, aapko Material dekar khushi milegi humein.* The name is `agent_name` without tags like "Sales" / "Mobile"; the time is `check_in_at`. With no `agent_name`, the general line: whenever you need a part, send its part number or photo here. |
| "Owner not available", "Today Shop close" | Our sales team came by today but couldn't meet you. Message here for any part, order or work. |
| "Cradit issue", "cancel order due to delay supply" (a complaint or problem) | **Nothing.** The team handles it. |
| Only a topic word ("Payment", "Order"), or anything unclear | **Nothing.** |

The messages are sent in Hinglish. Nothing is sent:
- when the customer has no WhatsApp group with us, or the mobile / account is not a customer of ours;
- outside 9 am – 9 pm India time, or for a check-out more than 6 hours old;
- for a visit closed by itself (`auto_closed`);
- twice for the same visit.

## Answer

The bot answers at once. The portal never waits for WhatsApp.

```json
{ "ok": true, "results": [ { "visit_id": "VST-20261216-0042", "accepted": true } ] }
```

- `already: true` means this check-out was sent before. Nothing is sent again, so sending it again is safe.
- `accepted: false` with `why` means that visit was not taken. The other visits in the same call are still taken.

| Code | Means |
|---|---|
| 200 | Taken (check each result). |
| 400 | The body is wrong: `event` not `check_in` / `check_out`, no `buyer_id` or `customer_mobile`, the time missing, or more than 50 visits. |
| 401 | Wrong or missing `x-api-key`. |
| 429 | Too many wrong keys from this address. Wait 15 minutes. |
| 503 | The API is not switched on on this server. |

## curl

```bash
curl -X POST http://52.66.83.8:3011/api/portal/visit \
  -H "Content-Type: application/json" -H "x-api-key: <key>" \
  -d '{"event":"check_out","visit_id":"VST-20261216-0042","customer_mobile":"7611091413","customer_name":"Dev Enterprises","agent_name":"Jaibir Sales","check_out_at":"2026-12-16T12:40:00","communication":["1. Payment Monday ko","2. No order"]}'
```

## On the bot's side (Cartrends)

| `.env` | What |
|---|---|
| `VISIT_MESSAGES` | `on` (default), `dry` (worked out and logged, nothing sent), `off` (taken, nothing sent). |
| `VISIT_HOURS` | India-time hours a message may go, `9-21`. |
| `VISIT_MAX_AGE_H` | A check-out older than this many hours is not sent, `6`. |

Every call is logged under `visit-api`, and each check-out's outcome under `visit` (what was read, and what was sent or why not).
