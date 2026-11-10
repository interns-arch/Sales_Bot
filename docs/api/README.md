# Cartrends AutoFlow — external API reference

This lists **every outside system the WhatsApp bot talks to**, what it sends, what it reads back, and which calls are safe to try.

- Read from the code (`src/integrations/*.js`, `src/wa/cloudTransport.js`, `relay/server.js`, `src/core/ai.js`) and checked against the Dealer Portal's own OpenAPI spec (`https://vagmine.vagminetech.com/openapi.json`, read 20 Oct 2026).
- Where the spec and the code disagree, both are noted and **the code is what is described**, because that is what the bot really sends. All of them are listed in [Where the code and the spec disagree](#where-the-code-and-the-openapi-spec-disagree).
- The Postman collection next to this file (`cartrends-autoflow.postman_collection.json`) has one request for each call below.
- **No secret is in this file or the collection.** Every name, mobile, GSTIN and id in the examples is made up (account `1234`, mobile `9000000000`, GSTIN `07AAAAA0000A1Z5`).

**READ** = only looks at data. Safe to try.
**⚠️ WRITE** = changes live data (punches an order, creates a customer, sends a WhatsApp message, spends money). Try it **only on test data**, never on a real customer.

---

## Contents

1. [How sign-in works, per service](#1-how-sign-in-works-per-service)
2. [Variables](#2-variables)
3. [Dealer Portal — Login](#3-dealer-portal--login)
4. [Dealer Portal — Stock & prices](#4-dealer-portal--stock--prices) · search, analyze, commercial-analyze
5. [Dealer Portal — Orders](#5-dealer-portal--orders) · punch/confirm, advance order, confirm SO (confirm-do), cancel, order, recent orders, track, dispatches, POD, invoice status, bill / challan / SO PDF, user by mobile, advance-order check
6. [Dealer Portal — Customers & accounts](#6-dealer-portal--customers--accounts) · by mobile, search by name/mobile, account, credit control, PDC balance & cheques, all customers, create customer, update, collection days, agent mapping, branch mapping, dealers, sales-agent options
7. [Dealer Portal — Discounts](#7-dealer-portal--discounts) · list / create / update / review rules
8. [Dealer Portal — Loss billing](#8-dealer-portal--loss-billing) · approval requests
9. [Dealer Portal — Parts & catalogue](#9-dealer-portal--parts--catalogue) · create part, brands, part status, ETA mapping, out of stock, incoming shipments
10. [Dealer Portal — Vendors](#10-dealer-portal--vendors)
11. [Dealer Portal — Users](#11-dealer-portal--users)
12. [ProcureHub (purchase bot)](#12-procurehub-purchase-bot)
13. [GST lookup (gstinapi.in)](#13-gst-lookup-gstinapiin)
14. [Vahan — vehicle by number plate (Cashfree)](#14-vahan--vehicle-by-number-plate-cashfree)
15. [Odoo ERP](#15-odoo-erp)
16. [Shopify & the website (product photos)](#16-shopify--the-website-product-photos)
17. [Google Gemini (AI)](#17-google-gemini-ai)
18. [Gmail — the Data Entry mailbox](#18-gmail--the-data-entry-mailbox)
19. [Twilio — IVR call](#19-twilio--ivr-call)
20. [WhatsApp Cloud API (Meta)](#20-whatsapp-cloud-api-meta)
21. [Webhook relay (Render)](#21-webhook-relay-render)
22. [Where the code and the OpenAPI spec disagree](#where-the-code-and-the-openapi-spec-disagree)
23. [How to test in Postman](#how-to-test-in-postman)
24. [Count of endpoints](#count-of-endpoints)

---

## 1. How sign-in works, per service

| Service | How the bot signs in | Where it is set (names only) |
|---|---|---|
| **Dealer Portal** (`vagmine.vagminetech.com`) | `POST /auth/login` with username + password gives an `access_token` (about 8 hours) and a refresh token. Every call then sends `Authorization: Bearer <access_token>`. Five minutes before it expires the bot swaps the refresh token for a new one (`POST /auth/refresh-token`, **no** Authorization header). The refresh token **rotates**: each use returns a new one and kills the old one. A `401` makes the bot log in again once. | `DEALER_PORTAL_BASE_URL`, `DEALER_PORTAL_USERNAME` / `_PASSWORD` (or a fixed `DEALER_PORTAL_TOKEN`) |
| | **Which login?** Every portal call says which one it uses (`as` in `api()`): | |
| | • **sales** — the shared bot login. The default. | as above |
| | • **admin** — the bot's admin login, for accounts, discounts, mappings, cheques, users. | `DEALER_PORTAL_ADMIN_USERNAME` / `_PASSWORD` / `_TOKEN` |
| | • **agent** — an agent's own login (`staff:<username>`), so the order he sends is punched, confirmed and cancelled in his name. Only for agents listed in the staff-logins setting. | `DEALER_PORTAL_STAFF_LOGINS` (`mobile|username|password|userId` per line) |
| | • **approver** — a Super Admin login, only for approving a discount rule. Falls back to admin. | `DEALER_PORTAL_APPROVER_USERNAME` / `_PASSWORD` / `_TOKEN` |
| **ProcureHub** | One shared key in the header `X-Api-Key`. | `PROCUREHUB_API_URL`, `PROCUREHUB_API_KEY` |
| **GST lookup** | Key in the header `x-api-key` (a Bearer header is ignored). Each lookup costs a paid credit. | `GST_API_URL`, `GST_API_KEY` |
| **Vahan (Cashfree)** | Headers `x-client-secret` (+ `x-client-id` through the extra-headers setting). The calling server's IP must be whitelisted at Cashfree. Paid per call. | `VAHAN_API_URL`, `VAHAN_API_KEY`, `VAHAN_API_HEADERS` |
| **Odoo** | JSON-RPC: `common.authenticate(db, user, apiKey)` gives a `uid`; every call then passes db + uid + apiKey in the body. No header. | `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_API_KEY` |
| **Shopify** | Client-credentials grant mints a 24-hour Admin token for **every** lookup; sent as `X-Shopify-Access-Token`. Read-only scope. | `SHOPIFY_STORE`, `SHOPIFY_CLIENT_ID` / `_SECRET` (or `SHOPIFY_ADMIN_TOKEN`) |
| **Website** (`cartrends.in`) | None — public sitemaps. | `SITE_URL` |
| **Gemini** | API key as `?key=` (core/ai, agent web search, embeddings) or header `x-goog-api-key` (voice notes). Every call spends prepaid credit. | `GEMINI_API_KEY` |
| **Gmail** | OAuth refresh token → 1-hour access token → `Authorization: Bearer`. Scope is read-only. | `GMAIL_CLIENT_ID` / `_SECRET` / `_REFRESH_TOKEN` |
| **Twilio** | HTTP Basic (account SID + auth token). Only when `IVR_PROVIDER=twilio`; default is mock (no call). | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` |
| **WhatsApp Cloud API** | `Authorization: Bearer <system-user token>` on every call to `graph.facebook.com/v23.0`. | `WA_CLOUD_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_WABA_ID` |
| **Webhook relay** | Meta → relay: signature `X-Hub-Signature-256` (HMAC of the raw body with the Meta app secret). Bot → relay: `Authorization: Bearer <relay secret>`. | `WEBHOOK_RELAY_URL`, `WEBHOOK_RELAY_SECRET`; on Render: `VERIFY_TOKEN`, `RELAY_SECRET`, `APP_SECRET` |

## 2. Variables

Used in the paths below and in the Postman collection. **All start empty or as an obvious placeholder.**

| Variable | Meaning |
|---|---|
| `{{baseUrl}}` | `https://vagmine.vagminetech.com/api/v1` |
| `{{host}}` | `https://vagmine.vagminetech.com` (baseUrl without `/api/v1`; only the order tracker uses it) |
| `{{username}}` / `{{password}}` | sales login (fill in yourself) |
| `{{token}}` | saved by "0. Login" |
| `{{adminToken}}`, `{{agentToken}}`, `{{approverToken}}` | saved by the other login requests |
| `{{refreshToken}}` | saved by any login that returns one |
| `{{procureHubUrl}}`, `{{procureHubApiKey}}` | ProcureHub |
| `{{gstApiUrl}}` = `https://gstinapi.in/v1/gstin`, `{{gstApiKey}}` | GST lookup |
| `{{vahanUrl}}`, `{{vahanClientId}}`, `{{vahanClientSecret}}` | Cashfree |
| `{{odooUrl}}` (origin only, no `/odoo`), `{{odooDb}}`, `{{odooUsername}}`, `{{odooApiKey}}` | Odoo |
| `{{shopifyStore}}`, `{{shopifyClientId}}`, `{{shopifyClientSecret}}`, `{{shopifyToken}}`, `{{siteUrl}}` | Shopify / website |
| `{{geminiApiKey}}` | Gemini |
| `{{gmailClientId}}`, `{{gmailClientSecret}}`, `{{gmailRefreshToken}}`, `{{gmailAccessToken}}` | Gmail |
| `{{waToken}}`, `{{waPhoneNumberId}}`, `{{waWabaId}}`, `{{waVerifyToken}}`, `{{graphVersion}}` = `v23.0` | WhatsApp |
| `{{relayUrl}}`, `{{relaySecret}}` | Webhook relay |
| `{{twilioSid}}`, `{{twilioAuthToken}}`, `{{twilioFrom}}` | Twilio |

> The code calls `graph.facebook.com/v23.0` (`GRAPH` in `src/wa/cloudTransport.js`), so `graphVersion` is set to `v23.0`.

---

## Dealer Portal

All in `src/integrations/dealerPortal.js`. Every call goes through `api(method, path, body, retry, as, timeoutMs)` (JSON), `apiPdf(path)` (PDF bytes), or a plain `fetch` (login, refresh, POD file, branch CSV upload). Default timeout 20 s. Reads (GET, analyze, commercial-analyze, search) are cached and served from cache if the portal cannot be reached; writes never are.

Portal errors look like `{"detail": {"error_code": "LOSS_BILLING_DETECTED", ...}}` or `{"error_code": "INVALID_PART_NO", "details": [...]}`; the bot reads `error_code` at the top or inside `detail`.

## 3. Dealer Portal — Login

### 3.1 Login — `POST {{baseUrl}}/auth/login`
- **Login used:** none (this is the login). Called once per identity: sales, admin, each agent, approver.
- **Bot use:** `login()` — before any portal call.
- **Body:**
  ```json
  { "username": "<your test username>", "password": "<your test password>" }
  ```
  The bot sends **no `device_id`** on purpose: with one, the portal answers `409 SESSION_ALREADY_ACTIVE` when the same user is signed in somewhere else.
- **Bot reads:** `access_token` (or `data.access_token`), `refresh_token` (or `data.refresh_token`), `expires_at` / `expires_in` (seconds; spec default 28800 = 8 h).
- **Response (trimmed, from the spec `LoginResponse`):**
  ```json
  { "success": true, "message": "Login successful", "user_id": 1838, "username": "bot_sales",
    "user_type": "sales", "access_token": "<jwt>", "token_type": "bearer",
    "expires_in": 28800, "expires_at": "2026-10-20T20:00:00", "permissions": [], "data": {} }
  ```
- **Safe to test?** READ — but it starts a session for that user.

### 3.2 Refresh token — `POST {{baseUrl}}/auth/refresh-token`
- **Login used:** none. **Do not send an Authorization header** (it answers 401).
- **Bot use:** `renewWithRefreshToken()` / `refreshSession()` — 5 minutes before the token expires, and when `ensureToken()` finds it stale.
- **Body:** `{ "refresh_token": "<refresh token from login>" }`
- **Bot reads:** `access_token`, the **new** `refresh_token` (the old one is now dead), `expires_at` / `expires_in`. On any failure the bot drops the refresh token and logs in with the password.
- **Response (spec `TokenResponse`):** `{ "success": true, "message": "...", "access_token": "<jwt>", "refresh_token": "<new>", "token_type": "bearer", "expires_in": 28800, "expires_at": "..." }`
- **Safe to test?** READ — but it uses up the refresh token you send.

## 4. Dealer Portal — Stock & prices

### 4.1 Search parts by name — `GET {{baseUrl}}/search?q=<phrase>`
- **Login:** sales.
- **Bot use:** `searchByName()` — a customer asks for a part by **name** ("Maruti Swift ka front bumper"). The bot searches the part word alone first, then narrows by car, position and year itself. Also used by the agent tools, escalation and teachings.
- **Query:** `q` (required). The spec also has `limit`; the bot does not send it.
- **Bot reads:** `results[]` → `partNo`, `partName` (trailing `| #PARTNO` dropped), `dealers[]` → `sellerId`, `sellerName`, `quantity`, `price`.
- **Response (trimmed):** `{ "results": [ { "partNo": "71711M68P00", "partName": "BUMPER | FRONT | SWIFT (2018+) | #71711M68P00", "dealers": [ { "sellerId": 23, "sellerName": "BIJWASAN WAREHOUSE", "quantity": 4, "price": 2450 } ] } ] }`
- **Safe to test?** READ.

### 4.2 Analyze (stock check) — `POST {{baseUrl}}/PUSH_ORDER/analyze`
- **Login:** sales.
- **Bot use:** `analyze()` — stock by part number when the customer is not known on the portal (no account id), and for reading order photos (core/ocr). One unknown part rejects the whole batch, so the bot peels off the bad parts and retries the rest, then tries other spellings (separators removed, O→0, I→1).
- **Body:**
  ```json
  { "items": [ { "part_no": "16510M65L10", "quantity": 2 } ],
    "source_branch_dealer_id": 23 }
  ```
  Part numbers are upper-cased (the catalogue is case-sensitive) unless they contain a space. `source_branch_dealer_id` = the customer's home branch, else `DEALER_PORTAL_BRANCH_ID`. `order_for_user_id` is sent only if `DEALER_PORTAL_USER_ID` is set — it must be a **user** id, never a dealer id (that answers 401 "User not found for token").
- **Bot reads:** `lines[]` → `part_no`, `requested_qty`, `shortfall`, `allocations[]` → `dealer_id`, `qty`, `is_interbranch_transfer`. **Only home-branch allocations are kept.** No price or MRP comes back. Error `400 INVALID_PART_NO` → `details[].part_no`.
- **Response (real, 2 Sep, from the code comment):**
  ```json
  { "status": "READY", "can_push_order": true, "blocking_errors": [], "order_for_user_id": 1434,
    "buyer_dealer_id": 8510, "branch_resolution_source": "ACCOUNT_HOME_BRANCH",
    "lines": [ { "part_no": "17521M68PA0", "requested_qty": 2, "shortfall": 0,
                 "allocations": [ { "dealer_id": 23, "qty": 2, "is_interbranch_transfer": false } ] } ] }
  ```
- **Safe to test?** READ (a POST, but nothing is saved).

### 4.3 Commercial analyze (stock + this customer's price) — `POST {{baseUrl}}/PUSH_ORDER/commercial-analyze`
- **Login:** sales.
- **Bot use:** `commercialAnalyze()` — "kya rate hai", the quote card, the cart, and the lines that get punched, for a customer the portal knows (core/availability, core/rates, core/salesOrder). Long lists go in batches of 15. The bot then applies the customer's **approved discount rule** itself (`withDiscountRules()`), because the portal answers at MRP with 0%.
- **Body:**
  ```json
  { "account_id": 1234, "source_branch_dealer_id": 23,
    "items": [ { "part_no": "16510M65L10", "quantity": 5 } ] }
  ```
  `account_id` is required (422 without it).
- **Bot reads (per row):** `part_no`, `status` (Available / Partially Available / Not Available / Invalid Part No), `mrp`, `price`, `discount_percent`, `tax_percent`, `hsn_code`, `part_name`, `brand`, `requested_qty`, `shortfall`, `requested_billing_amount`, `available_billing_amount`, `allocations[]` → `dealer_id`, `dealer_name`, `qty`, `price`, `mrp`, `tat_days`, `is_interbranch_transfer`. Matched by part number, never by position. `base_price` in an allocation is **our purchase cost**: kept inside, never shown to a customer.
- **Response (trimmed, live 12 Sep for a real customer, values kept, name removed):**
  ```json
  [ { "part_no": "16510M65L10", "status": "Available", "mrp": 105, "discount_percent": 12,
      "tax_percent": 18, "price": 92.4, "hsn_code": "84212300", "requested_qty": 5, "shortfall": 0,
      "allocations": [ { "dealer_id": 23, "dealer_name": "BIJWASAN WAREHOUSE", "qty": 5,
                         "price": 92.4, "mrp": 105, "tat_days": 1, "is_interbranch_transfer": false } ] } ]
  ```
- **Safe to test?** READ.

## 5. Dealer Portal — Orders

### 5.1 ⚠️ Punch order — `POST {{baseUrl}}/purchase-orders/confirm`
- **Login:** sales, **or the agent's own login** when the order came from an agent listed in staff logins (`punchIdentity()`; then `user_id` is his user id). Timeout 300 s.
- **Bot use:** `confirm()` (core/orders) — the customer says "confirm" and the order is punched. Discount rules are read fresh with the admin login at that moment (`discountForPunch()`); an agent may lower a line's %, never raise it.
- **Body (built by `buildConfirmRequest()`):**
  ```json
  { "user_id": 1838, "selected_buyer_id": 1234,
    "external_order_reference": "ORD-TEST-1", "source_branch_dealer_id": 23,
    "actor_user_id": 1208, "client_source": "whatsapp-bot",
    "lines": [ { "part_no": "16510M65L10", "requested_qty": 2, "shortfall": 0, "status": "Available",
                 "mrp": 105, "price": 92.4, "discount_percent": 12, "item_discount_per": 12,
                 "discounted_unit_price": 92.4, "discount_rule_id": 3855,
                 "dealers": [ { "dealer_id": 23, "dealer_name": "BIJWASAN WAREHOUSE", "qty": 2, "mrp": 105,
                                "price": 92.4, "discount_percent": 12, "item_discount_per": 12, "tat_days": 1 } ] } ] }
  ```
  Each line is the commercial-analyze row echoed back (home-branch allocations as `dealers`), with only in-stock quantity. `external_order_reference` is `ORD-…/<customer's own ref>` when the customer's file had one. A line the agent reduced carries `admin_discount_override_percent` instead of `discount_rule_id`.
- **Bot reads:** `primary_order.order_id` (the order number; then `so_number`, `id`, top-level fallbacks), `unallocated_order.order_id`, `primary_order.lines[]` / `unallocated_order.lines[]` → `part_no`, `final_quantity` / `quantity`, `item_discount_per` (to spot a discount the portal dropped), `odoo_sync_status`, `odoo_so_name`. No order number → treated as failed. `LOSS_BILLING_DETECTED` → loss-billing request (section 8).
- **Response (spec `OrderConfirmResponse`, trimmed):**
  ```json
  { "primary_order": { "order_id": 2441, "status": "pending", "order_date": "2026-10-20T11:05:00",
                       "lines": [ { "order_line_id": 9001, "part_no": "16510M65L10", "dealer_id": 23, "quantity": 2,
                                    "price": "92.40", "tat_days": 1, "item_discount_per": 12, "final_quantity": 2 } ] },
    "unallocated_order": null, "primary_order_amount": 184.8, "odoo_sync_status": "synced", "odoo_sync_errors": [] }
  ```
- **Safe to test?** ⚠️ **WRITE — creates a real sales order on the portal and in Odoo.** Test customer only; cancel it after (5.4).

### 5.2 ⚠️ Advance order — `POST {{baseUrl}}/purchase-orders/confirm` (same route)
- **Login:** sales, or the agent's own.
- **Bot use:** `advanceOrder()` (core/advanceOrders, core/etaAsk) — parts with no stock, booked once the customer accepts the ETA.
- **Body (`advanceBody()`):**
  ```json
  { "user_id": 1838, "selected_buyer_id": 1234, "external_order_reference": "ORD-TEST-1-ADV",
    "include_unallocated": true, "allow_empty_dealers": true, "client_source": "whatsapp-bot",
    "remarks": "Advance order - customer accepted ETA 2026-10-27 on WhatsApp (ORD-TEST-1)",
    "source_branch_dealer_id": 23,
    "lines": [ { "part_no": "16510M65L10", "part_name": "Oil filter", "requested_qty": 2,
                 "status": "Not Available", "shortfall": 2, "dealers": [], "price": 92.4, "tat_days": 7 } ] }
  ```
- **Bot reads:** same as 5.1 (`unallocated_order.order_id`).
- **Safe to test?** ⚠️ **WRITE — books a real order.**

### 5.3 ⚠️ Confirm SO — `POST {{baseUrl}}/orders/{order_id}/confirm-do`
- **Login:** **the login that punched it** (else `403 "You cannot update this order"`).
- **Bot use:** `confirmSO()` (customerBot, core/cartDraft, core/soReview) — after the customer OKs the draft SO; moves `do_status` from pending to confirmed, which starts warehouse picking.
- **Path:** `order_id` (portal order id, e.g. `2441`). **No body.**
- **Bot reads:** nothing but success.
- **Safe to test?** ⚠️ **WRITE — releases the order to the warehouse.**

### 5.4 ⚠️ Cancel order — `DELETE {{baseUrl}}/orders/{order_id}`
- **Login:** the login that punched it.
- **Bot use:** `cancelOrder()` — the customer turned the draft SO down, or core/soReview removes a line (cancel, then punch the rest again). `PUT /orders/{id}` is **not** used: it answers 200 and changes nothing (tested live 12 Sep).
- **Safe to test?** ⚠️ **WRITE — cancels a real order.**

### 5.5 Order by id — `GET {{baseUrl}}/orders/{order_id}`
- **Login:** sales.
- **Bot use:** `order()` — bill number and customer name for the desk, order watchers (core/cancelWatch, dashboard); `soPdf()` to find `odoo_so_name`.
- **Bot reads:** `order_id`, `customer_name`, `invoice_no`, `odoo_so_name`, `do_status`, `status`, `tracker_status`, `lines[]` (`part_no`, `quantity`, `dealer_id`, `price`, `tat_days`). The answer may be wrapped in `data`.
- **Response (spec, trimmed):** `{ "order_id": 2441, "order_date": "2026-10-20T11:05:00", "status": "confirmed", "do_status": "confirmed", "odoo_so_name": "S00398", "invoice_no": "CT-DL-26-27/0001", "customer_name": "Test Motors", "tracker_status": "packed", "lines": [] }`
- **Safe to test?** READ.

### 5.6 Recent orders of a customer — `GET {{baseUrl}}/orders/?order_status=all&limit=8&buyer_search=<name>`
- **Login:** sales.
- **Bot use:** `recentOrders()` → order status ("mera order kahan hai", "Test Motors ka order kab aayega"; core/customerLookup, agent tools); `punchedAlready()` — before re-sending a punch whose answer was lost, look for an order made since the first try with the same parts.
- **Query:** `order_status=all`, `limit` (8, or 10 for the duplicate check), `buyer_search` (matches the buyer **name**; the bot filters to the right account).
- **Bot reads:** `order_id`, `order_date` (IST, no time zone), `customer_name`, `status`, `do_status`, `odoo_so_name`, `lines[].part_no`.
- **Safe to test?** READ.

### 5.7 Track order — `GET {{host}}/api/orders/track/{order_id}`
- **Login:** sales. **This route is outside `/api/v1`.**
- **Bot use:** `trackOrder()` — the order stage the bot and the dashboard report (delivered, dispatched, out for delivery, packed, picking, cancelled), and the every-30-minutes order-update watcher (core/orderUpdates).
- **Bot reads:** `tracker_status`, `delivery_mode`, `transporter`, `rider_name`, `orders[]`, `lines[]`.
- **Response (spec `TrackOrderResponse`, trimmed):** `{ "input_order_id": 2441, "root_order_id": 2441, "tracker_status": "dispatched", "delivery_mode": "transport", "transporter": "Test Roadways", "rider_name": null, "orders": [], "lines": [ { "order_id": 2441, "order_line_id": 9001, "part_no": "16510M65L10", "quantity": 2, "order_line_status": "packed" } ] }`
- **Safe to test?** READ.

### 5.8 Warehouse dispatches — `GET {{baseUrl}}/warehouse/dispatches[?seller_id=23]`
- **Login:** sales.
- **Bot use:** `dispatchFor()` (transporter, dispatch date, invoice for an order; core/orderUpdates) and `podFor()` (finds the signed bill's `pod_id`; the full list is kept 2 minutes).
- **Bot reads:** `order_id`, `parent_order_id`, `updated_at`, `transporter`, `dispatched_at`, `invoice_no`, `pod_id`, `pod_uploaded_at`, `pod_original_filename`, `pod_outcome_type`, `tracker_status` / `status`. The bot filters by order itself. (Spec response is untyped.)
- **Safe to test?** READ.

### 5.9 Signed bill (POD) — `GET {{baseUrl}}/warehouse/orders/{order_id}/pod/{pod_id}`
- **Login:** sales.
- **Bot use:** `podFor()` — "signed copy of bill" for an agent or customer after delivery.
- **Returns:** a PDF or an image (not JSON). The bot refuses anything that is neither. Reads `content-type` and the filename from `content-disposition`.
- **Safe to test?** READ.

### 5.10 Invoice status — `GET {{baseUrl}}/warehouse/orders/{order_id}/invoice-status`
- **Login:** sales. **Bot use:** `invoiceStatus()` — "bill bana?" (core/customerLookup).
- **Bot reads:** `invoice_no`, `invoice_status`, `odoo_invoice_state`. (Spec response untyped.)
- **Safe to test?** READ.

### 5.11 Bill PDF — `GET {{baseUrl}}/warehouse/orders/{order_id}/confirmed-invoice`, then `.../draft-invoice`
- **Login:** sales. **Bot use:** `invoicePdf()` — the bill sent on WhatsApp (core/customerLookup, core/salesOrder, core/soReview). Confirmed invoice first; if none, the draft.
- **Returns:** `application/pdf`. Anything not starting `%PDF-` is treated as "no bill".
- **Safe to test?** READ.

### 5.12 Delivery challan PDF — `GET {{baseUrl}}/warehouse/orders/{order_id}/challan`
- **Login:** sales. **Bot use:** `challanPdf()` (core/salesOrder). **Returns:** PDF, or `null` if none.
- **Safe to test?** READ.

### 5.13 ERP SO PDF — `GET {{baseUrl}}/odoo/documents/so/pdf?odoo_ref=<Odoo SO name>`
- **Login:** sales.
- **Bot use:** `soPdf()` (core/soReview) — the draft SO sent to the customer after a punch. If `odoo_so_name` is not known yet it reads 5.5 first.
- **Query:** `odoo_ref` = the Odoo SO **name** (e.g. `S00398`). The spec writes the path as `/odoo/documents/{document_type}/pdf` (`so` or `po`).
- **Returns:** PDF. The bot checks the PDF contains the name it asked for: a bare number is read as an Odoo **id** and once returned another customer's SO.
- **Safe to test?** READ.

### 5.14 Portal user for a mobile — `GET {{baseUrl}}/PUSH_ORDER/order-for-user?mobile=9000000000`
- **Login:** sales. **Bot use:** `userForMobile()` (customerBot) — which portal user an agent's mobile is, for `actor_user_id` (who sold what). Cached 6 h.
- **Bot reads:** `order_for_user_id`, `username`, `dealer_id`, `dealer_name`. `404` = no user has that mobile (normal).
- **Response (spec):** `{ "status": "ok", "mobile": "9000000000", "order_for_user_id": 1208, "username": "test_sales", "display_name": "Test Agent", "dealer_id": 23, "dealer_name": "BIJWASAN WAREHOUSE" }`
- **Safe to test?** READ.

### 5.15 Advance-order check — `POST {{baseUrl}}/purchase-orders/advance_order_analysis`
- **Login:** sales.
- **Bot use:** `advanceOrderAnalysis()` (core/etaAsk) — before an advance order: did this customer get these parts in the last 45 days? Never blocks a booking.
- **Body:** `{ "selected_buyer_id": 1234, "parts": [ { "part_no": "16510M65L10", "part_name": "Oil filter", "quantity": 2 } ] }`
- **Bot reads:** `matches[]` where `requires_action` → `part_no`, `orders[]` where `requires_action` → `order_id`, `ordered_quantity`, `days_since_order`, `order_status` / `delivery_status`, `is_delivered`.
- **Response (spec, trimmed):** `{ "selected_buyer_id": 1234, "customer_name": "Test Motors", "lookback_days": 45, "has_action_required": true, "matches": [ { "part_no": "16510M65L10", "requires_action": true, "orders": [ { "order_id": 2300, "ordered_quantity": 2, "days_since_order": 12, "order_status": "delivered", "is_delivered": true, "requires_action": true } ] } ] }`
- **Safe to test?** READ (a POST that only looks).

## 6. Dealer Portal — Customers & accounts

### 6.1 Customer by mobile — `GET {{baseUrl}}/users/customer/mobile?mobileno=9000000000`
- **Login:** sales.
- **Bot use:** `lookupCustomer()` — **who is writing**: run for every chat (customerBot, core/customers, core/salesOrder). Also `findDuplicate()` — "is this mobile already a customer?" in the new-account form.
- **Bot reads:** `selected_buyer_id` (else `dealer_portal_customer_id`) = the account id orders are punched for, `home_branch_dealer_id`, `name`, `gst_no`, `odoo_sync_status` (`linked`), `can_call_analyze`, `can_call_confirm`. `404` = not a customer yet. (Spec response untyped.)
- **Response (trimmed):** `{ "selected_buyer_id": 1234, "home_branch_dealer_id": 23, "name": "Test Motors", "gst_no": "07AAAAA0000A1Z5", "odoo_sync_status": "linked", "can_call_analyze": true, "can_call_confirm": true }`
- **Safe to test?** READ.

### 6.2 Search accounts — `GET {{baseUrl}}/accounts/search?customer_name=<name>` / `?customer_mobile=<10 digits>`
- **Login:** sales. The bot waits at most 4 s (`DEALER_PORTAL_ACCOUNT_SEARCH_MS`); `404` or timeout = "nobody found".
- **Bot use:** `searchAccounts()` — an agent orders "for Test Motors"; also beat route, collection reminders, agent groups, dashboard. `searchAccountsByMobile()` — an agent names the customer by phone (core/salesOrder); the bot keeps only exact 10-digit matches because the portal filter is "contains".
- **Bot reads:** `id`, `name`, `address`, `state_name`, `group_name` (the agent), `phone`, `mobile`.
- **Response (spec `AccountResponse[]`, trimmed):** `[ { "id": 1234, "name": "Test Motors", "phone": "9000000000", "mobile": "9000000000", "state_name": "Delhi", "group_name": "Agent Test Agent- 9000000000", "achead2name": "test_sales", "credit_limit": "100000", "credit_days": 1, "balance": "0", "billing_blocked": false } ]`
- **Safe to test?** READ.

### 6.3 Account — `GET {{baseUrl}}/accounts/{account_id}`
- **Login:** admin.
- **Bot use:** `account()` (collection days, customer agent, sales order), `accountPhone()` (tell the customer their discount was approved), `dealerIdForAccount()` (its `odoo_partner_id` finds the DEALER id discount rules use).
- **Bot reads:** `name`, `phone` / `mobile`, `odoo_partner_id`, plus the profile fields (may be wrapped in `data`).
- **Safe to test?** READ.

### 6.4 Credit control — `GET {{baseUrl}}/accounts/{account_id}/credit-control`
- **Login:** sales (see note).
- **Bot use:** `creditControl()` — why an order is blocked (money owed vs. "one order already open"), collection days, payment reminders, loss billing (customerBot, core/salesOrder, core/collectionReminders, core/lossPortal, agent collectionDays tool).
- **Bot reads:** `allowed`, `block_reasons`, `credit_limit`, `credit_days`, `collection_days`, `net_receivable_amount`, `uncovered_overdue_amount`, `undispatched_invoiced_amount`, `available_credit_after_pdc`, `bypassed`, `single_order_blocked`. (Spec response untyped; spec also takes an optional `current_order_amount`.)
- **Note:** `dealerPortal.js` defines `creditControl` **twice** in `module.exports` (admin login at line ~1877, sales login at line ~2081). The second wins, so the sales login is what runs.
- **Safe to test?** READ.

### 6.5 PDC balance — `GET {{baseUrl}}/accounts/pdc-balance?account_id=1234`
- **Login:** admin (sales gets `403 "Finance verification access is required"`).
- **Bot use:** `pdcBalance()` (core/cheques) — what the account owes, with cheques received and not yet in Odoo.
- **Bot reads:** the whole row (spec `AccountPdcBalanceResponse`): `name`, `balance`, `pdc_amount`, `available_balance`, `net_receivable_amount`, `customer_outstanding` …
- **Safe to test?** READ.

### 6.6 Cheques — `GET {{baseUrl}}/account-transactions/pdc-management?...`
- **Login:** admin.
- **Bot use:** `pdcCheques()` — one customer's cheques: `customer_id=1234&limit=50&sort_by=posted_date&sort_dir=desc` (customerBot, core/cheques). `pdcChequeList()` — every customer's, filtered (e.g. `status=bounced`, `posted_from=`) with `limit=200`, for the bounce watcher (core/chequeWatch).
- **Bot reads:** `items[]` → `txn_id`, `acc_id`, `pdc_number`, `pdc_amount`, `posted_date`, `cheque_date`, `status` (collected / verified / deposited / cleared / bounced), `bank_name` … (may be wrapped in `data`).
- **Safe to test?** READ.

### 6.7 One cheque — `GET {{baseUrl}}/account-transactions/pdc/{txn_id}`
- **Login:** admin. **Bot use:** `pdcCheque()` — one cheque with its Odoo payment. Defined; no caller outside dealerPortal.js today.
- **Safe to test?** READ.

### 6.8 All customers — `GET {{baseUrl}}/users/customers/list`
- **Login:** sales. Very slow: ~85 s, ~7,500 rows, 3 MB (timeout 180 s).
- **Bot use:** `gstIndex.refresh()` — at boot and every 6 h in the background: which GSTINs are already on the portal (duplicate check in the account form; there is no "is this GSTIN taken" route), and every customer's agent (`core/agentMap`).
- **Bot reads:** `gst_no`, `name`, `group_name`.
- **Safe to test?** READ (heavy — don't loop it).

### 6.9 ⚠️ Create customer — `POST {{baseUrl}}/users/customer/create`
- **Login:** admin.
- **Bot use:** `createCustomer()` (customerBot) — the new-account form on WhatsApp after the Sales Head approves, or an approved Data Entry mail. Credit days are always 1; the request's credit period becomes collection days. "Jammu & Kashmir" is sent as "Jammu and Kashmir", "New Delhi"/"NCR" as "Delhi" (the portal fails otherwise).
- **Body:**
  ```json
  { "name": "Test Motors", "phone": "9000000000", "username": "test_motors_1", "password": "<choose a test password>",
    "email": "test@example.com", "gst_no": "07AAAAA0000A1Z5", "address": "Shop 1, Test Market, New Delhi",
    "credit_days": 1, "credit_limit": 100000, "collection_days": 15, "dealer_category": "B",
    "home_branch_dealer_id": 23, "user_type": "customer", "sales_representative_name": "test_sales",
    "primary_contact_person": "Test Person", "business_type": "Retailer", "city": "New Delhi",
    "state_name": "Delhi", "pin_code": "110001", "pan_no": "AAAAA0000A",
    "destination_latitude": 28.6139, "destination_longitude": 77.209, "remarks": "Contact phone: 9000000001" }
  ```
  `sales_representative_name` must be an active portal **login** (e.g. `rajeev_sales`, not "Rajeev"); the bot finds it via 6.15, else leaves it off. Things with no portal field (contact phone, owner DOB, bank, "GST not verified") go in `remarks`.
- **Bot reads:** `account_id` (else `id` / `dealer_id`). The portal refuses a mobile or GSTIN it already holds.
- **Safe to test?** ⚠️ **WRITE — creates a real account, login and Odoo partner.**

### 6.10 ⚠️ Customer creation request — `POST {{baseUrl}}/finance/approval-requests/customer-creation`
- **Login:** admin. **Bot use:** `createCustomer(fields, { asApprovalRequest: true })` — puts the account in the portal's approval queue instead of creating it. Same body as 6.9 except `dealer_type` replaces `business_type`.
- **Bot reads:** `request_number`.
- **Safe to test?** ⚠️ **WRITE — adds a real approval request.**

### 6.11 ⚠️ Update customer — `PUT {{baseUrl}}/users/customer/{account_id}/update`
- **Login:** admin. **Bot use:** `updateCustomer()` — change only the fields sent (`name`, `phone`, `email`, `gst_no`, `address`, `credit_days`, `credit_limit`, `dealer_category`); `credit_days` is forced to 1. Syncs to Odoo. Defined; no caller outside dealerPortal.js today.
- **Body:** `{ "phone": "9000000000", "address": "Shop 2, Test Market, New Delhi" }`
- **Safe to test?** ⚠️ **WRITE.**

### 6.12 ⚠️ Set collection days — `PUT {{baseUrl}}/accounts/credit-limit/customers/{account_id}`
- **Login:** admin. **Bot use:** `setCollectionDays()` (customerBot, after Arun Sir's OK). Reads 6.4 first and sends the current credit limit back unchanged; reads 6.4 again after to confirm.
- **Body:** `{ "credit_limit": 100000, "credit_days": 1, "collection_days": 15 }`
- **Safe to test?** ⚠️ **WRITE — changes the customer's credit terms.**

### 6.13 Agent mapping — `GET {{baseUrl}}/account/update/customer-agent-mapping?limit=25&q=<name>` · ⚠️ `PATCH .../customer-agent-mapping/{account_id}`
- **Login:** admin.
- **Bot use (GET):** `agentMappingOf()` — whose customer this is (core/agentGroups, core/customerAgent); `agentMappingPage()` — `limit=100&offset=N&q=` for agent-wise customer counts (core/agentCustomers; 100 is the portal cap, timeout 60 s).
- **Bot reads:** `total`, `items[]` → `id`, `Name`, `GroupName`, `AcHead2Name`.
- **Bot use (PATCH):** `setAgentGroup()` — puts a new account under its agent, in the portal's own group format.
- **PATCH body:** `{ "agent_name": "Test Agent", "group_name": "Agent Test Agent- 9000000000" }`
- **Safe to test?** GET is READ. PATCH is ⚠️ **WRITE — moves a customer to another agent.**

### 6.14 Branch mapping — `GET {{baseUrl}}/account/update/customer-branch-mapping?limit=25&q=<name>` · ⚠️ `POST .../customer-branch-mapping/upload`
- **Login:** admin.
- **Bot use (GET):** `homeBranchOf()` — the customer's home branch (Bijwasan 23 / Mansarovar 1078), which decides the stock shown. Reads `items[]` → `AccountId`, `HomeBranchDealerId`, `HomeBranchDealerName`.
- **Bot use (upload):** `setHomeBranch()` — a **multipart** upload, field `file`, of a one-row CSV:
  ```
  AccountId,CustomerName,HomeBranchDealerId,HomeBranchDealerName
  1234,"Test Motors",23,"BIJWASAN WAREHOUSE"
  ```
  Then reads the GET again to confirm.
- **Safe to test?** GET is READ. Upload is ⚠️ **WRITE — changes which warehouse serves the customer.**

### 6.15 Dealers — `GET {{baseUrl}}/dealers/` and `GET {{baseUrl}}/dealers/{dealer_id}`
- **Login:** admin.
- **Bot use:** `dealersByPartner()` (all dealers, every 6 h, timeout 120 s) and `dealerIdForAccount()` — discount rules name a **dealer**, a customer is an **account**; the link is the Odoo partner both carry. `assertRuleDealer()` reads one dealer before a rule is written and refuses it if its partner is not the customer's.
- **Bot reads:** `dealer_id`, `dealer_name`, `odoo_partner_id`, `is_active`, `dealer_contact`, `dealer_address`.
- **Note:** `/dealers/{id}` is a different table from accounts — dealer 5678 is not account 5678.
- **Safe to test?** READ.

### 6.16 Sales agent options — `GET {{baseUrl}}/users/customer/sales-agent-options`
- **Login:** admin. Slow (~60 s), read every 6 h.
- **Bot use:** `salesAgentOptions()` / `salesRepLogin()` — the valid sales-representative logins for a new account; also warns on the dashboard about a mistyped agent login.
- **Bot reads:** each row's `username` / `login` (or plain strings).
- **Safe to test?** READ.

## 7. Dealer Portal — Discounts

### 7.1 List rules — `GET {{baseUrl}}/discount-rules/`
- **Login:** admin. Cached 5 minutes; re-read fresh at every punch.
- **Bot use:** `listDiscountRules()` — the customer's discount on quotes and at punch, the dashboard, the discount watcher, "what discount do I have" (`activeDiscounts()`).
- **Bot reads:** `rule_id`, `rule_type`, `dealer_id`, `part_no`, `brand`, `discount_value`, `discount_mode`, `approval_status`, `valid_from`, `valid_to`, `min_qty`, `max_qty`, `is_active`, `rule_name`.
- **Response (spec, one row trimmed):** `{ "rule_id": 3855, "rule_type": "brand", "brand": "CARTRENDS", "dealer_id": 5678, "discount_mode": "percent", "discount_value": 12, "approval_status": "APPROVED", "valid_from": "2026-10-20", "valid_to": "2027-03-31", "is_active": true, "requested_by_username": "test_sales" }`
- **Safe to test?** READ.

### 7.2 ⚠️ Create rule — `POST {{baseUrl}}/discount-rules/`
- **Login:** the **agent's own login** when the bot holds it (so the portal shows him as the requester); on 401/403 or no login, admin.
- **Bot use:** `createDiscountRule()` (customerBot) — the discount a new account's agent sets up, created once the account is approved. Brand discounts are % only.
- **Body:**
  ```json
  { "rule_type": "brand", "brand": "CARTRENDS", "dealer_id": 5678, "discount_mode": "percent",
    "discount_value": 12, "is_active": true, "valid_from": "2026-10-20", "valid_to": "2027-03-31",
    "priority": 10, "rule_name": "Test Motors - CARTRENDS 12%",
    "rule_metadata": { "odoo_partner_id": 4321, "account_id": 1234 } }
  ```
  The bot refuses to send it unless `rule_metadata.odoo_partner_id` matches the dealer (6.15).
- **Bot reads:** the created rule (`rule_id`, `approval_status`).
- **Safe to test?** ⚠️ **WRITE — a real discount for a real customer once approved.**

### 7.3 ⚠️ Update rule — `PUT {{baseUrl}}/discount-rules/{rule_id}`
- **Login:** admin. **Bot use:** `updateDiscountRule()` (customerBot) — only the fields sent change.
- **Body:** `{ "discount_value": 10 }`
- **Warning:** **any** change sends the rule back to PENDING — even a REJECTED one — and only a Super Admin can review it.
- **Safe to test?** ⚠️ **WRITE.**

### 7.4 ⚠️ Review (approve / reject) rule — `POST {{baseUrl}}/discount-rules/{rule_id}/review?action=approve`
- **Login:** approver (Super Admin); falls back to admin, which gets `403 "Only Super Admins can review requests"`.
- **Bot use:** `reviewDiscountRule()` / `approveDiscountRule()` — after the Sales Head's "OK DSC-…", so the rule goes live. **No body.** The spec does not list the `action` values, so the bot tries `approve`, `APPROVE`, `APPROVED` (or `reject`, `REJECT`, `REJECTED`) in turn. No caller outside dealerPortal.js today.
- **Bot reads:** `approval_status`.
- **Safe to test?** ⚠️ **WRITE — puts a discount live.**

## 8. Dealer Portal — Loss billing

### 8.1 ⚠️ Raise a loss-billing request — `POST {{baseUrl}}/finance/approval-requests`
- **Login:** sales (the admin login is refused). No automatic retry.
- **Bot use:** `requestLossApproval()` (core/lossPortal) — a punch refused with `LOSS_BILLING_DETECTED` goes to the portal for approval.
- **Body:**
  ```json
  { "dealer_id": 1234, "user_id": 1838, "reason": "Loss Billing detected",
    "remarks": "Loss billing on ORD-TEST-1",
    "lines": [ { "part_no": "16510M65L10", "part_name": "Oil filter", "quantity": 2, "unit_price": 80 } ] }
  ```
  `dealer_id` is the customer's **account** id; `user_id` the user the order is punched as (left off when unknown).
- **Bot reads:** `request_number`, `status`.
- **Safe to test?** ⚠️ **WRITE.**

### 8.2 List requests — `GET {{baseUrl}}/finance/approval-requests/?limit=100`
- **Login:** sales.
- **Bot use:** `lossApprovalStatus()` (approved yet?) and `lossRequestFor()` (find the request by the order id in its remarks).
- **Bot reads:** `request_number` / `request_id` / `id`, `status` / `approval_status`, `remarks`, `rejection_reason` / `remarks_by_approver` / `reject_reason` (list may be under `items`, `data`, `results` or `requests`).
- **Safe to test?** READ.

## 9. Dealer Portal — Parts & catalogue

### 9.1 ⚠️ Create part — `POST {{baseUrl}}/parts/create-part`
- **Login:** admin. **Bot use:** `createPart()` (core/partApprovals) — an approved Inventory Creation request. An MRP change is **not** done here (that would overwrite the part).
- **Body:**
  ```json
  { "part_no": "TEST-PART-001", "part_name": "Bumper | Front | Test Car", "brand": "CARTRENDS",
    "attribute_desc": "Bumper | Front | Test Car", "attribute_quantity": "1",
    "attribute_country_origin": "India", "hsn_code": "87081090", "gst_percent": 28, "mrp": 1500 }
  ```
- **Safe to test?** ⚠️ **WRITE — adds a real catalogue part.**

### 9.2 Brands — `GET {{baseUrl}}/parts/brands?q=cartrend&limit=20`
- **Login:** sales. **Bot use:** `listBrands()` (customerBot, core/discountCheck) — spell a brand the way the portal does before a brand rule. **Bot reads:** a list of strings (or `brand` / `name` / `value`).
- **Safe to test?** READ.

### 9.3 Part status — `GET {{baseUrl}}/masterpurchase/part-status/{part_no}`
- **Login:** sales. **Bot use:** `partStatus()` (core/customerLookup, core/partApprovals) — one part's purchase orders, sales orders and stock. Whole answer passed on. (Spec response untyped.)
- **Safe to test?** READ.

### 9.4 ETA mapping — `GET {{baseUrl}}/eta-mapping?partNo=16510M65L10&limit=20`
- **Login:** sales. **Bot use:** `etaMapping()` (core/advanceOrders) — when an out-of-stock part is expected.
- **Bot reads:** the rows (spec: `partNo`, `voucher_no`, `Date`, `status`, `mappedEta`, `eta`, `grnDate`, `name`).
- **Safe to test?** READ.

### 9.5 Out of stock — `GET {{baseUrl}}/out-of-stock/`
- **Login:** sales, timeout 60 s. **Bot use:** `shortages()` (core/customerLookup) — the shortage list; the bot filters by customer (the portal's `search` did not match names).
- **Bot reads:** rows (spec: `part_no`, `part_name`, `customer_name`, `requested_qty`, `available_qty`, `shortfall`, `status`, `order_id`).
- **Safe to test?** READ.

### 9.6 Incoming shipments — `GET {{baseUrl}}/warehouse/incoming-shipments[?seller_id=23]`
- **Login:** sales. **Bot use:** `incomingShipments()` (core/customerLookup) — goods on the way in.
- **Bot reads:** `po_no`, `supplier`, `eta`, `item_count`, `status`.
- **Safe to test?** READ.

## 10. Dealer Portal — Vendors

### 10.1 ⚠️ Create vendor — `POST {{baseUrl}}/users/vendor/create`
- **Login:** admin. **Bot use:** `createVendor()` — vendor account + login + Odoo. Defined; no caller outside dealerPortal.js today.
- **Body:** `{ "vendor_name": "Test Vendor", "phone": "9000000002", "username": "test_vendor_1", "password": "<choose a test password>", "gst_no": "07AAAAA0000A1Z5", "address": "Test Industrial Area, Delhi", "credit_days": 30, "user_type": "vendor", "also_add_as_customer": false }`
- **Bot reads:** `account_id` / `id` / `dealer_id`.
- **Safe to test?** ⚠️ **WRITE.**

## 11. Dealer Portal — Users

### 11.1 All users — `GET {{baseUrl}}/users/?limit=5000`
- **Login:** admin, timeout 120 s, read every 6 h.
- **Bot use:** `allUsers()` → `userIdForLogin()` (an agent's own user id, so his order goes on his user), `staffUserForMobile()` (the staff user for `actor_user_id`), `usernameTaken()` (pick a free username for a new account).
- **Bot reads:** `user_id`, `username`, `user_type`, `phone`, `status`.
- **Safe to test?** READ.

---

## 12. ProcureHub (purchase bot)

`src/integrations/procureHub.js`, called from `core/etaAsk.js`. Base `{{procureHubUrl}}`, header `X-Api-Key`. ProcureHub is the purchase bot on +91 92170 30414: the sales bot gives it the list by **API** (never a WhatsApp text — the two bots would answer each other), it asks vendors on WhatsApp, and the sales bot polls for the answer.

| Method + path | Function / use | Body | Bot reads | Safe? |
|---|---|---|---|---|
| `POST /api/advance-orders` | `createAdvanceOrder()` — ask vendors when out-of-stock parts can come | `{ "external_ref": "ORD-TEST-1-ADV", "source": "autoflow", "customer": { "portal_id": 1234, "name": "Test Motors", "phone": "919000000000" }, "requested_by": "Test Agent", "lines": [ { "part_number": "16510M65L10", "part_name": "Oil filter", "qty": 2 } ] }` | `id`. Same `external_ref` twice returns the first order. | ⚠️ WRITE — real vendors get WhatsApp messages |
| `GET /api/advance-orders/{id}` | `getAdvanceOrder()` — polled for the answer | — | `status` (asking / quoted / no_vendor / confirmed / cancelled), `lines[]` → `id`, `part_number`, `qty`, `status`, `available_qty`, `eta_date`, `tat_days` | READ |
| `POST /api/advance-orders/{id}/confirm` | `confirmAdvanceOrder()` — customer accepted; order from the vendors who have it | `{ "line_ids": [1, 2] }` (or `{}`) | — | ⚠️ WRITE — places purchase orders |
| `POST /api/advance-orders/{id}/cancel` | `cancelAdvanceOrder()` | `{}` | — | ⚠️ WRITE |

## 13. GST lookup (gstinapi.in)

`src/integrations/gst.js`. **`GET {{gstApiUrl}}/{gstin}`** with header `x-api-key: {{gstApiKey}}`. Note: there is **no `/api`** in the path.
- **Bot use:** `lookup()` — fills the new-account form from a GSTIN (typed, or read off a photo/PDF by Gemini first). A 0-for-O typo is repaired only when the check digit agrees. Answers kept 24 h so a retry costs nothing.
- **Bot reads:** `data.gstin`, `trade_name`, `legal_name`, `status` (must be Active), `taxpayer_type`, `business_constitution`, `address`, `city` (or `address_details.locality` / `city`), `state_code`, `pincode`, `registration_date`; top-level `credits_remaining`, `success`. `404` = not on the GST database. The API sends the string `"null"` for empty fields.
- **Response (trimmed):** `{ "success": true, "credits_remaining": 950, "data": { "gstin": "07AAAAA0000A1Z5", "trade_name": "TEST MOTORS", "legal_name": "TEST PERSON", "status": "Active", "state_code": "07", "city": "New Delhi", "pincode": "110001" } }`
- **Safe to test?** READ — but **each real lookup costs a paid credit** (a GSTIN that does not exist is not charged).

## 14. Vahan — vehicle by number plate (Cashfree)

`src/integrations/vahan.js`. **`POST {{vahanUrl}}`** (default `https://api.cashfree.com/verification/vehicle-rc`), headers `x-client-secret` and `x-client-id`.
- **Bot use:** `lookup()` — a customer sends a number plate; the bot learns maker, model, variant, fuel and year so they can ask for a part without its number.
- **Body:** `{ "vehicle_number": "DL01AB1234", "verification_id": "ct-1760900000000" }`
- **Bot reads:** only the six car fields (several possible field names accepted, since the live shape was not yet seen). **The owner's name and address are dropped before anything is logged or stored.**
- **Errors:** `403 ip_validation_failed` until the server's IP is whitelisted at Cashfree.
- **Safe to test?** READ — but **paid per call**. With no key set the bot uses `data/mock-vehicles.json`.

## 15. Odoo ERP

`src/integrations/odoo.js`. **`POST {{odooUrl}}/jsonrpc`** — `{{odooUrl}}` is the **origin** (no `/odoo` path; `/odoo/jsonrpc` returns HTML). Every call is JSON-RPC:

```json
{ "jsonrpc": "2.0", "method": "call", "id": 1,
  "params": { "service": "object", "method": "execute_kw",
              "args": ["<db>", 2, "<api key>", "account.move", "search_read", [[["partner_id", "=", 4321]]], { "fields": ["name"], "limit": 6 }] } }
```

| Call | Function / use | Safe? |
|---|---|---|
| `common.authenticate(db, user, key)` | `login()` — gives the `uid` (`result`) | READ |
| `res.partner.read` (`name`, `total_due`, `total_overdue`) + `account.move.search_read` | `ledger()` — what the customer owes and the open bills behind it | READ |
| `account.move.line.read_group` + `search_read` (posted, receivable account) | `statement()` — account statement for a date range | READ |
| `account.move.search_read` (invoices / credit notes) | `invoices()`, `creditNotes()` | READ |
| `res.partner.search` (by `vat`, then by phone), `res.country.search`, `res.country.state.search`, **`res.partner.create`** | `ensurePartner()` — the Odoo customer a new account needs; created only if no partner has that GSTIN or phone | ⚠️ WRITE (the create) |

The customer's Odoo partner comes from the portal account's `odoo_partner_id`; nothing is looked up by name. Errors come back as `error.data.message`.

## 16. Shopify & the website (product photos)

`src/integrations/shopify.js`, `src/integrations/siteCatalog.js`. All read-only.

| Method + URL | Function / use | Safe? |
|---|---|---|
| `POST https://{{shopifyStore}}/admin/oauth/access_token` (form: `grant_type=client_credentials`, `client_id`, `client_secret`) | `mintToken()` — a new 24-hour token for every lookup. Reads `access_token`. | READ |
| `POST https://{{shopifyStore}}/admin/api/2025-07/graphql.json` (header `X-Shopify-Access-Token`) | `images()` / `findProduct()` — the website photo of a part: search variants by `sku:<part>`, then products by text; only an exact SKU or "#PART" title counts. siteCatalog also runs a `bulkOperationRunQuery` (then polls `node(id)` and downloads its `url`) for the weekly catalogue. | READ (the bulk query starts a job on Shopify but changes no product) |
| `GET {{siteUrl}}/sitemap.xml` → `sitemap_products_*.xml` | siteCatalog weekly refresh when no Shopify app token is set: part numbers and photo URLs | READ |
| `GET <photo URL>` (cdn.shopify.com, optional `&width=`) | the photo bytes, shown to the customer / used for photo matching | READ |

## 17. Google Gemini (AI)

Base `https://generativelanguage.googleapis.com/v1beta/models/{model}:{method}`. One model is pinned for everything: **`gemini-3.5-flash-lite`** (`src/config.js`). **Every call spends prepaid credit — ask before testing.**

| Method | Where | Purpose | Key sent as |
|---|---|---|---|
| `:generateContent` | `src/core/ai.js` `geminiJson()`, `readGstPhoto()`, `readShopPhoto()`, order photo reader; used by the agent (`src/agent`) and its verifier | understand messages, read order photos / PDFs / GST certificates / shop photos, the agent's replies | `?key=` |
| `:generateContent` | `src/integrations/speech.js` `transcribe()` | voice note → Hinglish text | header `x-goog-api-key` |
| `:generateContent` (with Google search) | `src/agent/tools/web.js` `askGoogle()` | find a part number on the web, from text or a photo | `?key=` |
| `:embedContent`, `:batchEmbedContents` (`gemini-embedding-001`) | `src/core/kb/embeddings.js` | vectors for the self-learning knowledge base | `?key=` |

Minimal body: `{ "contents": [ { "role": "user", "parts": [ { "text": "..." } ] } ], "generationConfig": { "temperature": 0 } }`. Photos go as `{ "inline_data": { "mime_type": "image/jpeg", "data": "<base64>" } }`. The bot reads `candidates[0].content.parts[].text` and `usageMetadata` (for the cost log). 500/502/503/504 are retried; 429 is not.

## 18. Gmail — the Data Entry mailbox

`src/integrations/mailbox.js`. Read-only scope (`gmail.readonly`): the bot cannot change or delete a mail.

| Method + URL | Use | Safe? |
|---|---|---|
| `POST https://oauth2.googleapis.com/token` (form: `client_id`, `client_secret`, `refresh_token`, `grant_type=refresh_token`) | `accessToken()` — reads `access_token`, `expires_in` | READ |
| `GET https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=N&q=<search>` | `fetchRequests()` — find "[Data Entry] … Request" mails | READ |
| `GET https://gmail.googleapis.com/gmail/v1/users/me/messages/{id}?format=full` | read one mail (HTML table of the request) | READ |
| `GET https://script.google.com/...?action=markDone...` (the link inside the mail) | `clickDone()` — ticks "Entry Completed" on the Data Entry dashboard, only after the portal accepted the record | ⚠️ WRITE (marks the request done) |

## 19. Twilio — IVR call

`src/integrations/ivr.js`. Only when `IVR_PROVIDER=twilio`; the default is **mock** (logs, no call).
- **`POST https://api.twilio.com/2010-04-01/Accounts/{sid}/Calls.json`**, Basic auth, form `To=+919000000000`, `From=<Twilio number>`, `Twiml=<Response><Say language="en-IN">…</Say></Response>`.
- **Use:** `call()` — automated voice follow-up.
- **Safe to test?** ⚠️ **WRITE — places a real, charged phone call.**

## 20. WhatsApp Cloud API (Meta)

`src/wa/cloudTransport.js`. Base `https://graph.facebook.com/v23.0`, header `Authorization: Bearer {{waToken}}`. Sends go to `/{{waPhoneNumberId}}/messages`. The bot reads `messages[0].id` from every send (a reply to that message is tied back by this id). Errors: `error.message` + `error.error_data`. Texts over 4096 characters are split.

| Method + path | Function / use | Body (main fields) | Safe? |
|---|---|---|---|
| `POST /{phone-id}/messages` type `text` | `sendText()` — every reply | `{ "messaging_product": "whatsapp", "to": "919000000000", "type": "text", "text": { "body": "…", "preview_url": false } }` | ⚠️ WRITE — real message |
| `POST /{phone-id}/messages` type `template` | `sendTemplate()` — outside the 24-hour window (order updates, reminders) | `{ …, "type": "template", "template": { "name": "order_update", "language": { "code": "en" }, "components": [ … ] } }` | ⚠️ WRITE — charged; fails with 131042 if Meta billing is not set |
| `POST /{phone-id}/messages` type `interactive` | `sendApproval()` (Approve / Reject buttons, id `OK <id>` / `NO <id>`), `sendChoices()` (≤3 buttons, 4–10 as a list) — staff only | `{ …, "type": "interactive", "interactive": { "type": "button", "body": { "text": "…" }, "action": { "buttons": [ … ] } } }` | ⚠️ WRITE |
| `POST /{phone-id}/media` (multipart: `messaging_product`, `type`, `file`) | `sendDocument()` / `sendMedia()` step 1 — upload; reads `id` | — | ⚠️ WRITE (upload only) |
| `POST /{phone-id}/messages` type `document` / `image` / `audio` | step 2 — draft SO, bills, challans, signed bills, photos, forwarded voice notes | `{ …, "type": "document", "document": { "id": "<media id>", "filename": "…pdf", "caption": "…" } }` | ⚠️ WRITE |
| `POST /{phone-id}/messages` `status: read` | `sendTyping()` — blue ticks + "typing…" | `{ "messaging_product": "whatsapp", "status": "read", "message_id": "wamid…", "typing_indicator": { "type": "text" } }` | ⚠️ WRITE (marks the customer's message read) |
| `POST /{phone-id}/groups` | `createGroup()` — reads `group_id` / `id`, `invite_link` | `{ "messaging_product": "whatsapp", "subject": "…", "join_approval_mode": "auto_approve", "participants": [ { "user": "919000000000" } ] }` | ⚠️ WRITE |
| `GET /{phone-id}/groups` | `listGroups()` | — | READ |
| `POST /{phone-id}/messages` `recipient_type: group` | `sendToGroup()` | `{ …, "recipient_type": "group", "to": "<group id>", "type": "text", … }` | ⚠️ WRITE |
| `GET /{media-id}` then `GET <url>` (same Bearer) | `_downloadMedia()` — a customer's photo / voice / PDF; reads `url`, `mime_type` | — | READ |

`WA_WABA_ID` is in config but no call uses it today.

**Incoming:** Meta posts customer messages to the relay (section 21); the bot reads `entry[0].changes[0].value` → `metadata.phone_number_id` (ignored if not ours), `messages[]` (`from`, `id`, `type`: `text`, `image`, `document`, `audio`, `interactive`, `button`…), `statuses[]`. Live typed messages arrive as type `text`.

## 21. Webhook relay (Render)

`relay/server.js` (runs on Render), polled by `src/wa/relayPoller.js`. Base `{{relayUrl}}`.

| Method + path | Who calls / use | Auth | Safe? |
|---|---|---|---|
| `GET /webhook/wa?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` | Meta, once, when the webhook is set up. Answers the challenge if the verify token matches, else 403. | verify token | READ |
| `POST /webhook/wa` | Meta posts every message/status. Checked against `X-Hub-Signature-256` (403 if wrong), then queued (max 500). | Meta signature | ⚠️ WRITE — a valid event is answered by the live bot |
| `GET /pull?lease=1` | the bot, every few seconds. Returns `[ { "id", "ts", "body", "raw", "sig" } ]` and **leases** them for 30 s. Without `lease=1` it hands over **and deletes** the whole queue. | `Authorization: Bearer <relay secret>` (or old `?secret=`) | ⚠️ treat as WRITE — pulling takes messages away from the live bot |
| `POST /ack` `{ "ids": [1, 2] }` | the bot, after handling. Answers `{ "acked": 2 }`; those events are gone for good. | Bearer relay secret | ⚠️ WRITE |
| `GET /` | health: `cartrends-relay ok | queued: N` | none | READ |

---

## Where the code and the OpenAPI spec disagree

The bot works as the code says; these are the gaps. None is known to break anything today.

1. **Commercial analyze** — spec makes `source_branch_dealer_id` **required**; the code sends it only when it knows the customer's home branch (or `DEALER_PORTAL_BRANCH_ID` is set). The spec's optional `mode` (default `price`) is never sent.
2. **Raise loss-billing request** — code posts to `/finance/approval-requests` (no trailing slash); the spec route is `/finance/approval-requests/`. The spec makes `user_id` **required**; the code leaves it off when it has no user id.
3. **List approval requests** — code sends `?limit=100`; the spec has no `limit` (only `scope` and `status_group`), so the portal probably ignores it.
4. **All users** — code sends `/users/?limit=5000`; the spec lists no query parameters for `GET /users/`.
5. **Customer creation request** (`/finance/approval-requests/customer-creation`) — spec makes `email` and `address` **required**; code sends them only when present. Code also sends fields that schema does not have (`sales_representative_name`, `collection_days`, `city`, `state_name`, `pin_code`, `pan_no`, `primary_contact_person`, `remarks`, `user_type`), which the portal will ignore.
6. **Login** — spec `LoginResponse` has no `refresh_token` field (only an open `data` object); the code reads the refresh token from `data.refresh_token` or the top level. The refresh reply (`TokenResponse`) does list it.
7. **Punch / confirm lines** — the code echoes the whole commercial-analyze row, so each line carries keys the spec's `OrderLineCreate` does not have (`mrp`, `discount_percent`, `discount_rule`, `brand`, `hsn_code`, `tax_percent`, `other_branch_qty` …). The spec's own discount fields (`item_discount_per`, `discounted_unit_price`, `discount_rule_id`, `admin_discount_override_percent`) are sent too — that is deliberate (orders went at 0% when only the first spelling was sent, 28 Sep). The spec's `mode` and `bypass_threshold` query parameters are not sent.
8. **Discount review** — `action` is a free string in the spec with no listed values; the code tries three spellings each way.
9. **Untyped responses** — for analyze, commercial-analyze, customer by mobile, credit control, dispatches, invoice status, part status, customer agent/branch mapping, approval requests and customers list, the spec says only `{}`. The fields above come from the code and its notes on live answers.
10. **Search** — the spec has an optional `limit`; the code does not send it.
11. **Analyze** — the spec has an optional `customer_account_id`; the code never sends it (it uses commercial-analyze when the account is known).
12. **Not in the spec as written:** `/odoo/documents/so/pdf` is in the spec as `/odoo/documents/{document_type}/pdf` — the same route.
13. **Inside the code (not the spec):** `creditControl` is defined twice in `dealerPortal.js`'s exports — the second one (sales login) replaces the first (admin login).

---

## How to test in Postman

**Step 1 — get the requests.** Either:
- **(a)** Postman → **Import** → choose `docs/api/cartrends-autoflow.postman_collection.json`. You get every call the bot makes, grouped as in this document, with example bodies; **or**
- **(b)** Postman → **Import** → **Link** → paste `https://vagmine.vagminetech.com/openapi.json`. You get **every** Dealer Portal endpoint (500+), not just the ones the bot uses. You will have to add the Bearer token yourself.

**Step 2 — fill in the variables.** Click the collection → **Variables**. `baseUrl` and `host` are already set. Type your own **test** `username` and `password` (and `adminUsername` / `adminPassword` if you need admin calls). Never save real passwords into a file you share; Postman's "Current value" stays on your machine.

**Step 3 — log in.** Run **"0. Login"**. Its test script saves the token into `{{token}}` (`pm.collectionVariables.set('token', pm.response.json().access_token)`). Run **"0b. Login (admin)"** for `{{adminToken}}`. Requests that need the admin login already use `Bearer {{adminToken}}`. The token lasts about 8 hours; run the login again when you get a 401.

> Logging in from Postman with the **same** user the live bot uses can sign the bot out (the portal allows one session per user). Use a separate test login if you can.

**Step 4 — try a request.** Folders 1–8 are reads and are safe. Change the example ids (account `1234`, order `1001`) to your test customer's.

**WRITE requests — test data only.** Everything in **"⚠️ WRITES — change live data"** really happens: an order is punched into the portal and Odoo, a customer account is created, a discount goes live, a WhatsApp message reaches a real phone, a vendor is asked for stock, a phone call is placed. Use a **test customer, a test order and your own phone number**. **Never run a WRITE on a real customer.** Cancel any test order you punch.

**Paid calls.** GST lookup, Vahan, Gemini, WhatsApp templates and Twilio cost money per call even though they change no data.

---

## Count of endpoints

| Service | Endpoints documented | Postman requests |
|---|---|---|
| Dealer Portal | 53 (2 login + 51 data; 15 of them write) | 60 (5 login, 39 reads, 16 writes) |
| ProcureHub | 4 (3 write) | 4 |
| GST lookup | 1 | 1 |
| Vahan (Cashfree) | 1 | 1 |
| Odoo (JSON-RPC calls) | 5 groups of calls on 1 URL (1 write) | 3 |
| Shopify / website | 4 | 3 |
| Gemini | 3 methods (generateContent, embedContent, batchEmbedContents) | 2 |
| Gmail | 4 (1 write) | 2 |
| Twilio | 1 (write) | 1 |
| WhatsApp Cloud API | 10 uses on 4 paths | 10 |
| Webhook relay | 5 | 5 |
| **Total Postman requests** | | **92 (32 in the WRITES folder)** |
