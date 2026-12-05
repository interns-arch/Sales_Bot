# AutoFlow Sales Bot — Architecture Summary

Short reference, as of 1 Dec 2026. Full evidence, file references and diagrams: [`AUTOFLOW_SALES_BOT_TECHNICAL_DOSSIER.md`](AUTOFLOW_SALES_BOT_TECHNICAL_DOSSIER.md).

## What it does

AutoFlow is Cartrends' WhatsApp sales assistant for B2B auto-parts dealers and for Cartrends' own sales staff. It works in 1:1 chats and in customer WhatsApp groups, and it:

- reads live stock and customer prices from the company **Dealer Portal**;
- builds carts and places sales orders on the portal;
- sends SO and bill PDFs, dispatch updates and stock lists;
- runs approvals (loss billing, discounts, new accounts, agent mapping), with the approver's OK pressed on the portal;
- handles payment proofs and reminders;
- sends daily and weekly reports.

Only the **customer/sales bot** is live. The purchase, warehouse, finance and helpdesk bots are parked.

## Technology stack

| Layer | Technology |
|---|---|
| Runtime | Node.js 22 (CommonJS, no TypeScript) |
| Web server | Express 4.22 |
| LLM | LangChain 1.5 / LangGraph 1.4, Google Gemini `gemini-3.5-flash-lite` (pinned in code) |
| Database | PostgreSQL 17 + pgvector + pg_trgm, via `pg` (no ORM) |
| Business state | One JSON file (`state.json`, about 10 MB) plus about 20 JSON files |
| Scheduling | node-cron, plus about 45 in-process interval timers |
| Documents | pdfkit, xlsx 0.18.5 (vulnerable), Python pdfplumber / PyMuPDF, tesseract.js |
| Frontend | React 18 + Vite 6 + Tailwind 4 dashboard, served by Express |
| Hosting | Docker on one shared AWS EC2 host; the webhook relay is on Render's free plan |
| Tooling | No CI, no test framework, no lint |

## High-level architecture

```mermaid
flowchart LR
  WA[Meta WhatsApp<br/>1:1 number] -->|webhook| RELAY[Render relay<br/>in-memory queue]
  WG[Whapi<br/>group number] -->|webhook| RELAY
  RELAY -->|pull / ack ~2 s| BOT
  subgraph EC2[AWS EC2 shared host]
    BOT[AutoFlow - one Node process<br/>customerBot + LangGraph agent + core + timers]
    STATE[(state.json + JSON files)]
    PG[(Postgres 17 + pgvector<br/>KB, chat log, checkpoints)]
    BOT --- STATE
    BOT --- PG
  end
  BOT -->|stock, price, punch, approvals| PORTAL[(Dealer Portal)]
  PORTAL -->|status / approval push<br/>plain HTTP :3011| BOT
  BOT --> GEM[(Gemini)]
  BOT --> ODOO[(Odoo)]
  BOT --> GMAIL[(Gmail)]
  BOT -->|replies| WA
  BOT -->|group posts| WG
```

It is a **single-process monolith**. There is no message broker and no worker processes. All locks, queues and timers live in memory, so only one instance can run.

## Main components

| Component | Role |
|---|---|
| `bots/customerBot.js` (12.9k lines) | Message handling: routing, desk, payments, approvals, groups |
| `agent/` | LLM customer and staff agents with about 70 tools; output guards against invented facts; `ask_a_person` pauses the turn for a human |
| `core/` (about 195 modules) | Orders and punch, list jobs and cards, approvals, payments, takeover, PDFs, stock lists, reports, portal retry queue |
| `integrations/dealerPortal.js` | Portal client: per-user logins, Cloudflare Access, read cache, concurrency limits, 300 s punch timeout |
| `wa/` | Meta transport, relay poller with per-chat ordering, takeover/hold proxy |
| `console/server.js` | Console on :3010 (reached over an SSH tunnel) and dashboard + portal callbacks on :3011 |
| `relay/server.js` (Render) | Stateless webhook buffer with a pull/ack lease |

## Database overview

**PostgreSQL 17.11** (9.4 GB, 38 tables, 5 foreign keys):
- knowledge base and catalogue index — `bot_parts` has 272k rows;
- chat log;
- conversation-engine tables running in **shadow** mode (they record, they do not act);
- LLM usage;
- order map and order archive;
- **LangGraph checkpoints, about 7 GB, never pruned**.

`_migrations` records only migrations 001–004. The other tables were created by runtime DDL.

**The system of record for live orders, approvals, queues and chat state is `state.json`, not Postgres.** It is rewritten in full on each save, debounced, and silently reset if the JSON is corrupt.

## Important workflows

