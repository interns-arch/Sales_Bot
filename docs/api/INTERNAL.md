# Cartrends AutoFlow — internal API reference

This lists **every HTTP route the bot's own server answers**: what to send, what comes back, and who may call it. The other direction — the outside systems the bot calls — is in [README.md](README.md).

- Read from the code: `src/console/server.js`, `src/console/kbRoutes.js`, `src/console/historyRoutes.js` (24 Oct 2026).
- **No secret is in this file.** Keys are named by their setting only. Every name, mobile and id in the examples is made up (account `1234`, mobile `9000000000`).

**READ** = only looks at data. Safe to try.
**⚠️ WRITE** = changes live data or messages someone on WhatsApp. Try it **only on test data**.

---

## Contents

1. [Ports and who can reach them](#1-ports-and-who-can-reach-them)
2. [Sign-in: the four keys](#2-sign-in-the-four-keys)
3. [Notify API — another app messages a customer](#3-notify-api--another-app-messages-a-customer)
4. [Dashboard](#4-dashboard)
5. [POC — a customer's extra numbers](#5-poc--a-customers-extra-numbers)
6. [Sales agents](#6-sales-agents)
7. [Bot health and AI cost](#7-bot-health-and-ai-cost)
8. [Console sign-in and pages](#8-console-sign-in-and-pages)
9. [WhatsApp webhook](#9-whatsapp-webhook)
10. [Status, simulator and Dealer Portal tools](#10-status-simulator-and-dealer-portal-tools)
11. [Chats, customers and logs](#11-chats-customers-and-logs)
12. [Operator actions (re-send, re-run)](#12-operator-actions-re-send-re-run)
13. [Knowledge base](#13-knowledge-base)
14. [Part-phrase memory](#14-part-phrase-memory)
15. [Imported WhatsApp history](#15-imported-whatsapp-history)
16. [Parked roles (extra bots)](#16-parked-roles-extra-bots)
17. [Errors](#17-errors)
18. [Count of routes](#18-count-of-routes)

---

## 1. Ports and who can reach them

| Port | What runs there | Reachable from | Routes |
|---|---|---|---|
| **3011** (`DASHBOARD_PORT`) | The dashboard **alone**: its page, its key-checked data, and the Notify API. Nothing else; any other path answers `404`. | **Public** on EC2 (`0.0.0.0:3011`) — the team's dashboard address. | Sections 3–7 |
| **3010** (`PORT` / `CONSOLE_PORT`) | The full operations console: everything on 3011 **plus** chats, media, simulator, operator actions, knowledge base. | **Only the server itself** on EC2 (`127.0.0.1:3010`). Reach it through an SSH tunnel or the Cloudflare tunnel. | Sections 3–16 |

> The bot's live WhatsApp messages do not come in on either port: Meta posts them to the relay on Render, and the bot pulls them (README, section 21). The `/webhook/wa` route here is for running without the relay.

## 2. Sign-in: the four keys

| Key | Sent as | Opens | Setting (name only) | Wrong key |
|---|---|---|---|---|
| **Dashboard key** | `x-dashboard-key: <key>` header, or `?key=<key>`, or the `cf_console` cookie (HttpOnly, 12 h) that `/login` or a first good key sets | The dashboard data and, on 3010, the whole console | `DASHBOARD_KEY` | `401 {"error":"sign in with the dashboard key"}`; ten wrong keys in 15 min from one address → `429` for 15 min |
| **Notify key** | `x-api-key: <key>` | `POST /api/notify/customer` only | `NOTIFY_API_KEY` | `401 {"sent":false,"error":"wrong or missing x-api-key"}`; same 10-in-15-min lock |
| **Knowledge token** | `Authorization: Bearer <token>` | `/api/kb/*`, `/api/escalations/*`, `/api/parts/*`, `/api/history/*` (on top of the console sign-in) | `KNOWLEDGE_API_TOKEN` | `401 {"error":"unauthorized"}`; not set → `503`, the routes are **closed** |
| **Meta signature** | `X-Hub-Signature-256: sha256=<HMAC of the raw body>` | `POST /webhook/wa` | `WA_APP_SECRET` | `403` |

If `DASHBOARD_KEY` is not set, the console answers only callers on the server itself, and the dashboard data answers `503`.

---

## 3. Notify API — another app messages a customer

### 3.1 ⚠️ Send a customer the approved template — `POST /api/notify/customer`
- **Ports:** 3010 and 3011 (one fixed public address for the other app).
- **Auth:** Notify key (`x-api-key`). No dashboard key.
- **What it does:** sends the template set in `CUSTOMER_NOTIFY_TEMPLATE` (today `order_update`: "Update on your order {{1}} :{{2}}") to the number. If the customer's 24-hour window is open, a one-line "who we are" text follows; otherwise that line opens the bot's first reply to them. The context given is kept against the number, so their reply reaches the agent with it.
- **Body:**
  ```json
  { "phone": "9000000000",
    "params": ["ORD-12", "dispatched"],
    "name": "Test Motors",
    "context": "Order ORD-12, 4 parts, dispatched by Test Roadways",
    "introduce": true,
    "app": "my-app-name" }
  ```
  `phone` — an Indian mobile, 10 digits, optionally with `91`. `params` — the template's `{{1}}`, `{{2}}` … (max 10, 500 characters each); left out → `[name]`. `context` (or `order`) — words or an object. `introduce: false` skips the intro line. **`app` (or header `x-app-name`) — please always send it: it is how the log says which app called.**
- **Response 200:**
  ```json
  { "sent": true, "to": "919000000000", "template": "order_update",
    "messageId": "wamid.HBgM...", "introduced": "sent" }
  ```
  `introduced` is `sent`, `on first reply` or `skipped`.
- **Errors:** `400` phone not an Indian mobile · `401` wrong key · `429` locked · `502 {"sent":false,"to","error"}` WhatsApp refused (e.g. 131042, Meta billing) · `503` key, template or Cloud API not set.
- **Note:** the number does **not** have to be a customer on the portal — whatever number the app sends is messaged.
- **Safe to test?** ⚠️ **WRITE — a real, charged WhatsApp message.** Your own number only.

---

## 4. Dashboard

### 4.1 Dashboard page — `GET /dashboard`, `GET /dashboard/classic`, `GET /dashboard/llm`
- **Ports:** 3010, 3011. **Auth:** none (the page holds no data; it asks for the key itself). `GET /` redirects to `/dashboard`.
- **Returns:** HTML (the React app; `/dashboard/classic` is the old page). `/app/assets/*` serves its scripts; `/dashboard/xlsx.js` the Excel writer for downloads.

### 4.2 Dashboard data — `GET /api/dashboard`
- **Ports:** 3010, 3011. **Auth:** dashboard key; a good key also sets the console cookie, so the "Console" link needs no second sign-in.
- **Returns:** everything the dashboard shows — customers created, orders, discounts, payments, enquiries, who asked, who approved, where each stands (`core/dashboardData.buildLive()`).
- **Errors:** `401 {"error":"wrong key"}` · `429` · `503` key not set · `500 {"error"}`.
- **Safe to test?** READ.

### 4.3 Shop photo of a new account — `GET /api/dashboard/shop-photo/{requestId}`
- **Auth:** dashboard key. **Path:** `requestId` = `WA-…`.
- **Returns:** the image as a download (`<customer> - shop photo.jpg`). `404` if none kept.
- **Safe to test?** READ.

### 4.4 SO PDF of a punched order — `GET /api/dashboard/order-pdf/{portalOrder}`
- **Auth:** dashboard key. **Path:** the portal order number, e.g. `2441`.
- **Returns:** `application/pdf` (`Order 2441 - SO S00398.pdf`). `404` if Odoo has not made it yet; `502` if the portal did not answer.
- **Safe to test?** READ.

---

## 5. POC — a customer's extra numbers

Secondary WhatsApp numbers kept by hand for a customer, so the bot knows a shop's second phone. **Ports:** 3010, 3011. **Auth:** dashboard key.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/poc/search?q=<name, mobile or GSTIN>` | `q` (3+ characters) | `{ "rows": [ { "id": 1234, "name", "phone", "gst", "address", "state", "agent", "pocs": 1 } ] }` (max 25) | READ |
| `GET /api/poc/list` | — | `{ "accounts": [ … every customer that has extra numbers … ] }` | READ |
| `GET /api/poc/account/{accountId}` | — | `{ "profile": { …row…, "branch", "email", "balance" }, "numbers": [ { "phone", "label", "addedAt", "addedBy" } ] }`; `404` not on portal | READ |
| `POST /api/poc/account/{accountId}/numbers` | `{ "phone": "9000000001", "label": "Owner's son" }` | `{ "ok": true, "numbers": [ … ] }`; `400 {"error"}` if that number is already another customer's | ⚠️ WRITE |
| `DELETE /api/poc/account/{accountId}/numbers/{phone}` | — | `{ "ok": true, "numbers": [ … ] }` | ⚠️ WRITE |

---

## 6. Sales agents

The agents the bot works with. Passwords go in, never come out. **Ports:** 3010, 3011. **Auth:** dashboard key.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/agents` | — | `{ "agents": [ { "phone", "name", "username", "userId", "hasPassword", "salesTeam", "source", "customers": 212 } ], "countsAt", "mappedTotal", "countsLoading", "portalLogins": [ … ] }` | READ |
| `POST /api/agents` | `{ "phone": "9000000000", "name": "Test Agent", "username": "test_sales", "password": "<test>", "userId": 1208 }` — add or change; a blank password keeps the old one | `{ "ok": true, …same as GET… }`; `400 {"error"}` | ⚠️ WRITE |
| `DELETE /api/agents/{phone}` | — | `{ "ok": true, …same as GET… }` | ⚠️ WRITE |
| `GET /api/agents/unassigned` | — | customers with no agent, with the best agents for each by location | READ |
| `POST /api/agents/assign` | `{ "accountId": 1234, "customer": "Test Motors", "agentPhone": "9000000000" }` | `{ "ok": true, … }` or `400 { "ok": false, "why" }` — writes the agent mapping on the portal | ⚠️ WRITE |
| `GET /api/agents/leaderboard?days=30` | `days` 1–90 | how each agent uses the bot: features used, not used, not finished | READ |

---

## 7. Bot health and AI cost

**Ports:** 3010, 3011. **Auth:** dashboard key. All READ.

| Method + path | Response |
|---|---|
| `GET /api/metrics?hours=24` | reply times, model turns and how they ended, portal latency and errors, crashes, for the last 1–720 hours |
| `GET /api/llm-usage?days=7` | Gemini calls, tokens and cost, per day and per purpose |
| `GET /api/llm-usage/calls?limit=50` | `{ "calls": [ … the latest calls … ] }` |
| `GET /api/llm-usage/prompts` | the size of each prompt the bot sends |

---

## 8. Console sign-in and pages

**Port:** 3010 only.

| Method + path | Request | Response |
|---|---|---|
| `GET /login?next=/console` | — | the sign-in page (HTML) |
| `POST /login` | form: `key=<dashboard key>&next=/console` | `303` to `next` with the `cf_console` cookie; `401` wrong key; `429` locked |
| `GET /logout` | — | clears the cookie, `303` to `/login` |
| `GET /`, `GET /console` | signed in | the React console; `/classic` the old one |

Every other console route below needs the sign-in (cookie, or the `x-dashboard-key` header on each call). Without it: `/api/*` answers `401 {"error":"sign in with the dashboard key"}`, pages redirect to `/login`.

## 9. WhatsApp webhook

**Port:** 3010. **Auth:** Meta's own (no dashboard key).

| Method + path | Caller | Request | Response |
|---|---|---|---|
| `GET /webhook/wa?hub.mode=subscribe&hub.verify_token=<token>&hub.challenge=<n>` | Meta, once at setup | query | the challenge if the token matches `WA_VERIFY_TOKEN`, else `403` |
| `POST /webhook/wa` | Meta | Meta's event JSON, signed (`X-Hub-Signature-256`) | `200` at once, handled in the background; `403` if the signature is wrong. ⚠️ A valid event is answered by the live bot. |

---

## 10. Status, simulator and Dealer Portal tools

**Port:** 3010. **Auth:** console sign-in.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/status` | — | `{ "bots": { "customer": { "label", "number", "mode": "CLOUD", "state", "roles" } }, "portalMock": false, "portalEnabled": true, "extraBots": false, "tz": "Asia/Kolkata" }` | READ |
| `POST /api/sim/{bot}/message` | `{ "from": "9000000000", "body": "16510M65L10 2 pcs", "isGroup": false, "chatName": "", "mediaBase64": "<optional>", "mediaMime": "image/jpeg" }` | `{ "ok": true }`; `400` if that bot is live (talk to it on WhatsApp); `404` unknown bot | READ on a simulated bot |
| `GET /api/sim/{bot}/outbox` | — | `{ "outbox": [ … what the simulated bot sent … ] }` | READ |
| `GET /api/portal` | — | `{ "enabled": true, "mock": false, "baseUrl": "https://vagmine.vagminetech.com/api/v1" }` | READ |
| `POST /api/portal/mock-stock` | `{ "rows": [ { "part_no", "name", "quantity", "price", "mrp", "vendor" } ] }` — mock portal only | `{ "ok": true, "count": 1 }`; `400` no rows | Test only |
| `POST /api/portal/analyze` | `{ "lines": [ { "partNo": "16510M65L10", "qty": 2 } ] }` | `{ "resolved": [ … stock and price per line … ] }` — calls the live portal | READ |

## 11. Chats, customers and logs

**Port:** 3010. **Auth:** console sign-in.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/chats?limit=200` | — | `{ "chats": [ { "phone", "chatId", "name", "role": "customer" / "admin" / "sales team" …, "group", "count", "inCount", "last", "lastDir", "at" } ] }` (newest first) | READ |
| `GET /api/chats/{phone}?limit=400` | — | `{ "id", "role", "name", "messages": [ { "dir": "in"/"out"/"note", "kind", "text", "at", "phone", "chatId" } ] }` (oldest first) | READ |
| `GET /api/media/{fileName}` | plain file name only | the photo / voice note / PDF; `400` bad name, `404` none | READ |
| `GET /api/behavior/{phone}?account=1234` | — | `{ "phone", "accountId", "staff", "profile": { … habits … }, "recent": [ { "type", "at", "data" } ] }` | READ |
| `GET /api/customers` | — | `{ "customers": [ … numbers the bot knows … ] }` | READ |
| `POST /api/customers` | `{ "phone", "name" }` | `{ "customer": { … } }`; `400` no phone | ⚠️ WRITE (bot's own list) |
| `GET /api/orders` | — | `{ "orders": [ … the latest 50 ORD-… … ] }` | READ |
| `GET /api/logs` | — | `{ "logs": [ … the latest 120 log lines … ] }` | READ |
| `GET /api/loss?days=7` | — | `{ "days": 7, "lost": [ … asked but not sold … ] }` | READ |
| `GET /api/inquiries` | — | `{ "inquiries": [ … the latest 100 … ] }` | READ |
| `GET /api/knowledge` | — | the exact-wording part phrases | READ |
| `POST /api/knowledge` | `{ "phrase": "swift ka oil filter", "partNo": "16510M65L10" }` | `{ "entry": { … } }`; `400` | ⚠️ WRITE — changes what customers are quoted |
| `GET /api/credit-notes` | — | `{ "creditNotes": [ … latest 50 … ] }` | READ |
| `POST /api/credit-notes` | `{ "customerPhone", "cnNumber", "amount", "reason" }` | `{ "creditNote": { … } }` — sends it to the customer | ⚠️ WRITE |
| `GET /api/cross-sell` | — | `{ "crossSell": { "<part>": ["<part>", …] } }` | READ |
| `POST /api/cross-sell` | `{ "crossSell": { … the whole map … } }` | `{ "ok": true }` | ⚠️ WRITE |
| `GET /api/groups` | — | `{ "groups": [ … WhatsApp groups the bot made … ] }` | READ |
| `POST /api/groups` | `{ "subject": "Test Motors × Cartrends", "customer": "Test Motors", "participants": ["919000000000"] }` | `{ "group": { "id", "invite_link" } }` | ⚠️ WRITE |

## 12. Operator actions (re-send, re-run)

For putting things right by hand. **Port:** 3010. **Auth:** console sign-in (the two `/api/escalations/*` routes need the knowledge token too). **All ⚠️ WRITE** — each one messages real people on WhatsApp or writes to the portal.

| Method + path | Request | Response | What it does |
|---|---|---|---|
| `POST /api/escalations/resend` | `{ "match": "Test Motors" }` | the questions sent | Open part questions of one customer, to the parts helper again |
| `POST /api/escalations/correct` | `{ "held": { "<item>": "<answer>" }, "drop": [ids], "relearn": [ { "phrase", "partNo" } ] }` | what changed | A wrong answer put right |
| `POST /api/approvals/resend` | `{ "to": "9000000000" }` (default: first discount approver) | what was sent | Every open approval sent again |
| `POST /api/approvals/create-approved` | `{ "requestId": "WA-…" or "DSC-…", "by": "<approver's mobile>", "answers": { … optional fixes … } }` | `{ "ok": true, "said": [ … ] }` | An approval whose portal write failed, run again as that approver |
| `POST /api/loss/resend` | `{ "orderId": "ORD-1270" }` | `{ "ok", "result", "status", "soNumber" }`; `404` / `409` already placed | A loss-billing order sent to the portal again |
| `POST /api/beat/send?phones=9000000000,…` | — | `{ "ok": true, "agents": 4 }` | Today's beat route sent now |
| `POST /api/actions/broadcast-offer` | `{ "text": "…" }` | `{ "ok": true, "sentTo": 812 }` | **A message to every customer.** |

---

## 13. Knowledge base

The self-learning answers (Postgres + pgvector). **Port:** 3010. **Auth:** console sign-in **and** `Authorization: Bearer <KNOWLEDGE_API_TOKEN>`. Errors are one word: `500 {"error":"internal error"}`.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/kb/health` | — | database and embedding status | READ |
| `POST /api/kb/search` | `{ "question": "return policy kya hai", "customerId": 1234, "agentId": null }` | what the bot would answer, its score and verdict — **nobody is messaged** | READ |
| `GET /api/kb?status=pending&limit=50&offset=0` | — | `{ "knowledge": [ { "id", "question", "answer", "status", "category" … } ] }` | READ |
| `GET /api/kb/analytics` | — | counts by status, use and hit rate | READ |
| `GET /api/kb/{id}` | — | `{ "knowledge": { … } }`; `404` | READ |
| `POST /api/kb` | `{ "question", "answer", "category", "subcategory", "keywords", "scope", "customerId", "agentId" }` | `201 { "knowledge": { … } }` | ⚠️ WRITE |
| `PUT /api/kb/{id}` | fields to change | `{ "knowledge": { … } }` | ⚠️ WRITE |
| `POST /api/kb/{id}/approve` · `/reject` · `/archive` | `{ "by": "<name>" }` | `{ "knowledge": { … } }` | ⚠️ WRITE — approve puts it in customers' answers |
| `GET /api/escalations?status=open&limit=50` | — | `{ "escalations": [ … ] }` | READ |
| `GET /api/escalations/{id}` | — | `{ "escalation": { … } }` | READ |
| `POST /api/escalations/{id}/answer` | `{ "answer": "…", "by": "<name>", "approve": false }` | `{ "learned": { … } }` — learned as if answered on WhatsApp | ⚠️ WRITE |

## 14. Part-phrase memory

What a person's answer taught the bot, matched by meaning. One wrong row answers every question that means the same thing. **Port:** 3010. **Auth:** console sign-in + knowledge token.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/parts/aliases?limit=100` | — | `{ "stats": { … }, "aliases": [ … learned phrases with their part numbers … ] }` | READ |
| `POST /api/parts/aliases/search` | `{ "phrase": "baleno ka armrest", "threshold": 0.9 }` | `{ "recall": { "partNo", "name", "phrase", "similarity" } }` — or `partNo: null` with `candidates` and a `why` naming the check that refused | READ |
| `DELETE /api/parts/aliases` | `{ "phrase": "…" }` (or `?phrase=`) | `{ "removed", "exact", "note": "forgotten everywhere" }` | ⚠️ WRITE |

## 15. Imported WhatsApp history

Examples and part mappings found in old chats, approved before use. **Port:** 3010. **Auth:** console sign-in + knowledge token.

| Method + path | Request | Response | Safe? |
|---|---|---|---|
| `GET /api/history/imports` | — | `{ "imports": [ … latest 50 … ] }` | READ |
| `GET /api/history/examples?status=&intent=&limit=50&offset=0` | — | `{ "examples": [ … ] }` | READ |
| `GET /api/history/intents` | — | `{ "intents": { "<intent>": count } }` | READ |
| `GET /api/history/mappings?status=&applied=true&limit=200` | — | `{ "mappings": [ … ] }` | READ |
| `POST /api/history/similar` | `{ "question", "customerId", "agentId" }` | `{ "question", "matches": [ … ] }` — shows, never answers | READ |
| `POST /api/history/examples/{id}/approve` · `/reject` · `/archive` | — | `{ "example": { … } }` | ⚠️ WRITE |
| `POST /api/history/mappings/{id}/approve` · `/reject` · `/archive` | — | `{ "mapping": { … } }` | ⚠️ WRITE |
| `POST /api/history/mappings/apply` | — | `{ "applied": n }` — approved mappings into the bot's phrase store | ⚠️ WRITE |

## 16. Parked roles (extra bots)

Only when `ENABLE_EXTRA_BOTS=true` (off in production). **Port:** 3010. **Auth:** console sign-in.

| Method + path | Request | Response |
|---|---|---|
| `GET /api/vendors` | — | `{ "vendors": [ { …, "stock" } ] }` |
| `POST /api/vendors` | `{ "name", "phone", "aliases": [] }` | `{ "vendor": { … } }` |
| `GET /api/pos` | — | `{ "pos": [ … latest 50 … ] }` |
| `GET /api/picklists` | — | `{ "picklists": [ … latest 50 … ] }` |
| `POST /api/actions/{broadcast \| ivr-followup \| invoice-chase \| payment-reminders}` | — | `{ "ok": true }` ⚠️ WRITE |

---

## 17. Errors

| Code | Meaning |
|---|---|
| `400` | A required field is missing or wrong: `{ "error": "…" }` |
| `401` | Wrong or missing key (section 2) |
| `403` | Webhook signature or verify token wrong |
| `404` | Not found, or a path port 3011 does not serve |
| `409` | Already done (e.g. a loss order already placed) |
| `429` | Ten wrong keys in 15 minutes from one address — wait 15 minutes |
| `500` | Failed inside: `{ "error": "…" }` (knowledge routes: `"internal error"` only) |
| `502` | The portal or WhatsApp did not answer or refused |
| `503` | The key or setting this route needs is not set on the server |

## 18. Count of routes

| Group | Routes | Writes | Port |
|---|---|---|---|
| Notify API | 1 | 1 | 3010, 3011 |
| Dashboard (pages + data + downloads) | 8 | 0 | 3010, 3011 |
| POC numbers | 5 | 2 | 3010, 3011 |
| Sales agents | 6 | 3 | 3010, 3011 |
| Health and AI cost | 4 | 0 | 3010, 3011 |
| Console sign-in and pages | 5 | 0 | 3010 |
| WhatsApp webhook | 2 | 1 | 3010 |
| Status, simulator, portal tools | 6 | 1 | 3010 |
| Chats, customers, logs | 20 | 6 | 3010 |
| Operator actions | 7 | 7 | 3010 |
| Knowledge base | 13 | 7 | 3010 |
| Part-phrase memory | 3 | 1 | 3010 |
| Imported history | 12 | 7 | 3010 |
| Parked roles | 5 | 2 | 3010 (off) |
| **Total** | **97** | **38** | |
