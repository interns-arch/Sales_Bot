# Payment status API — for the Dealer Portal team

When **finance approves a payment** on the Dealer Portal (UPI, card, bank transfer, cash or cheque), call this API.
The bot tells the customer on WhatsApp, in their group if they have one, else on their own number and to their
sales agent. Each `payment_id` is told once; calling again with the same id does nothing more.

## Call

```
POST http://52.66.83.8:3011/api/portal/payment-status
Content-Type: application/json
x-api-key: <the same key as the order status API>
```

One payment:

```json
{
  "payment_id": "RCPT-881",
  "account_id": 3914,
  "amount": 4064,
  "mode": "upi",
  "reference": "632815315660",
  "bank": "ICICI",
  "status": "approved"
}
```

Several at once: `{ "events": [ { … }, { … } ] }` (1 to 100).

| Field | Required | Meaning |
|---|---|---|
| `payment_id` | yes | The portal's own id for this payment. Used so each payment is told once. |
| `account_id` | yes | The customer's account id (the same as `buyer_id` on orders). |
| `amount` | yes | Rupees, more than 0. |
| `mode` | yes | `upi`, `card`, `bank`, `neft`, `rtgs`, `imps`, `cash` or `cheque`. |
| `reference` | no | UTR / transaction ref / cheque number — shown to the customer. |
| `bank` | no | Bank or app name — shown to the customer. |
| `status` | no | Only `approved` (or `verified`, `received`, `success`, `cleared`, `deposited`) is told. Default `approved`. |

## Answer

`200 { "ok": true, "results": [ { "payment_id": "RCPT-881", "accepted": true } ] }` — the WhatsApp messages go after the
answer; the portal never waits for them.

`400` a field is wrong (the `error` says which) · `401` wrong or missing key · `429` too many wrong keys, wait 15
minutes · `503` the API is not switched on.

## Notes

- Cheques are also read by the bot from the portal's cheque list every 15 minutes, and told when they reach
  **verified**. Sending them here too is fine: a cheque is told once.
- A payment already approved on WhatsApp in the collection group (same UTR / cheque number) is not told again.
- Only approved payments are told. Rejected or bounced ones go to the accounts team as before.

---

# Balance settled API

When a **customer's balance is settled** — by cheque, QR / UPI or cash — call this. The bot tells the customer (their
group, else their number and their agent) with "balance settle ho gaya", and **releases at once any order held for
this customer's payment**, as if the collection group had approved it.

```
POST http://52.66.83.8:3011/api/portal/balance-settled
Content-Type: application/json
x-api-key: <the same key>
```

```json
{
  "payment_id": "RCPT-900",
  "account_id": 3914,
  "amount": 12500,
  "mode": "qr",
  "reference": "UTR 4471…",
  "balance_after": 0
}
```

| Field | Required | Meaning |
|---|---|---|
| `payment_id` | yes | The portal's own id for the payment that settled it. Told once. |
| `account_id` | yes | The customer's account id. |
| `amount` | yes | Rupees received. |
| `mode` | yes | `cheque`, `qr`, `upi`, `cash` (also `card`, `bank`, `neft`, `rtgs`, `imps`). |
| `reference` | no | UTR / cheque number. |
| `bank` | no | Bank or app. |
| `balance_after` | no | What the customer still owes after this payment. `0` (or left out) = fully settled: held orders go on at once. More than `0`: the customer is told what is left, and held orders wait. |

Answer: `200 { "ok": true, "results": [ { "payment_id": "RCPT-900", "accepted": true } ] }`, or `400` / `401` / `429` /
`503` as above. A payment sent to both APIs with the same `payment_id` is told once; its held orders still go on.
