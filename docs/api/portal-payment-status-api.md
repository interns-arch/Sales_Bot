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
