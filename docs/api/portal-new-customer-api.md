# New customer API — for the Dealer Portal team

The Dealer Portal calls this API each time a new customer account is created on the portal. The bot then:
- recognises the customer by their mobile number straight away;
- makes the customer's WhatsApp group, if they are a dealer with a sales agent (at most 15 new groups a day; the rest are made from 9 am the next day);
- tells the customer's sales agent on WhatsApp. If no agent is mapped, the person set for that on the bot's dashboard is told.

Nothing is sent to the customer.

## Address and key

The same address and key as the order status API.

```
POST http://52.66.83.8:3011/api/portal/new-customer
Content-Type: application/json
x-api-key: <the key Cartrends gives you — written in the copy sent to the portal team, never in git>
```

## Body

| Field | Needed | What |
|---|---|---|
| `buyer_id` | **yes** | The new customer's **account id**: the `dealer_portal_customer_id`, **not** the dealer id. |
| `name` | **yes** | The business name. |
| `mobile` | **yes** | The 10-digit mobile number. |
| `gst_no` | if there is one | The GSTIN. |
| `contact_person` | optional | Who to talk to. |
| `email`, `address`, `city`, `state`, `pincode` | optional | Where they are. |
| `home_branch_dealer_id` | optional | Their home branch. |
| `agent` | optional | The sales agent's portal login, for example `ronak_sales`. |
| `agent_mobile` | optional | The agent's mobile, if known. |
| `group_name` | optional | The portal group, for example `Agent Ronak- 98xxxxxxxx`. |
| `created_by`, `created_at` | optional | Who created the account, and when (India time, for example `2026-12-17T11:05:00`). |

Example:
```json
{ "buyer_id": 8812, "name": "Shree Balaji Auto Parts", "mobile": "9812345678",
  "gst_no": "07ABCDE1234F1Z5", "contact_person": "Ramesh", "city": "New Delhi", "state": "Delhi",
  "pincode": "110061", "agent": "ronak_sales", "created_by": "admin", "created_at": "2026-12-17T11:05:00" }
```

Several customers in one call: `{ "customers": [ { … }, { … } ] }`, 1 to 50.

## Answer

The bot answers at once. The portal never waits for WhatsApp.

```json
{ "ok": true, "results": [ { "buyer_id": 8812, "accepted": true } ] }
```

- `already: true` means this account was sent before. Nothing is done twice, so sending again is safe.
- `accepted: false` with `why` means that customer was not taken, for example because the mobile was not 10 digits. The other customers in the same call are still taken.

| Code | Means |
|---|---|
| 200 | Taken (check each result). |
| 400 | The body is wrong: `buyer_id`, `name` or `mobile` missing or not valid, or more than 50 customers. |
| 401 | Wrong or missing `x-api-key`. |
| 429 | Too many wrong keys. Wait 15 minutes. |
| 503 | The API is not switched on on the bot's server. |