1. **Part enquiry** — the agent calls portal stock/price tools and replies with a card.
2. **Long list** — a background job produces an "Order punch" card and an "Advance order" card. Unclear parts are asked one at a time.
3. **Order** — draft SO, then the customer's "yes" is checked by a model, then the punch, with double-punch recovery and a retry queue. After the punch, the SO PDF goes out; the bill follows on a portal push.
4. **Advance orders** — the advance order is booked on the portal once the customer agrees.
5. **Approvals** (loss, discount, account, mapping) — the approver says OK on WhatsApp and the bot applies it with the Super Admin portal login.
6. **Payments** — photo classification, collection-group decision, duplicate check, reminders.
7. **Takeover and handback** — the dashboard silences the bot. On handback there is one catch-up reply, and PDFs the team already posted are skipped.
8. **Stock-list mail** — a daily mail is turned into brand PDFs.
9. **Scheduled reports.**

## External integrations

| Service | Use |
|---|---|
| Dealer Portal (Vagmine, behind Cloudflare Access) | Stock, prices, orders, approvals, mapping, PDFs |
| Meta WhatsApp Cloud API | 1:1 chats |
| Whapi.cloud | Customer groups |
| Render relay | Inbound webhooks |
| Google Gemini | Agent, vision, speech, embeddings, web search |
| Odoo (JSON-RPC) | Ledger, invoices, credit notes |
| Gmail REST | Stock-report mail |
| gstinapi.in | GSTIN lookup |
| Cashfree | Vehicle registration (RC) lookup |
| Shopify | Product photos |
| cartrends.in sitemap | Photo catalogue |
| LiteLLM | LLM cost |
| Twilio | Mock in prod |
| SensiBot | Legacy |

## Background jobs

- **node-cron (Asia/Kolkata):** 03:15 order archive, 09:00 morning reports, 10:00 payment reminders, 11:00 and 17:00 restock alerts, 18:00 summaries, 19:00 pendency, 20:00 admin report, 21:00 daily PDF, Monday weekly PDF.
- **Interval loops:** portal retry queue (60 s), stock-list mail (1 min), approvals (5–30 min), cheques and payments (15 min), cart nudges, live holds, takeover (1 min), group memory (3 min), held-message prune (hourly).
- Nothing catches up after downtime except the polled PDF reports.

## Deployment overview

`bash scripts/deploy-ec2.sh` is run from a developer PC:
1. It sends the git-tracked files to the server over SSH.
2. It builds the image on the production host.
3. It keeps two images: n (current) and n-1 (rollback).
4. It waits for the `[boot] ready` log line and rolls back automatically if that does not appear.

`scripts/rollback-ec2.sh` swaps back to n-1.

There is no CI and no staging environment, and the server's compose file differs from the one in the repo.

**Host:** Ubuntu 26.04, 2 vCPU, 7.6 GiB RAM shared with about 38 other containers. Swap is 90% used and the disk is 86% full.

## Top architectural risks

| Risk | Details |
|---|---|
| 1. Webhook signatures not verified in prod (critical, conditional) | `WA_APP_SECRET` is absent on the bot, and approver/admin authority is decided by phone number. If the relay also does not check signatures, messages can be forged. |
| 2. No backups found | Nothing backs up the 9.4 GB database or the `/data` volume, and `state.json` resets silently if corrupt. |
| 3. Over-committed shared host | Heavy swap, a disk 86% full, and builds that run on the production host. |
| 4. Unbounded data growth | 7 GB of LangGraph checkpoints and log/shadow tables with no retention. |
| 5. Fragile inbound path | The Render free-tier relay keeps an in-memory queue of 500, and its group webhooks have no authentication. |
| 6. Duplicate-order risk remains | Punch dedupe is a heuristic. The portal has no idempotency key, and locks live in memory only. |
| 7. Maintainability | A 12.9k-line god module, about 2,000 lazy `require` calls hiding cycles, and overlapping mechanisms (four for human handling, three for order taking). |
| 8. No CI and a known-failing test baseline | About 12 test files always fail, and some tests call paid or live services. |
| 9. Security hygiene | XSS in the legacy `/classic` console, plain-HTTP portal callbacks, plaintext portal passwords, a superuser DB role, xlsx CVEs, shared-key sessions. |
| 10. Scheduler reliability | No job monitoring, no catch-up, and failed reports are marked as done. |

## Important unknowns

- Does the Render relay check webhook signatures (is its `APP_SECRET` set)?
- AWS security-group rules for ports 3010 and 3011, and whether EBS snapshots exist.
- Whether any backup job runs from the root crontab or in AWS.
- The compose project that runs the database (not in the repo), and what the cloudflared tunnel routes.
- Dealer Portal API contract, SLA and idempotency support.
- Actual query performance (`pg_stat_statements` is not installed) and the current test pass rate. Tests were not run, to avoid paid LLM calls.
