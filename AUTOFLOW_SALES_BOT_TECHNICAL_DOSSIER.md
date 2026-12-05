# AutoFlow Sales Bot — Technical Dossier

**Date:** 1 Dec 2026 · **Repository:** `C:\Project\Autoflow-main` (branch `feat/self-learning-knowledge-base`; 877 commits since 18 Sep 2026) · **Live version at time of writing:** `595e7ef`

**Method.** The source code was read and the live EC2 host and database were inspected strictly read-only (`docker ps/inspect/stats`, `df`, `free`, `psql` catalogue queries, key *names* in `.env`). No code, config, data or infrastructure was changed. No tests were run (several call a paid LLM). No secret values appear in this document.

**Labels used throughout**

| Label | Meaning |
|---|---|
| **[V]** | Verified in code (read end to end) |
| **[L]** | Verified on the live server or live database (read-only) |
| **[NV]** | Implemented in code, runtime behaviour not confirmed |
| **[P]** | Partially implemented |
| **[D]** | Documented or planned, not implemented |
| **[U]** | Unknown or not accessible |

File references are `path:line`, relative to the repository root.

---

## Contents

1. [Project overview and business understanding](#1-project-overview-and-business-understanding)
2. [Codebase and repository structure](#2-codebase-and-repository-structure)
3. [Actual system architecture](#3-actual-system-architecture)
4. [Backend deep dive](#4-backend-deep-dive)
5. [Database investigation](#5-database-investigation)
6. [Server and infrastructure](#6-server-and-infrastructure)
7. [Business workflows, traced](#7-business-workflows-traced)
8. [APIs, webhooks and integrations](#8-apis-webhooks-and-integrations)
9. [Background jobs, schedulers and events](#9-background-jobs-schedulers-and-events)
10. [Frontend](#10-frontend)
11. [Security and permissions](#11-security-and-permissions)
12. [Technology stack and dependencies](#12-technology-stack-and-dependencies)
13. [Testing and reliability](#13-testing-and-reliability)
14. [Observability and operations](#14-observability-and-operations)
15. [Architecture and engineering assessment](#15-architecture-and-engineering-assessment)
16. [Important files reference map](#16-important-files-reference-map)
17. [Missing information and verification checklist](#17-missing-information-and-verification-checklist)
18. [Evidence and completeness report (Deliverable C)](#18-evidence-and-completeness-report-deliverable-c)

---

## 1. Project overview and business understanding

### 1.1 What it is

AutoFlow is a **WhatsApp sales assistant for Cartrends**, a B2B auto-parts distributor in India. It answers dealers (garages and retailers) and Cartrends' own sales staff on WhatsApp, in Hinglish. It:

- checks live stock and customer-specific prices on the company's **Dealer Portal**;
- builds carts and places sales orders (**punches**) on that portal;
- delivers the SO and bill PDFs;
- runs approval flows for discounts, loss-making orders, new accounts and agent mapping;
- handles payment proofs and reminders;
- reports to management.

It replaces work the sales desk previously did by hand in WhatsApp chats and groups. **[V]** `package.json:5` describes it as *"multi-agent WhatsApp automation: customer sales, procurement, warehouse, finance and helpdesk bots"*. Only the **customer/sales bot** is live; the other four bots are parked (`ENABLE_EXTRA_BOTS=false` **[L]**).

### 1.2 Users and roles

All roles are decided by **phone number** [V]: `customerBot.isOperator` at `src/bots/customerBot.js:5616` and `core/staffDirectory.whoIsSync`. Anyone not matched as staff is treated as a customer.

| Role | How they use it | How the code identifies them |
|---|---|---|
| **Customer / dealer** | Asks for parts, prices and order status; places orders; sends payment proofs. Uses 1:1 chat or a customer WhatsApp group. | Any number not matched as staff. The portal account is found by phone (`core/customerLookup`). |
| **Sales agent** | Takes orders for customers, sends lists, asks for discounts, creates accounts. | `SALES_TEAM_NUMBERS`, plus `DATA_DIR/sales-agents.json` (dashboard edits) via `core/salesAgents.js:69-98`. Each agent has their own portal login. |
| **Approver — Prateek Sir** (Sales Head) | Approves loss billing, discounts, self-created accounts and agent mapping. Gets reports. | Hard-coded defaults in many `config.js` lists (`LOSS_APPROVER_NUMBERS`, `AGENT_MAPPERS`, …), overridable from the dashboard (`core/approvalRoutes`). His OK is applied on the portal with a **Super Admin** login (`DEALER_PORTAL_APPROVER_*`). |
| **Other approvers** | Account creation (agent-opened) and discount approval. | `ACCOUNT_APPROVER_NUMBERS`, `DISCOUNT_APPROVER_NUMBERS`, per-agent overrides. |
| **Accounts / collection team** | Approve or reject payment proofs in the collection group; handle cheques and credit notes. | `ACCOUNTANT_NUMBERS`, `COLLECTION_GROUP_ID`. |
| **Tez team** | Human team that completes account details in Tez ERP and answers "OK WA-…" cards. There is no Tez API. | Tez team numbers (`customerBot.js:117-118`). |
| **Admins** | Dashboard and console; take over chats; WhatsApp admin commands. | `ADMIN_NUMBERS`, plus dashboard keys `DASHBOARD_KEY` (admin) and `SUPER_ADMIN_KEY` (super). |
| **FYI recipients** | Get notification-only copies. | `FYI_NUMBERS` (`core/fyi.js`). |
| **External systems** | The Dealer Portal pushes order, payment and approval events; other internal apps call `/api/notify/customer`. | `x-api-key` checks (`console/server.js:631-749`). |

### 1.3 Primary business workflows (all traced in §7)

| # | Workflow | Trigger | Outcome |
|---|---|---|---|
| a | Part enquiry | Customer or agent message, photo, voice note or PDF | Stock and price card from the portal |
| b | Long part list | List of 3+ lines (text, photo or PDF) | Background job → "Order punch" card + "Advance order" card; unclear parts asked one by one |
| c | Order punch | "haan" after a draft SO | Sales order on the Dealer Portal (Odoo SO behind it); SO PDF, later the bill |
| d | Advance order | Parts not in stock | Advance order on the portal after the customer agrees |
| e | Approvals | Order below cost (loss), discount request, or a request raised on the portal | Approver's OK is pressed on the portal with the Super Admin login |
| f | Payments | Payment screenshot, UPI or cheque; daily reminders | Collection-group decision; register; held orders released |
| g | New customer account | Agent or customer starts the form | Portal account, Tez card, customer WhatsApp group |
| h | Agent mapping | Prateek Sir asks on WhatsApp | Portal customer→agent mapping changed directly |
| i | Human takeover / handback | Dashboard button | Bot silenced; one catch-up reply on handback |
| j | Staff desk | Agent messages | Staff agent / legacy desk acts for the agent |
| k | Stock lists | Daily warehouse mail | Brand-wise PDFs served on request |
| l | Reports | Cron | PDFs and summaries to managers and agents |

### 1.4 Key business rules (verified in code)

**Prices and stock**
- Stock and price come **only** from the Dealer Portal. The daily stock-list mail is never used as evidence (`core/stockLists`).
- Prices are customer-specific: `priceOf` runs against the customer's portal account. An unregistered number sees MRP only (`config.js:170-176`).

**Placing orders**
- An order is punched only after a draft SO is shown and a later "yes" is classified as yes by a second model (`core/cartDraft`, `core/punchCheck`).
- Only in-stock quantities are punched; the rest becomes an advance-order question (`core/orders.js:350-604`).
- Loss billing: sell price ex-GST below cost + `LOSS_MIN_MARGIN_PERCENT` (2%) needs an approver (`core/lossBilling`).
- Repeat-order warning when the same part was ordered in the last `REPEAT_ORDER_DAYS` (7) (`core/repeatOrder`).

**What the bot must never say**
- Backend words (portal, Odoo, API, server), invented money, IDs or approvals, staff names, cost or loss figures. Enforced by output guards (`agent/index.js:648-705`) and `core/safeText`, `core/teamNames`.
- Credit terms are admin-only. Ledger and balance figures are never sent. Dues are not shared with anyone (`DUE_TO_*` all off, `core/dueShare.js:14-18`).

**Messaging**
- No WhatsApp templates (since 30 Nov): a message to a chat whose 24-hour window is closed is **held for 7 days** and sent when the customer next writes (`core/heldMessages.js:21`).
- A group customer answering our team within 15 minutes is left to the team (`customerBot.js`, live 1 Dec).
- An SO or bill PDF already posted by our staff in the group is not posted again (`integrations/whapi.js`, live 1 Dec).

### 1.5 Automated vs manual

| | Workflows |
|---|---|
| **Fully automated** | Enquiries, cards, punching, PDFs, status updates, reminders, reports, stock lists, held-message delivery |
| **Human in the loop** | Every approval (loss, discount, account, mapping); payment acceptance (collection group); unknown parts ("pata nahi" goes to Prateek Sir); Tez data entry |
| **Manual operations found** | Cancelling duplicate portal orders; correcting portal data; deploying from a developer PC; editing `.env` on the server |

```mermaid
flowchart LR
  C[Customer / Agent on WhatsApp] -->|text, photo, PDF, voice| BOT[AutoFlow bot]
  BOT -->|stock, price| PORTAL[(Dealer Portal)]
  BOT -->|cards, questions| C
  C -->|"haan"| BOT
  BOT -->|punch SO| PORTAL
  PORTAL -->|Odoo SO, invoice| ODOO[(Odoo ERP)]
  PORTAL -->|status push| BOT
  BOT -->|SO / bill PDF, dispatch| C
  BOT -->|approval cards| APP[Approvers]
  APP -->|OK / NO| BOT
  BOT -->|approve with Super Admin login| PORTAL
  C -->|payment proof| BOT -->|collection group| ACC[Accounts team]
```

---

## 2. Codebase and repository structure

### 2.1 Size and language

| Area | Files | Lines |
|---|---|---|
| `src/` (Node.js, CommonJS) | 266 | 87,394 |
| ├ `src/core/` business logic | 195 | 50,462 |
| ├ `src/bots/` | 5 | 13,269 |
| ├ `src/agent/` (LLM agent + tools) | 29 | 9,394 |
| ├ `src/integrations/` | 12 | 6,148 |
| ├ `src/wa/` transports | 6 | 2,948 |
| ├ `src/console/` HTTP + legacy pages | 11 | 2,566 |
| └ `src/pipeline/` | 4 | 1,176 |
| `web/src/` (React dashboard) | 25 | 6,531 |
| `scripts/` (tests, ops, imports) | 175 | 35,485 |
| `migrations/` (SQL up/down) | 42 | 949 |
| `relay/` (Render webhook relay) | 1 | 200 |

### 2.2 Repository tree (generated and dependency folders omitted)

```
Autoflow-main/
├── Dockerfile                 node:22-slim + python3 (pdfplumber, PyMuPDF, litellm)
├── docker-compose.yml         repo copy; the EC2 copy differs (§6)
├── render.yaml                deploys relay/ to Render (free plan)
├── package.json / -lock       dependencies, ~80 npm scripts (mostly test:*)
├── migrations/                001..021 *.sql + *.down.sql (Postgres + pgvector)
├── relay/server.js            stateless webhook relay (Meta / Whapi / SensiBot) with pull/ack lease
├── src/
│   ├── index.js               process entry point (boot sequence)
│   ├── config.js              all configuration (env + hard-coded defaults)
│   ├── store.js               state.json persistence (whole-file, debounced, atomic rename)
│   ├── bots/                  customerBot.js (12,855 lines, live); purchase/warehouse/finance/helpdesk (parked)
│   ├── wa/                    cloudTransport (Meta), relayPoller, transport (factory + takeover proxy), signature, pyMirror
│   ├── pipeline/              route.js (who/where), media.js, shadow.js, understand.js (shadow)
│   ├── agent/                 index.js (customer agent), staff.js, memory.js, verifier.js, prompt.js, tools/*
│   ├── core/                  ~195 domain modules (orders, listJob, partCard, escalation, takeover, payments, …)
│   │   ├── convo/             conversation engine (mostly shadow) + live.js (acting holds)
│   │   ├── kb/                knowledge base (pgvector)
│   │   ├── history/           WhatsApp export import
│   │   ├── parts/             catalogue index + aliases
│   │   └── behavior/          customer events
│   ├── integrations/          dealerPortal, whapi, odoo, mailbox (Gmail), gst, vahan, shopify, ivr, sensibot, speech, siteCatalog
│   └── console/               server.js (Express), kbRoutes, historyRoutes, public/ (legacy pages + built React app)
├── web/                       Vite + React 18 dashboard source (builds into src/console/public/app)
├── scripts/                   148 test-*.js, deploy-ec2.sh, rollback-ec2.sh, migrate.js, watch-data-entry.js, imports, one-offs
└── docs/                      api/ (portal API contracts), reports/, templates/
```

### 2.3 Module responsibilities and status

| Module | Responsibility | Depends on / used by | Status |
|---|---|---|---|
| `src/index.js` | Boot: load state, start HTTP, scheduler, bots, relay poller, warm-ups | everything | Active [V] |
| `src/config.js` | Single config object from env plus many hard-coded defaults (including staff phone numbers) | all modules | Active [V] |
| `src/store.js` | In-memory state mirrored to `DATA_DIR/state.json` | ~all core modules | Active [V] |
| `bots/customerBot.js` | Message handling "god object": routing, desk, payments, approvals, advance orders, groups | core, agent, integrations | Active, oversized [V] |
| `bots/{purchase,warehouse,finance,helpdesk}Bot.js` | Vendor, warehouse, finance and helpdesk bots | `ENABLE_EXTRA_BOTS` | Parked / legacy [V][L] |
| `wa/cloudTransport.js` | Meta Cloud API send/receive, media, webhook parsing, dedupe | customerBot | Active [V] |
| `wa/relayPoller.js` | Pulls inbound events from the Render relay; per-chat queues; burst merge | cloudTransport | Active [V][L] |
| `wa/transport.js` | Transport factory + `watched()` proxy (chat log, takeover, holds) | all sends | Active [V] |
| `wa/pyMirror.js` | Mirrors events to a Python port | — | Off in prod (`PY_MIRROR_URL` unset) [L] |
| `pipeline/route.js` | Staff vs customer, which chats the bot answers | customerBot | Active [V] |
| `pipeline/understand.js`, `shadow.js` | Shadow understanding model (logs only) | — | Off (`AI_SHADOW`) [V] |
| `agent/index.js` | LangChain/LangGraph customer agent, reply guards, rewrite | tools, Gemini | Active [V] |
| `agent/staff.js` | Staff agent (desk tool or full order tools) | staffOrders | Active [V] |
| `agent/tools/*` | ~70 tools (parts, cart, orders, lists, KB, approvals) | core | Active; `collectionDays.js` is dead [V] |
| `core/orders.js` | Carts and the punch (`confirm`) with double-punch guards | dealerPortal | Active [V] |
| `core/listJob.js`, `partCard.js`, `agentPick.js` | Long-list job, cards, one-by-one choice | orders, escalation | Active [V] |
| `core/escalation.js` | Ask a person (Prateek Sir) and resume the agent | agent | Active [V] |
| `core/takeover.js`, `core/convo/live.js`, `core/teamActive.js` | Human handling: hard takeover, soft holds, team-active window | transport | Active [V] |
| `core/convo/*` (engine, intelligence, tasks, memory, …) | Conversation engine writing `bot_conv_*` tables | Postgres | **Shadow** in prod (records, does not act) [L] |
| `core/portalQueue.js` | Durable retry queue for portal writes | dealerPortal | Active [V] |
| `core/orderUpdates.js`, `customerDocs.js` | Status updates, SO and bill PDFs | portal, whapi | Active [V] |
| `core/stockLists.js` | Gmail stock-report → brand PDFs | mailbox, portal | Active [V] |
| `core/scheduler.js` | node-cron jobs | reports | Active [V] |
| `core/kb/*`, `history/*`, `parts/*`, `learning.js` | pgvector knowledge base, history, catalogue, slang | Postgres, Gemini embeddings | Active [V][L] |
| `integrations/dealerPortal.js` | Dealer Portal REST client (3,582 lines) | most of core | Active [V] |
| `console/server.js` | Express servers: console (3010) and dashboard/portal API (3011) | web, portal | Active [V][L] |
| `web/` | React dashboard / console | server.js | Active [V] |
| `relay/server.js` | Render webhook relay | relayPoller | Active [L: responds 200] |
| `scripts/watch-data-entry.js` | Separate data-entry watcher container | — | In repo compose; **not running on the server** [L] |

### 2.4 Structural issues found

- **Oversized modules** [V]:

  | File | Lines |
  |---|---|
  | `customerBot.js` | 12,855 |
  | `dealerPortal.js` | 3,582 |
  | `salesOrder.js` | 2,825 |
  | `customerCreate.js` | 2,445 |
  | `escalation.js` | 2,145 |
  | `staffOrders.js` | 1,561 |
  | `console/server.js` | 1,450 |

- **Circular dependencies hidden by lazy `require()`** [V]. There are about 2,039 in-function requires against 763 top-level ones (333 in `customerBot.js` alone). The layers are inverted:
  - `core/*` requires `agent/*` (for example `listJob.js:32`).
  - `core/heldMessages` and `windowResend` require `bots/*`.
  - `agent/staff` and `tools/staffOrders` require each other.
- **Duplicated functionality** [V]:
  - Customer and staff copies of `take_list`, `parts_from_pdf`, cart tools and `ask_a_person`.
  - Three order-taking paths: the legacy desk (`salesOrder.js`), agent tools, and `soReview`.
  - **Four "a human is handling this" mechanisms**: takeover, convo handover, `teamActive`, and `convo/live` quiet.
  - `enquiries` vs `inquiries`; `conversation` vs `chatLog` vs `convo/engine`.
- **Dead-code candidates** [V]:
  - `agent/tools/collectionDays.js` (wired to no agent).
  - `staffOrders.requestDiscount` (`_retired`).
  - The parked bots, `core/procurement.js`, `config.ivr`, the `ETA_OFFERS` path.
  - The legacy `/classic` console (still served).
- **Stale documentation**: `src/agent/README.md` documents `AGENT_MODEL` and `AGENT_ALLOW_FROM`, which no longer exist [V].

---

## 3. Actual system architecture

### 3.1 Classification

AutoFlow is a **single-process Node.js monolith**: one container, one event loop, with timers and node-cron inside the same process. It depends on a separate **stateless webhook relay** on Render for inbound Meta/Whapi traffic, and on a separate **Postgres + pgvector** container used for the knowledge base, chat log, shadow conversation engine and LangGraph checkpoints.

Business state of record — orders, carts, approvals, chat state, takeovers, queues — lives in **one JSON file** (`state.json`) plus about 20 smaller JSON files in the data volume, **not in Postgres** [V][L].

| Component | Process | Owns |
|---|---|---|
| AutoFlow bot (`cartrends-autoflow`) | one Node 22 process | all logic, timers, HTTP 3010 + 3011, `state.json` |
| Postgres (`cartrends-autoflow-db`, pgvector pg17) | separate container | KB, catalogue index, chat log, `bot_conv_*` shadow tables, LLM usage, LangGraph checkpoints |
| Render relay (`relay/server.js`) | Render free web service | in-memory webhook queue (max 500) |
| Dealer Portal (Vagmine), Odoo, Gemini, Whapi, Meta, Gmail | external | stock, prices, orders, ERP, LLM, groups, messaging, mail |

### 3.2 High-level architecture

```mermaid
flowchart TB
  subgraph Users
    CU[Customers / dealers]
    ST[Sales agents, approvers, accounts]
    AD[Admins - browser via SSH tunnel]
  end
  subgraph Meta[Meta WhatsApp Cloud API]
    WA1[Business number - 1:1 chats]
  end
  subgraph Whapi[Whapi.cloud]
    WA2[Group number - customer groups]
  end
  RELAY[Render relay<br/>relay/server.js<br/>in-memory queue 500]
  subgraph EC2[AWS EC2 - shared Docker host]
    subgraph BOT[cartrends-autoflow container - one Node process]
      RP[wa/relayPoller]
      CT[wa/cloudTransport]
      CB[bots/customerBot]
      AG[agent - LangGraph + tools]
      CORE[core/* domain modules]
      SCH[scheduler + ~45 interval timers]
      HTTP[console/server.js<br/>:3010 console - :3011 dashboard + portal API]
      STATE[(state.json + JSON files<br/>/data volume)]
    end
    PG[(cartrends-autoflow-db<br/>Postgres 17 + pgvector)]
  end
  PORTAL[(Dealer Portal - Vagmine<br/>behind Cloudflare Access)]
  ODOO[(Odoo ERP)]
  GEM[(Google Gemini)]
  GMAIL[(Gmail API)]
  CU --> WA1 & WA2
  ST --> WA1 & WA2
  WA1 -- webhook --> RELAY
  WA2 -- webhook --> RELAY
  RP -- pull/ack every ~2s --> RELAY
  RP --> CT --> CB --> AG --> CORE
  CB --> CORE
  CORE --> STATE
  CORE --> PG
  AG --> GEM
  CORE --> PORTAL
  CORE --> ODOO
  CORE --> GMAIL
  CT -- send --> WA1
  CORE -- group posts --> WA2
  PORTAL -- status / approval push --> HTTP
  AD --> HTTP
  SCH --> CORE
```

### 3.3 Backend module architecture

```mermaid
flowchart LR
  subgraph Transport
    RP[relayPoller] --> CT[cloudTransport]
    WH[whapi integration] --> CT
    TP[transport.watched proxy<br/>chatLog, takeover, holds]
  end
  subgraph Handling
    ADM[core/admin commands]
    ESC[core/escalation replies]
    CB[customerBot.handleMessage]
    RT[pipeline/route]
    MD[pipeline/media]
  end
  subgraph Agent
    AGC[agent/index customer agent]
    AGS[agent/staff staff agent]
    VER[agent/verifier + regex guards]
    TOOLS[agent/tools/*]
  end
  subgraph Domain
    ORD[orders / cartDraft / punchCheck]
    LST[listJob / partCard / agentPick]
    AVL[availability / partHunt]
    APR[lossBilling / lossPortal / portalApprovals / discountSetup]
    PAY[payments / groupPayment / paymentDupes]
    TKO[takeover / convo.live / teamActive]
    DOC[customerDocs / orderUpdates]
    PQ[portalQueue]
  end
  subgraph Integrations
    DP[dealerPortal]
    OD[odoo]
    AI[core/ai Gemini REST]
    MB[mailbox]
  end
  subgraph Persistence
    ST[(store.js state.json)]
    CS[chatState slots]
    KB[(kb/db.js Postgres)]
  end
  CT --> ADM --> ESC --> CB
  CB --> RT
  CB --> MD
  CB --> AGC
  CB --> AGS
  AGC --> VER
  AGC --> TOOLS
  AGS --> TOOLS
  TOOLS --> ORD & LST & AVL & APR & PAY & DOC
  ORD --> PQ --> DP
  AVL --> DP
  APR --> DP
  DOC --> DP
  PAY --> OD
  Domain --> ST & CS
  AGC --> KB
  CB --> TP
```

### 3.4 Request/response lifecycle (inbound customer message)

```mermaid
sequenceDiagram
  participant C as Customer
  participant M as Meta Cloud API
  participant R as Render relay
  participant P as relayPoller (EC2)
  participant T as cloudTransport
  participant B as customerBot
  participant A as Agent (Gemini)
  participant D as Dealer Portal
  C->>M: WhatsApp message
  M->>R: POST /webhook/wa (signature header)
  R->>R: queue (max 500), signature checked only if APP_SECRET set
  P->>R: GET /pull?lease=1 (every ~2 s)
  R-->>P: events (raw body + signature)
  P->>P: signature check only if WA_APP_SECRET set (NOT set in prod)
  P->>P: per-chat promise chain, burst merge 2.2-6 s
  P->>T: handleWebhook
  T->>T: seen.claim(wamid) dedupe, media download
  T->>B: admin -> escalation -> handleMessage
  B->>B: route.forBot, takeover/hold checks, role routing
  B->>A: askAgent (limiter 6 slots, 150 s deadline)
  A->>D: tools: analyze / price / search
  A-->>B: reply
  B->>B: AI check + regex guards; one rewrite if stopped
  B->>M: POST /messages (bubbles)
  M->>C: reply
  P->>R: POST /ack
```

### 3.5 Database interaction architecture

```mermaid
flowchart LR
  subgraph Process[Node process]
    MOD[core modules] -->|mutate in memory| MEM[store state object]
    MEM -->|debounced 150 ms, max 2 s<br/>writeFileSync tmp + rename| SJ[(state.json ~10 MB)]
    MOD -->|tmp + rename| JF[(~20 JSON files in /data)]
    MOD -->|append| JL[(logs/*.jsonl, shared/chats.jsonl,<br/>approvals.jsonl, payments.jsonl)]
    MOD -->|kb/db.query: never throws,<br/>30 s cooldown| POOL1[pg Pool max 5]
    AGM[agent/memory PostgresSaver] --> POOL2[pg Pool default 10<br/>no timeouts, no error handler]
    CL[chatLog sync every 60 s] --> POOL1
  end
  POOL1 --> PG[(Postgres 17 - 38 tables, 9.4 GB)]
  POOL2 --> PG
```

### 3.6 Background-job and event processing

See §9.2 for the full flowchart. In summary: inbound events (relay pull, or direct `/webhook/wa`), inbound portal pushes (`/api/portal/*`), node-cron jobs and about 45 `setInterval` loops all run in the same process and write to the same in-memory state. There is no queue or broker. The only durable work queue is `state.portalQueue` (`core/portalQueue.js`).

### 3.7 External integration architecture

See §8.2.

### 3.8 Deployment architecture

```mermaid
flowchart TB
  DEV[Developer PC - Windows<br/>git worktree + bash scripts/deploy-ec2.sh] -->|tar of git ls-files over SSH| SRC[~/cartrends-autoflow on EC2]
  SRC -->|docker compose build autoflow| IMG[image cartrends-autoflow:kb<br/>+ :rollback + v-sha tags]
  IMG --> CTR[container cartrends-autoflow<br/>1 GiB, 1.5 CPU, restart unless-stopped]
  CTR --- VOL1[(volume autoflow-data /data)]
  CTR --- VOL2[(volume autoflow-shared /shared)]
  CTR ---|network autoflow-kb_default| DB[cartrends-autoflow-db<br/>pgvector pg17, 127.0.0.1:5433]
  RENDER[Render free web service<br/>relay/ auto-deployed from GitHub main] -.pull/ack.- CTR
  subgraph Host[EC2 Ubuntu 26.04, 2 vCPU, 7.6 GiB RAM, 96 GB disk 86% used]
    CTR
    DB
    OTH[~38 other containers: ProcureHub, dealer_sync, wattsup, caddy, cloudflared ...]
  end
```

### 3.9 Where things live

| Concern | Where it lives |
|---|---|
| **Business logic** | `src/core/*` and, unfortunately, a large part of `bots/customerBot.js` |
| **Validation** | Scattered. Portal answers are trusted as truth. Outbound text is validated by the agent output guards. Form inputs are validated in `customerCreate` (`isOwnQuestion`, `businessTypeOf`). There is no schema validation library. |
| **Transactions** | Essentially none for business state (JSON file). In Postgres only `kb/repository.supersede` and migrations use a transaction (`kb/db.js:86-108`). |
| **Data flow** | WhatsApp → relay → poller → transport → bot → agent/tools → portal → state.json → WhatsApp |

---

## 4. Backend deep dive

### 4.1 Platform

| Item | Value |
|---|---|
| Language | JavaScript (CommonJS), no TypeScript, no linter config in the repo [V] |
| Runtime | **Node 22.23.3 in the container** [L] (`FROM node:22-slim`). The developer PC runs Node 24.21.0. |
| HTTP framework | Express 4.22.2 [V] + `compression`, `swagger-ui-express` |
| Python helpers in the image | pdfplumber 0.11.4, PyMuPDF 1.24.10 (PDF reading), litellm 1.102.4 (LLM cost) (`Dockerfile`) |

### 4.2 Startup (`src/index.js:30-181`) [V]

1. `store.load()`, `salesAgents.load()`.
2. Log which bots are LIVE or SIMULATION and whether the portal is LIVE or MOCK.
3. `buildBots()`: only `CustomerBot` unless `ENABLE_EXTRA_BOTS`.
4. `admin.attach`, `escalation.attach` (they claim messages first).
5. `consoleServer.start` (HTTP 3010 and, when `DASHBOARD_PORT` is set, 3011).
6. `scheduler.start` (node-cron jobs).
7. `bot.start()`: `CustomerBot.start` registers about 20 timers.
8. `relayPoller.start` (inbound).
9. Warm-ups: GST index, agent-customer map, takeover boot, Whapi baseline, site catalogue, KB health and hourly embedding backfill, LangGraph checkpointer, LiteLLM ping, chat-log sync.
10. Logs `[boot] ready` — the deploy script's only health signal.

**Crash handling** [V]:
- `unhandledRejection` is logged and the process continues (`index.js:191-195`).
- `uncaughtException` is logged and the process exits with 1 (`:202-207`); Docker restarts it.
- SIGTERM and SIGINT flush `state.json` and exit (`store.js:86-98`).
- **Not done on shutdown:** HTTP servers are not closed, in-flight turns are not drained and nothing is acked to the relay. The relay's 30-second lease redelivers, and `seen` marks interrupted messages as "cut", so the customer is asked to resend [P].

### 4.3 Request handling layers

| Layer | Where | Notes |
|---|---|---|
| Routing (who and where) | `pipeline/route.js:46-79` | Staff detection by phone; group rules |
| Controllers | `console/server.js` route handlers (inline) | No controller/service split |
| "Services" | `core/*` modules exporting functions | Module singletons with module-level state |
| Data access | `store.js` (JSON); `core/kb/db.js` `query()` / `tx()` (pg); per-module JSON files | No ORM, no repository layer for business data |
| Validation | ad hoc | No schema library |
| Response formatting | Text cards (`core/partCard`, `optionCard`), PDFs (`pdfkit`), JSON for the dashboard | — |
| Error handling | try/catch everywhere; `core/plainWhy` and `safeText.clean` keep technical text away from users | — |
| Concurrency | `core/limiter` pools (agent 6, portal pricing 4, analyze 2); per-chat promise chains (relay path only); `orders.inFlight` Set | All in-process |
| Retries | portal 401 re-login; Gemini 5xx retry; `portalQueue` backoff (1→30 min, 3 days); list-job backoff | See §8 |
| Logging | `store.log(tag, msg)` → stdout + `DATA_DIR/logs/YYYY-MM-DD.jsonl` (30 days) | Unstructured messages inside JSON lines |
| Configuration | `src/config.js` reads ~150+ env keys with defaults. The prod `.env` has 256 lines [L]. | Some defaults are real staff phone numbers |

### 4.4 Major modules and how they interact

**`customerBot.handleMessage`** (`customerBot.js:955+`) works through the message in this order:
1. Group logic.
2. `route.forBot`.
3. Held-message flush.
4. Approval words ("OK WA-…", "OK MAP-…").
5. Media reading.
6. Role handlers.
7. `answerCustomer` → `askAgent` (`:6150`), or `askStaffAgent` (`:6064`) for staff.

**`agent/index.js`** builds a LangChain `createAgent`:
- Gemini model `gemini-3.5-flash-lite`, **hard-coded** at `config.js:10`. The `GEMINI_MODEL` env value in prod (`gemini-3.5-flash`) is ignored [V][L].
- At most 10 tool calls per turn.
- A LangGraph `PostgresSaver` checkpointer, with a `MemorySaver` fallback.
- Context: last 20 messages plus a rolling summary.
- `ask_a_person` pauses the graph with `interrupt()`; `core/escalation` resumes it with `Command({resume})`.

**Output guards** (`agent/index.js:610-705`):
- An AI verifier (second model call, 10 s timeout).
- A regex net for: repeated replies, due amounts, invented money, false approval/handoff/order claims, cost talk, backend words, invented IDs.
- A stopped reply gets one rewrite; if that is stopped too, the bot falls back to the tools' own fact text.

**`core/orders.confirm`** is the punch; see §7(c).

**`integrations/dealerPortal`** is the portal client:
- per-identity JWT logins (bot, admin, approver, each agent), with refresh;
- Cloudflare Access headers;
- a 10-minute read cache that is served when the portal is down;
- pricing concurrency limited to 4, analyze limited to 2, with a 502 "brake";
- a punch timeout of 300 s.

---

## 5. Database investigation

### 5.1 Technology

| Item | Value | Evidence |
|---|---|---|
| Engine | **PostgreSQL 17.11** (Debian build) | `select version()` [L] |
| Image | `pgvector/pgvector:pg17` | `docker ps` [L] |
| Extensions | `vector 0.8.6`, `pg_trgm 1.6`, `plpgsql` | `pg_extension` [L] |
| Database / role | `autoflow` / `autoflow` — **the role is a superuser** | `pg_roles` [L] |
| Host / port | Container `cartrends-autoflow-db` on network `autoflow-kb_default`; published on host `127.0.0.1:5433` only | [L] |
| Size | **9.4 GB** | `pg_database_size` [L] |
| Isolation | `read committed` (default); `max_connections` 40 | [L] |
| Driver | `pg` 8.23.0; no ORM | `package.json` [V] |
| Pools | (1) `core/kb/db.js:25-45`: max 5, connect 4 s, statement 60 s, idle-in-tx 10 s, error handler. (2) LangGraph `PostgresSaver.fromConnString` (`agent/memory.js:49-53`): default max 10, **no timeouts, no error listener** | [V] |
| Error policy | `query()` never throws; it returns a fallback and pauses DB use for 30 s after connection errors (`kb/db.js:58-82`) | [V] |
| Monitoring | `pg_stat_statements` **not installed** | [L] |
| Backups | **None found** for this database (host crontab has backup jobs only for other apps) | [L partial: user crontab and `/etc/cron.d` checked, root crontab not] |
| Optional? | Yes: with `DATABASE_URL` empty every module falls back to files or memory (`kb/db.js:21-23`) | [V] |

### 5.2 The system of record is **not** the database

| Data | Store | Evidence |
|---|---|---|
| Live orders, carts, sequence counters, customers, enquiries, open escalations, chat-state slots (39), takeovers, portal retry queue, seen message ids | `DATA_DIR/state.json` (**10.5 MB live**) | `store.js`, [L] file size |
| Sales agents (**including portal passwords in plain text**), agent map, held messages, group memory, learning lessons, report recipients, approval routes, beats, payments held, … | ~20 JSON files in `/data` | §5.6 |
| Approval and payment registers, chat log file, part approvals | append-only files in `/shared` | §5.6 |
| Knowledge base, catalogue index, chat history, conversation-engine shadow data, LLM usage, order map/archive, LangGraph checkpoints | Postgres | §5.3 |

### 5.3 Table inventory (live database, 38 tables) [L + V]

Row counts are `n_live_tup` estimates from the live database. Columns are summarised; the full DDL is in `migrations/NNN_*.sql`.

#### Knowledge base (migrations 001, 009)

| Table | Rows | Size | Purpose | Key columns / constraints | Indexes | Read / written by |
|---|---|---|---|---|---|---|
| `bot_knowledge` | 9 | 1.5 MB | Verified Q&A answers | PK id identity; scope CHECK (global/customer/agent/customer_agent); status CHECK (pending_review/approved/rejected/archived); `embedding vector(768)`; FK `supersedes_id`→self | ivfflat(embedding), (status,scope), GIN(keywords) | `kb/repository.js` |
| `bot_escalations` | 415 | 248 kB | Log of questions sent to a person | status CHECK; FK `knowledge_id`→bot_knowledge; `local_ref` **not unique** | (status,created_at), local_ref | `kb/repository.js:232-285` |
| `bot_knowledge_misses` | 80 | 80 kB | Unanswered questions | — | created_at | pruned after 90 days |
| `bot_slang` | 3 | 168 kB | Slang taught by staff | UNIQUE norm_term; embedding | **hnsw**(embedding) | `learning.js` |

#### History and catalogue (002–004, 007)

| Table | Rows | Size | Purpose | Notes |
|---|---|---|---|---|
| `historical_imports` | 16 | 80 kB | Imported WhatsApp export files | UNIQUE file_hash; `stats` JSONB |
| `historical_chat_examples` | 394 | 4.6 MB | Learned customer→employee examples | FK `import_id`→historical_imports **ON DELETE CASCADE**; UNIQUE content_hash; embedding |
| `historical_part_mappings` | 120 | 152 kB | Phrase→part mappings | UNIQUE (normalized_phrase, normalized_part_no); JSONB competing_parts |
| `bot_parts` | **271,698** | **2.3 GB** | Catalogue index (vector + trigram search) | UNIQUE norm_part_no; ivfflat(embedding); GIN trgm(norm_part_no); **`part_no` not indexed but updated by `WHERE part_no=`** (`parts/index.js:527`); `bot_parts_name_trgm_idx` is actually a btree on `lower(name)` |
| `bot_parts_imports` | 1 | 48 kB | Catalogue import log | file_hash not unique |
| `bot_part_aliases` | 88 | 2 MB | Taught phrase → part | UNIQUE norm_phrase; embedding |

#### Customers and orders (005, 006, 008, plus runtime-created tables)

| Table | Rows | Size | Purpose | Notes |
|---|---|---|---|---|
| `bot_poc_numbers` | 41 | 48 kB | Extra phone numbers per portal account | PK phone |
| `bot_customer_events` | 6,580 | 2.3 MB | Behaviour events | `data` JSONB; type enum enforced in code; no unique key |
| `bot_orders_archive` | 497 | 1.7 MB | Closed orders older than 30 days, moved out of `state.json` | PK id; whole order in `data` JSONB |
| `bot_order_map` | 256 | 96 kB | Bot order ↔ portal order ↔ Odoo SO | **runtime DDL only** (`orderMap.js:25-37`) |
| `bot_llm_calls` | 110,878 | 20 MB | LLM call cost and tokens | **runtime DDL only** (`llmUsage.js:131-145`); no retention |

#### Chat log and conversation engine (010–021; the engine runs in **shadow** in prod)

| Table | Rows | Size | Notes |
|---|---|---|---|
| `bot_chat_messages` | 74,658 | 52 MB | PK `uniq` sha1; `e` JSONB; grows forever; dashboard aggregates the whole table (`chatLog.js:539-551`) |
| `bot_conv_threads` | 4,747 | 5.4 MB | Threads per chat; JSONB parts/unresolved/participants |
| `bot_conv_messages` | 37,542 | 31 MB | FK `thread_id`→threads ON DELETE SET NULL |
| `bot_conv_insights` | 16,938 | 11 MB | Per-message intent; no FK |
| `bot_conv_tasks` | 2,321 | 2.7 MB | Tasks; JSONB parts/facts |
| `bot_conv_task_links` | 37,487 | 14 MB | FK `task_id`→tasks |
| `bot_conv_decisions` | 16,403 | 7 MB | Per-message decisions |
| `bot_conv_held` | 80 | 112 kB | Messages held for later; UNIQUE msg_id — **acted on** by `convo/live` `waiting` |
| `bot_conv_promises` | 278 | 240 kB | Staff promises tracked; UNIQUE msg_key — acted on (`promises`) |
| `bot_customer_memory` | 1,412 | 880 kB | Facts per customer; UNIQUE (customer_id, kind, key) |
| `bot_customer_discussions` | 0 | 24 kB | Embedded thread summaries (unused) |
| `bot_part_searches` | 2,558 | 3.2 MB | Search audit; UNIQUE (msg_key, asked) |
| `bot_handover_states` / `_events` | 646 / 1,184 | 656 / 768 kB | Handover model; read by `convo/live` `quiet`/`decide` |
| `bot_order_checks` | 1,792 | 2 MB | Order-status checks |
| `bot_loss_cases` / `_events` | 21 / 62 | 104 / 112 kB | Loss cases — **contain cost data** |
| `bot_doc_links` | 941 | 616 kB | Document ↔ order links; query by `order_id` lacks a matching index |

#### Framework tables

| Table | Rows | Size | Notes |
|---|---|---|---|
| `checkpoints` | 181,458 | 262 MB | LangGraph state, 3,139 threads [L] |
| `checkpoint_blobs` | 706,087 | **4.4 GB** | **No retention** ("Nothing is deleted", `agent/memory.js:90`) |
| `checkpoint_writes` | 435,970 | **2.3 GB** | — |
| `checkpoint_migrations` | 5 | — | Library-managed |
| `_migrations` | **4** | — | **Records only 001–004.** Tables from 005–021 exist because modules run the same DDL at runtime (`convo/pgRepo.js:30-80`, `learning.js:131`, …) |

**Totals** [L]:
- 117 indexes.
- **Only 5 foreign keys in the whole schema**: knowledge→knowledge, escalations→knowledge, chat examples→imports, conv messages→threads, task links→tasks.
- No soft deletes. No `updated_at` triggers.

### 5.4 ER diagram (real columns only; dotted lines are not enforced)

```mermaid
erDiagram
  bot_knowledge ||--o{ bot_knowledge : "supersedes_id FK"
  bot_knowledge ||--o{ bot_escalations : "knowledge_id FK"
  historical_imports ||--o{ historical_chat_examples : "import_id FK cascade"
  bot_conv_threads ||--o{ bot_conv_messages : "thread_id FK"
  bot_conv_tasks ||--o{ bot_conv_task_links : "task_id FK"
  bot_conv_messages ||..o| bot_conv_insights : "msg_key (unenforced)"
  bot_conv_messages ||..o| bot_conv_decisions : "msg_key (unenforced)"
  bot_conv_threads ||..o{ bot_conv_tasks : "thread_id (unenforced)"
  bot_conv_threads ||..o{ bot_handover_states : "thread_id (unenforced)"
  bot_loss_cases ||..o{ bot_loss_events : "order_id (unenforced)"
  bot_order_map ||..o| bot_orders_archive : "bot_order_id = id (unenforced)"
  bot_order_map ||..o{ bot_doc_links : "order_id (unenforced)"
  bot_parts ||..o{ bot_part_aliases : "norm_part_no (unenforced)"
  checkpoints ||..o{ checkpoint_blobs : "thread_id (library)"
  checkpoints ||..o{ checkpoint_writes : "thread_id (library)"
  bot_knowledge { bigint id PK
    text scope
    text status
    vector embedding
    bigint supersedes_id FK }
  bot_escalations { bigint id PK
    text local_ref
    bigint knowledge_id FK }
  historical_imports { bigint id PK
    text file_hash UK }
  historical_chat_examples { bigint id PK
    bigint import_id FK
    text content_hash UK }
  bot_conv_threads { bigint id PK
    text chat_key
    bigint customer_id }
  bot_conv_messages { text msg_key PK
    bigint thread_id FK }
  bot_conv_tasks { bigint id PK
    bigint thread_id }
  bot_conv_task_links { text msg_key PK
    bigint task_id FK }
  bot_order_map { text bot_order_id PK
    text portal_order_id
    bigint account_id }
  bot_orders_archive { text id PK
    jsonb data }
  bot_parts { bigint id PK
    text norm_part_no UK
    vector embedding }
  bot_part_aliases { bigint id PK
    text norm_phrase UK
    text norm_part_no }
  bot_loss_cases { text order_id PK
    text state }
  bot_loss_events { bigint id PK
    text dedupe_key UK }
  checkpoints { text thread_id PK
    text checkpoint_id PK
    jsonb checkpoint }
```

**In plain language:**
- The business keys are WhatsApp phone numbers (TEXT), portal account ids (BIGINT), bot order ids (`ORD-n`) and portal order numbers.
- They are joined **by convention only**. `bot_knowledge.customer_id` is a phone number, while `bot_conv_*.customer_id` is a portal account id.
- Orders themselves are not relational. Each order is one JSON object in `state.json` and, after 30 days, a JSONB row in `bot_orders_archive`.

### 5.5 Data access risks

| Risk | Evidence | Status |
|---|---|---|
| Unbounded growth: checkpoints at 7 GB of a 9.4 GB DB, on a disk 86% full | live sizes; no deletion code | [L] high |
| No retention on `bot_chat_messages`, `bot_conv_*`, `bot_llm_calls`, `bot_customer_events` | DB agent review | [V] |
| `UPDATE bot_parts … WHERE part_no=$1` has no index (271k rows) | `parts/index.js:527` | [V] — needs measurement |
| `bot_doc_links WHERE order_id=…` has no usable index | `convo/pgRepo.js:376` | [V] |
| `name ILIKE ANY(...)` has no trigram index on `name` | `parts/index.js:306` | [V] |
| Redundant indexes duplicating UNIQUE constraints | `bot_parts_partno_idx`, `bot_part_aliases_phrase_idx` | [V] |
| ivfflat indexes built on empty tables (lists=100, probes=1) may lose recall | migrations 001-004 | [NV] |
| N+1: `orderArchive.run` inserts one row per order | `orderArchive.js:60-71` | [V] minor |
| No unique key on `bot_knowledge` question, `bot_escalations.local_ref`, `bot_customer_events` | schema | [V] |
| SQL injection | none found; all parameterised; two interpolations use constant names (`orderMap.js:91`, `forget-number.js:150`) | [V] |
| Migration record drift (`_migrations` says 4 applied, 21 exist) | [L] | Medium |
| App role is a Postgres superuser | [L] | Medium |
| `DATABASE_SSL` uses `rejectUnauthorized:false` (not used in prod; DB is on the local Docker network) | `kb/db.js` | Low |

### 5.6 File store inventory (`/data` volume, 267 MB live) [L + V]

| File / folder | Live size | Writer | How it is written | Retention |
|---|---|---|---|---|
| `state.json` | 10.5 MB | `store.js` | Whole-file `writeFileSync(tmp)` + rename, debounced 150 ms / max 2 s, **no fsync, no rotation** | — |
| `state.before-*.json` | 2 × 9 MB | manual scripts | — | manual |
| `metrics/` | 124 MB | `metrics.js` | append | 30 days |
| `logs/YYYY-MM-DD.jsonl` | 44 MB | `store.log` | append | 30 days |
| `shop-photos/`, `site-photos/` | 25 + 5 MB | account forms, catalogue | — | none |
| `site-catalog.json` | 13 MB | `siteCatalog` | tmp + rename | refreshed daily |
| `group-payments-held.json` | 8.6 MB | `groupPayment.js:50` | **in-place (not atomic)** | — |
| `agent-map.json` | 4.5 MB | `agentMap.js` | tmp + rename (sync) | rebuilt ~6 h |
| `held-messages.json` + `held-files/` | — | `heldMessages.js` | tmp + rename, **not in try/catch** | 7 days, 200 per number |
| `sales-agents.json` | small | `salesAgents.js` | tmp + rename; **plain-text portal passwords** | — |
| `group-memory.json`, `learning/*`, `approval-routes.json`, `beats.json`, `report-recipients.json`, … | small | respective modules | mostly tmp + rename | — |
| `/shared/chats.jsonl` (+ archive) | — | `chatLog.js` (**two writers when the data-entry container runs**) | append; rotate at 20 MB; gzip archive | forever |
| `/shared/media/` | — | `chatLog.js` | binary | 8 GB cap |
| `/shared/approvals.jsonl`, `payments.jsonl` | — | registers | append | **unbounded** |

**Key risk** [V]: `store.load()` catches a JSON parse error and starts from `DEFAULT_STATE` (`store.js:44-48`). The next save overwrites the damaged file, so all orders, escalations and queues would be lost **silently**. No automatic backup was found.

---

## 6. Server and infrastructure

### 6.1 Facts (live, read-only)

| Area | Finding | Evidence |
|---|---|---|
| Hosting provider | **AWS EC2** (kernel `7.0.0-1011-aws`); host address appears in `scripts/deploy-ec2.sh:26` | [L] |
| Server type | Single VM, shared Docker host running **~38 containers** for other company apps (ProcureHub, dealer_sync, wattsup, freefounders, refund-automation, asset-portal, …) | [L] `docker ps` |
| OS | **Ubuntu 26.04 LTS** | [L] |
| CPU / RAM | **2 vCPU, 7.6 GiB RAM**; swap 4 GiB with **3.6 GiB used**; load ~1.3 | [L] |
| Storage | Root 96 GB, **83 GB used (86%)**, 14 GB free | [L] |
| Instance type, security group, Elastic IP | not visible from inside the VM | [U] |
| AutoFlow container | `cartrends-autoflow`, image `cartrends-autoflow:kb`, **mem 1 GiB (using ~500 MiB), 1.5 CPU**, `restart: unless-stopped`, json-file logs 10 MB × 3 | [L] |
| Ports | `127.0.0.1:3010` (console), **`0.0.0.0:3011`** (dashboard + portal callback APIs, plain HTTP). From an outside network neither port answered (timeouts), so access is presumably restricted at the AWS level. The rule set is [U]. | [L] |
| Database | `cartrends-autoflow-db` (pgvector pg17), `127.0.0.1:5433`, 1.5 GiB limit (~383 MiB used) | [L] |
| Web server / reverse proxy | **None for AutoFlow.** nginx is installed but `failed` (inactive); Caddy containers belong to other apps. A `cloudflared` tunnel container exists; whether it routes anything to AutoFlow is [U]. | [L] |
| Process manager | Docker restart policy only (no PM2 or systemd for the app) | [L] |
| TLS | None on 3010/3011. Inbound WhatsApp arrives over HTTPS at the Render relay. Outbound calls are HTTPS except ProcureHub (plain HTTP to the host IP). | [L] |
| Inbound webhooks | **Render relay** (free plan; the prod relay URL is a Render `*.onrender.com` host that answers 200); the bot pulls every `WEBHOOK_RELAY_POLL_MS`=1200 (code minimum 2 s) | [L] |
| Domains | Dealer Portal, Odoo and Render hosts only; no AutoFlow domain | [L] |
| Monitoring | No APM, uptime monitor or alerting found for AutoFlow. Other apps have watchdog crons. | [L partial] |
| Backups | **No backup job found for the AutoFlow DB or the `/data` volume** (host cron has `pg-backup.sh` for automate-task and dealer_sync only). EBS snapshots are [U]. | [L partial] |

### 6.2 The server's compose file differs from the repo

The repository's `docker-compose.yml` is **not** what runs. `deploy-ec2.sh` never ships it; the server keeps its own [V][L].

| Item | Repo compose | Server compose (live) |
|---|---|---|
| Memory / CPU | 512 MiB / 0.5 CPU | 1 GiB / 1.5 CPU |
| Port 3011 | not published | `0.0.0.0:3011:3011` |
| Networks | default | default + external `autoflow-kb_default` |
| `dataentry` service | defined | **not defined, not running** |
| `autoflow-db` service | defined | **not in this file**; runs from another compose project (`autoflow-kb`) whose file is not in the repo [U] |

### 6.3 How it runs

| Question | Answer |
|---|---|
| **Start** | `CMD ["node","src/index.js"]` in the container. Env from `.env` (`env_file`), plus `DATA_DIR=/data`, `SHARED_DIR=/shared`, `TZ=Asia/Kolkata`. |
| **Deploy** | `bash scripts/deploy-ec2.sh`, run from a developer PC (§6.4). |
| **Stay alive** | Docker `restart: unless-stopped`. `uncaughtException` exits the process and Docker restarts it. |
| **Inbound traffic** | Meta and Whapi → Render relay → bot pulls. The portal → `:3011/api/portal/*` (plain HTTP). Admins → `:3010` through an SSH tunnel. |
| **DB connection** | `DATABASE_URL` over the Docker network to `cartrends-autoflow-db`. |
| **Instances** | Exactly **one**. Nothing supports more than one (in-process locks, timers, JSON state). |
| **Workers** | No separate worker processes; all background work is in-process. |
| **Logs** | stdout → Docker json-file (30 MB cap), plus `/data/logs/*.jsonl` (30 days). No central log collection. |

### 6.4 Deployment procedure (`scripts/deploy-ec2.sh`) [V][L]

1. Refuses a dirty git tree.
2. Ships `git ls-files` (minus compose, `.env*`, `docs/`) by `tar` over SSH.
3. Tags the running image `:rollback` and `v-<old sha>`.
4. Builds `:kb` on the server (`docker compose build autoflow`).
5. Recreates the container and waits up to 2 minutes for `[boot] ready` with RestartCount 0. Otherwise it restores `:rollback`.
6. Writes `.deploy/current` and `.deploy/previous`; keeps only the n and n-1 image tags.

`rollback-ec2.sh` swaps n and n-1 in seconds.

**Not present:**
- No CI/CD (no `.github`, no pipeline config) [V].
- No staging environment.
- Builds happen on the production host, which is already swapping.
- Several developer sessions deploy from separate worktrees, so whoever deploys last wins. This was observed twice on 30 Nov – 1 Dec, when another session's deploy had to be merged first.

---

## 7. Business workflows, traced

Each workflow lists its trigger, modules, rules, data, external calls, failure handling, idempotency, and whether it is synchronous. All are **[V]** unless marked.

### (a) Part enquiry → stock/price card

| Step | Detail |
|---|---|
| Trigger | Inbound message (text, photo, voice note, PDF) |
| Entry | `relayPoller` → `cloudTransport.handleWebhook` → `customerBot.handleMessage:955` → `answerCustomer:5641` → `askAgent:6150` → `agent.handle` |
| Tools | `find_part` (`core/partHunt`: taught aliases → web → portal → catalogue index), `check_stock_and_price` (`commerce.js:342`) → `availability.resolve` → `dealerPortal.analyze/commercialAnalyze` |
| Rules | Price only via `priceOf` against the customer's account; MRP only for unknown numbers; several fits shown as options, never chosen; option lists must show stock and MRP (`core/optionCard`) |
| Data | Reads the portal (cached 10 min), `state.json` (offered parts, chatState); writes chatState and the Postgres chat log / `bot_part_searches` (shadow) |
| External | Dealer Portal, Gemini (agent + verifier; vision for photos; speech for voice), optionally web search |
| Failure | Model down (402/429/quota) → 10-minute "down" mark, message goes to a person; portal slow → "please wait" line and a second 45 s try; stopped reply → rewrite → facts fallback |
| Duplicates | `seen.claim(wamid)` |
| Sync? | Synchronous within the chat turn (limiter 6, 150 s deadline) |

### (b) Long part list → Order punch / Advance order cards

| Step | Detail |
|---|---|
| Trigger | A list of `LONG_LIST_LINES` or more lines (text, photo, PDF), from a customer or an agent with a customer chosen |
| Entry | `take_list` (`tools/workflows.js:354` or `staffOrders.js:470`) → `core/listJob.start:584`; the turn returns "🔎 N parts check ho rahe hain" |
| Steps | Part numbers added in batches of 30 via `addToOrder` (progress saved per batch) → portal silence handled with 1/2/4/8/15/30-minute retries → named lines via `findParts` → unknown numbers: learned alias → last-digit match → hunt → unsettled items to `agentPick` (agent chat, one at a time) or Prateek Sir (`escalation.askGroup`) → `sendList` → `partCard.punchCards` |
| Output | Card 1 "✅ Order punch" (full, then partial; MRP · % off · final rate × qty = total; totals). Card 2 "📦 Advance order" (partial remainder, other branch with ETA, not in stock). Part name shown only for parts asked by name or by an incomplete number. |
| Persistence | chatState slot `listJobs` (3-day TTL) in `state.json`; resumed 20 s after a restart; jobs over 24 h dropped; sends what it has after 4 h (`overdue`) |
| Duplicates | Per-message-id guard in `take_list`; `start()` overwrites an existing job for the same chat **without checking** [P] |
| Sync? | Asynchronous background job |

```mermaid
sequenceDiagram
  participant U as Customer/Agent
  participant A as Agent
  participant L as listJob
  participant P as Dealer Portal
  participant E as agentPick / Prateek Sir
  U->>A: long list
  A->>L: take_list -> start (saved)
  A-->>U: "N parts check ho rahe hain"
  L->>P: addToOrder batches of 30
  alt portal silent
    L-->>U: once "details aate hi bhejunga"; retry 1..30 min
  end
  L->>E: unsettled parts (one at a time / one grouped ask)
  E-->>L: answers
  L-->>U: Card 1 Order punch + Card 2 Advance order
  U->>A: "haan" -> confirm_order (flow c)
```

### (c) Cart → confirm → punch → SO / bill PDF

**Gates before the punch.** `confirm_order` (`tools/orders.js:~700-997`) or staff `place_order` (`staffOrders.js:847-990`) run, in order:
1. `repeatOrder.question`: warn if the same part was ordered recently. Portal orders, bot orders just placed and held orders all count; 7 days.
2. `cartDraft.send`: the draft SO PDF.
3. `cartDraft.answeredAfter`: only a reply after the draft counts.
4. `punchCheck.check`: a model classifies the reply; only "yes" punches, and no check means no punch.

**`core/orders.confirm`** (`orders.js:350-604`):
1. In-memory `inFlight` lock → `{busy}`.
2. Already confirmed → return the existing SO.
3. No customer, `ORDER_CONFIRM_ENABLED` off (it is **true** in prod [L]), or quote too old → refuse.
4. Fresh `availability.resolve`. Stock changed past `QUOTE_TTL_MINUTES` → `stale`.
5. Punch only in-stock quantities. `lossBilling.checkOrder` → loss path (e).
6. **Cut-punch recovery:** write `punchSentAt` to disk. On a retry, `portal.punchedAlready` adopts a matching portal order instead of punching twice. It matches on customer name, the exact parts set and time, and never adopts an order linked to another bot order.
7. `portal.confirm` once per customer reference (timeout 300 s) → `orderMap.record`.

**After the punch:**
- `confirmSO` runs; on failure it goes to the `portalQueue`.
- The confirmed SO PDF goes through `customerDocs`, once per key for 30 days, to the customer group, or to the customer plus the agent.
- The bill PDF arrives later from `orderUpdates`, via portal push (`ORDER_UPDATES_PORTAL=true` [L]). The 15-minute poll is **off** in prod [L].
- Group posts are skipped if our staff already posted the same SO/bill number in the last 12 h.

**Failures:**

| Failure | What happens |
|---|---|
| Portal down | `portalQueue` `orderPunch` (backoff 1→30 min, up to 3 days, checks `punchedAlready` first) |
| 5xx | `punchAsk` |
| Refusal | Plain-language reason; admins told once |
| Credit limit | `customerStuck` / `overCreditLimit` |
| Slow punch | Finishes in the background (`finishLate`) |

**Idempotency limit:** there is no idempotency key sent to the portal. Detection is a heuristic; see risk R6.

```mermaid
sequenceDiagram
  participant U as Customer/Agent
  participant A as Agent
  participant D as cartDraft + punchCheck
  participant O as orders.confirm
  participant P as Dealer Portal
  participant Q as portalQueue
  U->>A: "order kar do"
  A->>D: repeat warning? draft SO PDF
  D-->>U: Draft SO "Sahi hai?"
  U->>A: "haan"
  A->>D: answeredAfter + model yes?
  D->>O: confirm [inFlight lock]
  O->>P: analyze (fresh stock)
  O->>O: stale / loss / nothing in stock?
  O->>O: save punchSentAt
  O->>P: confirm (punch, 300 s)
  alt portal down
    O->>Q: orderPunch (retry, checks punchedAlready)
    A-->>U: "order save ho gaya"
  else placed
    P-->>O: order + Odoo SO
    A->>P: confirmSO
    A-->>U: SO PDF (customerDocs) + advance question
    P-->>A: later push: invoiced -> bill PDF
  end
```

### (d) Advance orders

| Step | Detail |
|---|---|
| Trigger | Unpunched lines after a punch (`etaConsent`, 3 days), or an enquiry for a part not in stock (`etaInquiry`, 2 days) |
| On "yes" | `customerBot.bookAdvanceNow:11174` → `dealerPortal.advanceOrder` (`:3421`); text plus PDF |
| Loss on an advance order | `<ORD>-ADV` routed to `lossPortal` |
| ProcureHub | **Not called**. The comments say never to call the ProcureHub bot (`etaInquiry.js:4`, `customerBot.js:11096`). ProcureHub feeds vendor stock into the portal on its own. **No procurement workflow is active**; `core/procurement.js` belongs to the parked purchase bot. |

### (e) Discount and loss-billing approvals

**Loss billing:**
1. `lossBilling.check` (sell ex-GST < cost + 2%) → `lossPortal.submit` (`POST /finance/approval-requests`).
2. Approvers are **notified**. Their "OK" on WhatsApp approves on the portal with the Super Admin login (`DEALER_PORTAL_APPROVER_*`) and reads the result back. An HTTP 500 that actually approved is tolerated.
3. `lossPortal.poll` (every 10 min) punches approved orders and tells the agent about rejected ones.
4. Portal not reachable → `lossQueued` + `portalQueue` `lossSubmit`.

**Requests raised on the portal:**
- `POST /api/portal/loss-approval` and `/discount-approval` (`x-api-key`), plus a 30-minute backup poll (`portalApprovals`).
- A LOSS-n / DISC-n card goes to the approver; their OK is pressed on the portal (`/finance/approval-requests/{id}/approve`, `/discount-rules/{id}/review?action=APPROVE`).
- Requests the bot raised itself are skipped.

**Discounts:**
1. `discount_setup` (a 10-step form) → DSC- request to the discount approver (or a per-agent route).
2. The approved rule is written to the portal as PENDING.
3. `discountWatch` (every 5 min) tells the agent and customer once the Super Admin approves.

### (f) Payments

| Step | Detail |
|---|---|
| Intake | 1:1: `paymentScreenshot:8876`. Groups: `groupPaymentPhoto:8919`. A photo is classified by `ai.readPaymentPhoto`. In a customer group or number it goes straight on; elsewhere the bot asks "kya ye X ka hai?" first. |
| Decision | Collection group (first tap wins, `collectionDecision:9667`) |
| Duplicates | `paymentDupes` by UPI / cheque reference or image SHA-1 — a repeat is never re-sent |
| Record | `/shared/payments.jsonl` + photos |
| Cheques | `chequeSubmissions` (CHQ-; PDC watch every 2 min), `chequeWatch` (bounces, 15 min), `portalPayments` (portal approvals, 15 min) |
| Reminders | `collectionReminders` 10:00 daily, only to customers inside their 24-hour window, once per invoice and collection date |
| Due amounts | Never shown (`dueShare` all off) |
| Takeover | Payment traffic passes through a takeover (`takeover.asCollection`) |

### (g) New customer account

- `core/customerCreate` (2,445 lines): GSTIN first → `integrations/gst` autofill → one question at a time. A form lasts 6 h.
- Guards: the bot's own question is never saved as an answer; business type is limited to its choices.
- Approver: the agent-opened route or the self-opened route (dashboard `approvalRoutes` can override).
- `decideNewCustomer:5001` → `portal.createCustomer`. On failure → `portalQueue` `accountCreate`.
- Then: the Tez card ("OK WA-…"), a new customer WhatsApp group (Whapi), and the discount setup.

### (h) Agent mapping

1. `change_customer_agent` (staff only, `AGENT_MAPPERS`) → MAP-n preview.
2. "OK MAP-n" → `PATCH /account/update/customer-agent-mapping/{id}` with the Super Admin login.
3. Read back via `agentMappingOf`. Fallback: a portal data-change request, auto-approved.
4. Recorded in `data/agent-change-requests.json`.

The group label follows the agent.

### (i) Human takeover / handback

| Mechanism | What it does | Where |
|---|---|---|
| Hard takeover | Dashboard `POST /api/chats/:id/takeover`; groups need Super Admin; 24 h or permanent. Inbound is held; every bot send is blocked, except `asAdmin` / `asCollection`. | `console/server.js:1299`; `takeover.js`; `transport.js:483-516` |
| Handback | Nothing pending → silent. Admin acknowledged only → silent. Otherwise one catch-up via `handleMessage({_resumed:true})`, reading what the team said. Expired takeovers are handed back by `tick` (1 min). | `takeover.handBack:296` |
| Held PDFs after handback | An SO/bill PDF our staff already posted is not posted again (Whapi group history, 12 h) | `integrations/whapi.js` (1 Dec) |
| Soft holds | `convo/live` flags `quiet`, `decide`, `waiting` (holdForLater → resume after the quiet time, answering only what is still open), `askperson` | `core/convo/live.js` |
| Team talking | Customer message within 15 min of a team message (with no bot message since) → held for the team | `customerBot.js` (1 Dec) |
| Hidden coupling | `quiet` / `decide` read `bot_handover_states`, which only the **shadow** handover module writes [P] | — |

```mermaid
sequenceDiagram
  participant Adm as Admin (dashboard)
  participant T as takeover
  participant X as transport proxy
  participant C as Customer
  participant B as customerBot
  Adm->>T: takeover on (24h | permanent)
  C->>X: messages
  X->>T: held as pending (payments pass)
  B--xX: bot sends blocked
  Adm->>T: takeover off
  alt nothing pending / ack only
    T-->>Adm: silent
  else open items
    T->>B: handleMessage(_resumed)
    B-->>C: one catch-up reply (skips PDFs team already posted)
  end
```

### (j) Staff desk

- `customerBot.isOperator` → `staffAgent.takes` → staff agent (`agent/staff.js`).
- With `STAFF_AGENT_TOOLS` off (the default; the prod value was not read), staff orders go through the `desk` tool. It re-enters the legacy deterministic desk (`salesOrder.js`) through `handleMessage({_desk:true})`.
- Staff guards: claims of "sent to purchase" or "file sent" are checked, and so are invented figures.
- An agent cannot search parts until a customer is chosen.

### (k) Stock lists from mail

- `core/stockLists` ticks every 60 s:
  - 10:29 IST: yesterday's list is wiped.
  - From 10:30: the Gmail "Warehouse-wise Stock Report" is checked every 5 minutes.
  - The Bijwasan / Local DB row is picked, and the CSV is downloaded with the portal admin login.
  - One PDF per brand (plus Excel) is built in `/data/stock-lists`.
  - A corrected mail the same day replaces the list.
  - No list by 16:00 → admin alert.
- Served by `send_stock_list` and on the dashboard tile.
- The list is **never** used as stock or MRP evidence.

### (l) Reports

node-cron (IST) and 30-second polls. Full table in §9.1.

---

## 8. APIs, webhooks and integrations

### 8.1 Integration inventory [V]

| Provider | Module | Purpose | Auth (key names only) | Timeouts | Retry / limits | When it is down |
|---|---|---|---|---|---|---|
| **Dealer Portal** (Vagmine, behind Cloudflare Access) | `integrations/dealerPortal.js` | Stock, prices, punch, accounts, discounts, loss approvals, mapping, orders, PDFs, stock file, PDC | `DEALER_PORTAL_*` (bot, admin, approver, per-agent logins; CF client id/secret) — JWT + CF headers | 20 s default; list 60 s; **punch 300 s**; PDF ≥60 s | 401 → re-login once; token refresh 5 min before expiry; reads cached 10 min and replayed on failure; pricing ≤4 in flight; analyze ≤2 with a 502 brake (2/5/10 min); writes never cached | `portalDown` → `portalQueue`; "please wait" + 45 s retry; MOCK mode with no base URL |
| **Meta WhatsApp Cloud API** (Graph v23.0) | `wa/cloudTransport.js` | 1:1 messages, media, files | `WA_CLOUD_TOKEN`, `WA_PHONE_NUMBER_ID`, `WA_WABA_ID`; webhook `WA_VERIFY_TOKEN`, `WA_APP_SECRET` (**not set in prod** [L]) | send 30 s; media 20/60 s | **No 429/backoff**; file retried once on (#131000); closed window → held queue | throws; callers catch; delivery failures tracked |
| **Render relay** | `relay/server.js` + `wa/relayPoller.js` | Inbound webhook buffer | `RELAY_SECRET` (Bearer or `?secret=`) | pull 15 s / abort 20 s | 30 s lease; event dropped after 3 failed handlings; queue max 500, oldest dropped | No inbound messages at all (single point of failure) |
| **Whapi.cloud** | `integrations/whapi.js` | Customer groups: read, post, create, media, names; group history check | `WHAPI_TOKEN` (Bearer); inbound `?key=` = `WHAPI_WEBHOOK_KEY` (plain `===`) | 8–60 s | no retry on posts; same text not re-posted within 2 min; 401/402/403 alert admins | returns null, logged |
| **SensiBot** | `integrations/sensibot.js` | Legacy group posting | `SENSIBOT_*` | 15 s | none | likely legacy [P] |
| **Google Gemini** (LangChain) | `agent/index.js`, `agent/staff.js`, `agent/memory.js`, `groupMemory.js` | Agents, summaries, group memory | `GEMINI_API_KEY` | turn 150 s; group memory 25 s | `maxRetries` 2; 6 concurrent; quota errors → "down" for 10 min | message goes to a person |
| **Gemini REST** | `core/ai.js`, `tools/web.js`, `integrations/speech.js`, `kb/embeddings.js` | Vision/OCR, extraction, web search, voice notes, embeddings (768) | API key in **query string** (`?key=`) or header | 10–30 s | 3 attempts on 5xx (1 s, 2 s); 429 not retried | features degrade; tesseract fallback for photos |
| **Gmail REST** (not IMAP; `imapflow` is unused) | `integrations/mailbox.js` | Stock-report and data-entry mails | `GMAIL_CLIENT_ID/_SECRET/_REFRESH_TOKEN` (OAuth, read-only scope) | 20–30 s | token cached; no retry | stock list late → 16:00 alert |
| **Odoo** (company ERP) | `integrations/odoo.js` | Ledger, invoices, credit notes; `ensurePartner` write | `ODOO_URL`, `ODOO_DB`, `ODOO_USERNAME`, `ODOO_API_KEY` (JSON-RPC) | 30 s | one re-login | throws |
| **gstinapi.in** | `integrations/gst.js` | GSTIN → firm details | `GST_API_KEY` | 15 s + 10 s per attempt | 5xx/429 retried with backoff; cached a day | form asks manually |
| **Cashfree vehicle RC** | `integrations/vahan.js` | Number plate → vehicle | `VAHAN_API_*` | 20 s | [U] | — |
| **Shopify Admin** | `integrations/shopify.js` | Product photos | `SHOPIFY_*` | 20 s | none | — |
| **cartrends.in sitemaps** | `integrations/siteCatalog.js` | Local photo catalogue | none | 60 s | daily refresh | — |
| **Twilio IVR** | `integrations/ivr.js` | Vendor calls | `TWILIO_*` | 20 s | — | **mock** in prod (`IVR_PROVIDER=mock`) [L] |
| **Python mirror** | `wa/pyMirror.js` | Copy of events to a Python port | `PY_MIRROR_*` | 2 s | bounded backoff queue | **off** in prod [L] |
| **LiteLLM** (local Python) | `core/llmUsage` + `scripts/llm/llm_cost.py` | Price each LLM call | — | — | — | cost unknown |
| **Tesseract.js** (local WASM) | `core/ocr.js` | OCR fallback | — | — | started on demand | — |

Undocumented or easy-to-miss dependencies:
- the Render relay (whole inbound path);
- Cloudflare Access in front of the portal;
- LiteLLM's bundled price table;
- the company website sitemap;
- Whapi's message history (now used for the duplicate-PDF check).

### 8.2 Integration diagram

```mermaid
flowchart LR
  subgraph Inbound
    META[Meta Cloud API] -->|webhook| RELAY[Render relay]
    WHAPI[Whapi.cloud] -->|webhook ?key| RELAY
    SB[SensiBot] -->|webhook| RELAY
    PORTALIN[Dealer Portal] -->|x-api-key, plain HTTP :3011| API[/api/portal/*]
  end
  RELAY -->|/pull lease, /ack| BOT[AutoFlow]
  API --> BOT
  BOT -->|JWT + CF Access| PORTAL[(Dealer Portal)]
  BOT -->|Graph v23.0| META
  BOT -->|Bearer| WHAPI
  BOT -->|JSON-RPC| ODOO[(Odoo)]
  BOT -->|LangChain + REST| GEMINI[(Gemini)]
  BOT -->|OAuth REST| GMAIL[(Gmail)]
  BOT --> GST[(gstinapi.in)]
  BOT --> OTHER[(Cashfree, Shopify, sitemap)]
  BOT --> PG[(Postgres)]
```

### 8.3 Inbound HTTP API (`console/server.js`)

| Method | Path | Port | Auth | Purpose |
|---|---|---|---|---|
| POST | `/api/portal/order-status` | 3010, 3011 | `x-api-key` (`PORTAL_STATUS_API_KEY`, timing-safe, 15-minute lockout after misses) | Portal order events → WhatsApp (answers 200 first, processes in background) |
| POST | `/api/portal/loss-approval`, `/discount-approval` | 3010, 3011 | same | Portal approval requests (idempotent `already`) |
| POST | `/api/portal/payment-status`, `/balance-settled` | 3010, 3011 | same | Payment notices; release held orders |
| POST | `/api/notify/customer` | 3010, 3011 | `NOTIFY_API_KEY` | Other apps message a customer |
| GET/POST | `/webhook/wa` | 3010 | verify token; HMAC only if `WA_APP_SECRET` set | Direct Meta webhook (not used in prod; the relay is) |
| GET/POST | `/login`, `/logout`, `/api/me`, `/api-docs` | 3010 | gate | Console session; Swagger |
| GET/POST/PUT/DELETE | `/api/dashboard`, `/api/agents*`, `/api/stock-lists*`, `/api/customer-groups*`, `/api/approval-routes`, `/api/bulk-discount*`, `/api/beats*`, `/api/agent-change*`, `/api/report-recipients`, `/api/poc/*`, `/api/metrics`, `/api/llm-usage*`, downloads | 3010, 3011 | dashboard key (cookie, header **or `?key=`**); some Super only | Dashboard |
| GET/POST | `/api/chats*`, `/api/orders`, `/api/logs`, `/api/chats/:id/takeover`, `/send`, `/api/actions/broadcast-offer`, `/api/approvals/*`, `/api/kb*`, `/api/history/*`, `/api/escalations*`, … | 3010 | gate (+ Bearer `KNOWLEDGE_API_TOKEN` for KB/history) | Console, inbox, takeover, KB admin |

About 90 routes in total; the full table is in the review notes behind §11. There is **no CORS**, no helmet/CSP, a global 15 MB JSON body parser on 3010, and **no health endpoint** (`/api/health` returns 404 [L]).

---

## 9. Background jobs, schedulers and events

There is no broker, queue service or worker process. Everything is **in-process** (node-cron and about 45 `setInterval` timers, all `.unref()`'d). The timezone is `Asia/Kolkata` everywhere [V]. node-cron jobs **do not catch up** after downtime; the 30-second-polled reports do.

### 9.1 Job inventory

| Job | Where | Schedule | Writes / calls | Duplicate guard |
|---|---|---|---|---|
| Order archive | `scheduler.js:33` | 03:15, plus 5 min after boot | state → `bot_orders_archive` | removes only after inserts |
| Admin daily report | `scheduler.js:35` | 20:00 | WhatsApp | none |
| Sales Head CSV | `:40` | 18:00 | WhatsApp (text reports **off** in prod env) | none |
| Pendency | `:46` | 19:00 | Odoo, portal, WhatsApp | none |
| Morning outstanding | `:56` | 09:00 | Odoo, portal | none |
| Beat route | `:62` | 30 s poll, fires at 09:00 | portal, WhatsApp | persisted `ranOn` per day |
| Day sales PDF / weekly demand | `:81` | 21:00 / Monday 09:00 (4 h catch-up) | WhatsApp PDF | `reportSent` — **marked done even when it failed** (`:95-98`) |
| Agent order summaries | `:111` | 18:00 | WhatsApp | none |
| Payment reminders | `:116` | 10:00 | Odoo, portal, WhatsApp | per invoice and date |
| Restock alerts | `:122` | 11:00, 17:00 | portal, WhatsApp | [NV] |
| Morning group follow-up | `:130` | 09:00 | Whapi | [NV] |
| Order updates poll | `orderUpdates.js:718` | 15 min — **off in prod** (push used) | portal, WhatsApp | global `running` + per-SO `withSo` |
| Portal task queue | `portalQueue.js:232` | 60 s | portal writes | `running` flag; one entry per key; handlers re-check |
| Stock-list mail | `stockLists.js:271` | 60 s tick (10:29 wipe, 10:30 every 5 min, 16:00 alert) | Gmail, portal, files | mail id; atomic directory swap |
| Held messages prune | `heldMessages.js:155` | hourly | file | 7 days |
| Cart nudges | `cartNudge.js:216` | 1 min (5 min, 30 min, 3 h, 12 h…; none at night) | WhatsApp | **no reentrancy flag** |
| List overdue / portal wait | `listJob.js:660-727` | 15 min / 60 s | portal, WhatsApp | `running` set |
| Portal approvals backup | `portalApprovals.js:487` | 30 min | portal | `take()` `already` |
| Loss-billing poll | `lossPortal.js:772` | 10 min | portal | `punchedAlready` |
| Discount watch | `discountWatch.js:177` | 5 min | portal | none |
| Enquiries | `enquiries.js:247` | 5 min | WhatsApp | — |
| Cancel watch | `cancelWatch.js:127` | 10 min | portal | 48 h window, tell once |
| Bounced cheques / portal payments | `chequeWatch.js:72`, `portalPayments.js:176` | 15 min | portal PDC | seen maps |
| Cheque submission watch | `customerBot.js:4539` | 120 s | portal | none |
| Agent groups / customer group retry | `agentGroups.js:148`, `customerGroup.js:158` | 6 h / 5 min | portal / Whapi | `retrying` flag, 8 tries |
| Group memory | `groupMemory.js:213` | 3 min | Gemini (**`GROUP_MEMORY=shadow`** in prod) | `running` |
| Conversation live | `convo/live.js:457` | 1 min | WhatsApp, model | flags |
| Takeover tick + reminder | `takeover.js:441` | 1 min | WhatsApp | boot marks interrupted resumes |
| Held orders release | `customerBot.js:614` | 15 min | portal | [NV] |
| Agent→customer map | `agentCustomers.js:79` | 10-min tick, 02:00 refresh | portal | single-flight |
| KB embeddings backfill | `index.js:126` | hourly | Gemini embeddings | — |
| Chat log → DB | `chatLog.js:232` | 60 s | Postgres | `uniq` key |
| Relay pull | `relayPoller.js:282` | ~2 s | Render | `busy` + `inFlight` |
| Portal token refresh, cache sweep, site catalogue, Whapi baseline, API stats | various | 5 min–24 h | — | single-flight |

### 9.2 Async flow

```mermaid
flowchart TD
  subgraph Inbound
    M[Meta / Whapi webhooks] --> R[Render relay queue]
    R --> P[relayPoller ~2 s pull]
    P --> Q[per-chat promise chain, 6 min cap]
    Q --> H[handleWebhook: seen.claim -> handlers]
    H --> AG[agent turn: 6 slots, 150 s]
    PP[Portal push /api/portal/*] --> OU[orderUpdates.onPortalEvent withSo]
    PP --> PA[portalApprovals.take]
  end
  subgraph Writes
    AG --> OC[orders.confirm: inFlight + punchSentAt]
    OC -->|portal down| PQ[(portalQueue in state.json)]
    PQ -->|60 s, backoff 1..30 min, 3 days| DP[Dealer Portal]
    OC --> DP
  end
  subgraph Timers
    CRON[node-cron IST reports, reminders, archive] --> OUT[WhatsApp / Whapi out]
    POLLS[intervals: approvals 30m, loss 10m, discount 5m, cheques 15m, stock mail 1m, nudges 1m, live 1m, takeover 1m] --> DP
    POLLS --> OUT
  end
  OUT -->|window closed| HM[(held-messages.json, 7 days)]
  H -->|customer writes| HM
```

---

## 10. Frontend

| Item | Value [V] |
|---|---|
| Location | `web/` (source) → built into `src/console/public/app/` (**build output committed**) |
| Stack | Vite 6.4.4, React 18.3.1, Tailwind 4 (`@tailwindcss/vite`), Radix (tabs, slot), framer-motion 11, lucide-react, cva / clsx / tailwind-merge |
| Routing | Hand-written (`location.pathname` → `screenOf()`, `web/src/App.jsx:23,59-63`); no router library |
| Pages | `Dashboard` (Overview, Approvals, Reports, Report sending, Stock lists, Agent change, Beats, Bulk discount, Agent customers, Customer groups, Record stats), `Console` (inbox, takeover, status, simulator), `LlmUsage`; lazy-loaded |
| State | React hooks + polling; module-level caches; no state library |
| API client | `fetch` with same-origin credentials; a 401 redirects to `/login?next=`; dashboard calls send `x-dashboard-key` from `localStorage` |
| Auth flow | Server-rendered `/login` with the shared key → HMAC cookie (12 h). `Dashboard.jsx:27,35-40` still accepts `?key=` and stores it in `localStorage`. |
| Validation / errors | Minimal client-side; server responses shown |
| Serving | Express serves `/app/assets` (immutable, 365 days) and the SPA index for `/`, `/console`, `/dashboard*` |
| Access | Console `:3010` via SSH tunnel; dashboard also on `:3011` |
| Legacy UI | `src/console/public/index.html` (`/classic`) and `dashboard.html` (`/dashboard/classic`): vanilla JS with `innerHTML` — still served, **XSS risk** (§11) |
| Odd coupling | `App.jsx:18` hard-codes the ProcureHub URL (`http://<host-ip>:4008`) |

---

## 11. Security and permissions

Findings are ordered by severity. "Prod" status comes from read-only checks of key *presence* in the server `.env`.

| # | Severity | Finding | Evidence | Impact | Remediation | When |
|---|---|---|---|---|---|---|
| S1 | **Critical (conditional)** | **Meta webhook signatures are not verified by the bot in prod**: `WA_APP_SECRET` is **absent** from the server `.env` [L]. The relay checks only if its own `APP_SECRET` is set on Render [U]. WhatsApp admin commands and approvals ("OK …") are authorised **by sender phone number only**. | `wa/signature.js:15-23`; `relayPoller.js:36,450-453`; `relay/server.js:26,37`; `core/admin.js:24-25,89` | If the relay also skips the check, anyone who learns the relay URL can forge messages "from" an approver or admin: approve losses or discounts, place orders, change mappings | Set the Meta App Secret on **both** Render and EC2; make the poller reject unsigned events | Immediate |
| S2 | High | Portal callbacks on **plain HTTP** `0.0.0.0:3011`; API keys and order/payment data in cleartext. Not reachable from an outside test network (AWS rules presumably restrict it [U]). A live-looking key sits in untracked `reports/portal-approval-apis-with-key.md`. | server compose [L]; `docs/api/*` | Key theft → forged order-status / payment / approval events | TLS (Caddy or Cloudflare tunnel) in front of 3011; restrict to the portal IP; rotate the key; delete the local copy | Soon |
| S3 | High | **Stored XSS** in the legacy console `/classic`: customer-controlled fields are rendered with `innerHTML` unescaped | `src/console/public/index.html:195-201,301,315` | A WhatsApp text could run script in an admin session (broadcast, send-as-bot) | Remove `/classic` and `/dashboard/classic`, or escape output; add CSP | Soon |
| S4 | High | `xlsx@0.18.5` parses customer-sent spreadsheets (CVE-2023-30533 prototype pollution; CVE-2024-22363 ReDoS) | `core/sheet.js:11,131` | Crafted file → DoS or pollution | Upgrade to the SheetJS CDN build ≥0.20.2 | Soon |
| S5 | Medium | Console sessions: one shared password per role; the cookie is a deterministic HMAC with no server-side expiry; no per-user identity; "by" on takeovers and sends is self-reported | `console/server.js:31-71,1298` | Stolen cookie valid until the key rotates; no audit trail | Per-user accounts or SSO; random session ids with expiry | Future |
| S6 | Medium | Dashboard key accepted in the URL (`?key=`) and stored raw in `localStorage` | `server.js:186,581`; `Dashboard.jsx:27,35-40` | Leaks via history, logs or XSS | Header/cookie only | Soon |
| S7 | Medium | Fail-open defaults: loopback is open when `DASHBOARD_KEY` is unset (set in prod [L]); a default verify token is committed in `render.yaml` / `relay/server.js` / `config.js:247`; relay `RELAY_SECRET` defaults to `change-me` | as cited | Misconfiguration silently opens access | Fail closed at boot | Soon |
| S8 | Medium | Relay `/webhook/whapi` and `/webhook/sensibot` accept unauthenticated POSTs into a 500-item queue that drops the oldest | `relay/server.js:105-144` | A flood evicts genuine customer messages | Check the key at the relay; separate queues; larger or persistent queue | Soon |
| S9 | Medium | Sales agents' portal **passwords in plain text** in `/data/sales-agents.json` | `core/salesAgents.js:30,93,145` | Volume or backup leak exposes portal logins | Encrypt at rest or keep them in `.env` / a secret store | Soon |
| S10 | Medium | App DB role `autoflow` is a **superuser** | `pg_roles` [L] | A compromised app gets full DB control | Separate owner / app roles | Future |
| S11 | Medium | Prompt injection: customer text drives a tool-using agent (orders, cancels, QR) | `agent/index.js:47-92` | Mitigated by draft + model yes-check, portal rules and output guards; not fully assessed | Keep deterministic gates on every write tool | Ongoing |
| S12 | Medium | PII retention: phone numbers and message text in stdout, `/data/logs` (30 days), Postgres chat log (forever), media (8 GB); `forget-number.js` misses many tables; real staff numbers as config defaults | `cloudTransport.js:800`; `chatLog.js`; `forget-number.js:132-142`; `config.js` | Privacy and compliance exposure | Retention policy; complete erasure script | Future |
| S13 | Low | 15 MB JSON parsed before auth on 3010; no security headers; login lockout map unbounded and keyed on a possibly shared Docker IP; media downloads not size-capped | `server.js:73-85,844` | DoS / lockout | Per-route parsers; caps | Future |
| S14 | Low | Gemini key sent in the URL query (`?key=`) | `core/ai.js`, `kb/embeddings.js` | Could appear in proxy logs | Use the `x-goog-api-key` header | Future |
| S15 | Info | **SQL injection: none found** (all parameterised) | §5.5 | — | — | — |
| S16 | Info | No secrets committed: `.env*` gitignored; `.env.example` only. Untracked local `.env.bak-*` and `reports/` hold sensitive data. | `.gitignore` | — | Clean local copies | — |
| S17 | Info | whatsapp-web.js (unofficial, puppeteer `--no-sandbox`) is still in dependencies but not launched in prod | `wa/transport.js:146-168` | Supply-chain surface | Remove if parked for good | Future |

**Access-control summary:**
- Staff, approver and admin rights all derive from **phone numbers** in config or dashboard lists.
- The console has two shared-key roles (admin, super).
- Portal writes use per-identity logins: the bot login, each agent's own login, and a Super Admin login for approvals and mapping.
- There is no general rate limiting, and no CORS headers (same-origin only).

---

## 12. Technology stack and dependencies

Versions come from `node_modules/*/package.json` (lockfile-resolved) and live checks.

| Layer | Technology | Version | Purpose / notes |
|---|---|---|---|
| Runtime | Node.js | **22.23.3** (container), 24.21.0 (dev PC) | Version drift between dev and prod |
| Web framework | Express | 4.22.2 | console, dashboard, portal callbacks |
| | compression, swagger-ui-express | ^1.8.2, ^5.0.1 | gzip; API docs |
| LLM | langchain, @langchain/core, @langchain/langgraph | 1.5.12, ^1.2.12, 1.4.17 | agent, tools, interrupts |
| | @langchain/google-genai | 2.3.2 | Gemini chat model |
| | @langchain/langgraph-checkpoint-postgres | 1.0.5 | agent memory (7 GB in DB) |
| | Model | `gemini-3.5-flash-lite` (pinned in code) | env `GEMINI_MODEL` ignored |
| | Embeddings | `gemini-embedding-001`, 768 dims | KB / catalogue |
| Database | PostgreSQL + pgvector + pg_trgm | 17.11 / 0.8.6 / 1.6 | KB, logs, shadow engine |
| | pg (node-postgres) | 8.23.0 | no ORM |
| Scheduling | node-cron | 3.0.3 | reports |
| Messaging | Meta WhatsApp Cloud API (Graph v23.0), Whapi.cloud, SensiBot | — | 1:1 / groups / legacy |
| | whatsapp-web.js | 1.34.7 | parked transport |
| Documents | pdfkit | 0.15.2 | cards, reports, stock PDFs |
| | xlsx (SheetJS) | **0.18.5 (vulnerable)** | Excel in and out |
| | adm-zip | ^0.6.1 | WhatsApp export import |
| | pdfplumber / PyMuPDF (Python) | 0.11.4 / 1.24.10 | PDF reading |
| OCR | tesseract.js | 6.0.1 | fallback OCR |
| Cost tracking | litellm (Python) | 1.102.4 | LLM pricing |
| Other | dotenv, qrcode | ^16.4.5, ^1.5.4 | config; payment QR |
| Unused dependency | imapflow | 2.0.0 | not required anywhere |
| Frontend | React / Vite / Tailwind | 18.3.1 / 6.4.4 / 4 | dashboard |
| Infra | Docker / Compose, AWS EC2 Ubuntu 26.04, Render (relay) | — | deploy by script |
| Testing | none (no framework) | — | 148 ad-hoc `scripts/test-*.js` |
| CI/CD, lint, types | none | — | — |
| Caching | in-process Maps (portal reads 10 min, prices 5 min) | — | no Redis (not needed at this scale) |
| Monitoring | logs, `/api/metrics`, LLM usage dashboard | — | no APM or alerting |

---

## 13. Testing and reliability

### 13.1 Test infrastructure [V]

- **148 `scripts/test-*.js` files**, each a standalone Node script with its own `check()` helper and `process.exit(1)` on failure. There is no Jest or Mocha, no coverage, no runner.
- `package.json` has about 70 `test:*` aliases.
- **Mocking:**
  - `global.fetch` stubs;
  - `DATA_DIR` set to a temp folder;
  - `DATABASE_URL` blank or `_setPoolForTests`;
  - monkey-patched module functions (for example `gc.customerForBot`).
- **Real external calls in some tests:** `test-agent.js` and `test-staff-agent.js` call live Gemini (cost). Several node one-offs load the real `.env` and can reach the live portal or WhatsApp (recorded in team notes). These are hazards.
- **No CI**: tests run by hand. A full run of the non-LLM suite takes several minutes.
- **A standing baseline of failing files** (about 12, including discount, escalation, form-photo, group-bugs, long-list) is accepted as "known". Regressions are judged against this baseline, which hides new failures in those files.
- Contract check: `scripts/check-portal-contracts.js` (portal API shapes).

### 13.2 Coverage gaps (critical flows)

- The real webhook path end to end: signature, relay lease, `seen` across restart.
- `state.json` corruption / recovery.
- Concurrent writes to `/shared`.
- Scheduler catch-up after downtime.
- Portal punch idempotency under real latency. `test-no-double-punch.js` covers the logic with mocks.
- The XSS-prone legacy console.
- Load / concurrency (6 agent slots, 150 s turns).

### 13.3 Reliability assessment

| Concern | Current behaviour |
|---|---|
| Failure recovery | Docker restart; `listJob.resume`; `portalQueue` (3 days); takeover boot; relay lease redelivery; `seen` "cut" ask-to-resend |
| Idempotency | wamid `seen` (24 h, 5000); `customerDocs` sent keys; `paymentDupes`; `punchSentAt` + `punchedAlready` heuristic; Postgres `ON CONFLICT`. **Whapi group messages have no persistent dedupe.** |
| Consistency | No transactions across `state.json` and Postgres; up to 2 s of state lost on SIGKILL/OOM |
| Timeouts | Present on almost every outbound call (§8) |
| Graceful shutdown | Partial: state flushed; turns not drained |
| DB down | Features degrade (KB, checkpoints → memory); never blocks replies |
| External API down | Portal: cache + queue + "please wait"; Gemini: hand to a person; Meta: no backoff; Whapi: no retry |

---

## 14. Observability and operations

### 14.1 What exists [V][L]

- **Logs:**
  - `store.log(tag, msg)` writes to stdout (Docker json-file, 3 × 10 MB) and to `/data/logs/YYYY-MM-DD.jsonl` (30 days).
  - Tags include `customer`, `portal`, `whapi`, `takeover`, `orders`, `sched`.
  - Messages are human sentences, not structured fields.
- **Metrics:**
  - `/data/metrics/*.jsonl` (124 MB) and `api-stats.json`;
  - dashboard `/api/metrics`, `/api/llm-usage` (cost per feature, from `bot_llm_calls`);
  - `/api/api-stats`.
- **Admin alerts over WhatsApp** for: portal refusals (once), Whapi refused (402/403), stock list missing at 16:00, portal-queue give-ups, forgotten takeovers.
- **Health:**
  - the deploy script's `[boot] ready` log line;
  - Docker RestartCount;
  - the Postgres container healthcheck;
  - **no HTTP health endpoint** for the bot.
- **Not present:** error tracking (Sentry etc.), APM/tracing, uptime monitoring, `pg_stat_statements`, disk/memory alerts, dashboards outside the app.

### 14.2 How to diagnose

| Symptom | Steps |
|---|---|
| Bot down | `docker ps` / `docker inspect -f '{{.RestartCount}}' cartrends-autoflow`; `docker logs --tail 200`; look for `[boot] ready`, OOM (`dmesg`), disk full (`df -h`); `cat ~/cartrends-autoflow/.deploy/current`; roll back with `scripts/rollback-ec2.sh` |
| No inbound messages | Check the relay root responds; `docker logs \| grep relay` for pull errors; check Meta/Whapi webhook settings; check the relay queue length (shown on the relay root page) |
| Failing portal call | `grep portal /data/logs/<day>.jsonl`; look for `portalDown`, 401 re-login, Cloudflare refusals; inspect `state.portalQueue` |
| Stuck background job | Per-module tags (`list`, `order-updates`, `stock-lists`, `loss`); chatState slots in `state.json`; the takeover state |
| DB connection failure | `kb` "cooling down" log lines; `docker exec cartrends-autoflow-db pg_isready`; disk space |
| Missing / duplicate records | `orders` in `state.json`; `bot_order_map`; portal order list; `[orders] ... confirmed ->` log lines; `punchedAlready` / "adopted" lines |
| Integration outage | The "down" log lines per provider; admin WhatsApp alerts |

---

## 15. Architecture and engineering assessment

### 15.1 Overall

The system is a **pragmatic, heavily iterated monolith**: 877 commits in about 10 weeks, driven by daily live incidents. Its strengths:
- strong defensive logic around money and orders (draft + model yes-check, double-punch recovery, loss checks, output guards against invented facts);
- careful handling of a flaky portal (cache, queue, brake, read-back);
- graceful degradation when Postgres or the LLM fails;
- n/n-1 image rollback.

Its weaknesses are structural:
- state lives in a single JSON file;
- one 12.9k-line module holds most behaviour;
- layering is inverted, hidden by thousands of lazy requires;
- several overlapping mechanisms do the same job;
- there is no CI and no reliable test signal;
- it runs on an over-committed shared host with no backups found;
- important security controls are optional and currently off.

| Dimension | Rating | Why |
|---|---|---|
| Separation of concerns | Weak | customerBot holds routing, desk, payments and approvals; core depends on agent |
| Modularity / coupling | Weak–medium | Many small core modules, but cyclic and singleton-based |
| Scalability | Low ceiling (adequate today) | One process; in-memory locks; whole-file state |
| Reliability | Medium | Many local safeguards; single host; no backups; debounced state |
| Security | Weak in config | Signature check off; plain HTTP callbacks; XSS in legacy UI |
| Database design | Medium (KB) / N/A (business data) | Business data is not relational; KB is fine; no retention |
| Developer experience | Weak | No CI, no types or lint, baseline failing tests, deploys from worktrees |
| Operational complexity | Medium | Simple to run; hard to observe |
| Cost efficiency | Good | Cheap model, shared host. LLM cost tracked per call. |

### 15.2 Findings

| ID | Category | Severity | Evidence | Business impact | Technical impact | Recommendation | Timing |
|---|---|---|---|---|---|---|---|
| R1 | Security | Critical (conditional) | S1 — no `WA_APP_SECRET` in prod; phone-based authority | Forged approvals or orders | Trust boundary is the relay URL only | Set the App Secret on relay + bot; reject unsigned events | **Immediate** |
| R2 | Data durability | High | `state.json` whole-file + silent reset on parse error; no backups of `/data` or the 9.4 GB DB found; disk 86% | Loss of all open orders, queues, approvals, learned data | No point-in-time recovery | Nightly `pg_dump` + `/data` tarball off-host (S3); keep N rotated `state.json` copies; refuse to start on a corrupt file | **Immediate** |
| R3 | Capacity | High | Host: 2 vCPU, 7.6 GiB, swap 3.6/4 GiB used, ~38 containers, builds on the same host | Slow replies, OOM kills mid-punch (→ R6) | Noisy neighbours; deploy builds compete | Move AutoFlow (+ its DB) to its own instance or build images off-host; alert on swap/disk | Soon |
| R4 | Data growth | High | LangGraph checkpoints 7 GB, no deletion; chat/conv/llm tables unbounded | Disk full → DB and app down | Ever-slower queries and backups | Prune checkpoints (keep last N per thread or 30 days); retention jobs; VACUUM | Soon |
| R5 | Inbound path | High | Render free relay, in-memory 500 queue, unauthenticated whapi/sensibot endpoints, spin-down | Lost or delayed customer messages | Single point of failure outside our control | Paid always-on relay with key checks, or receive webhooks directly on EC2 behind TLS; persist the queue | Soon |
| R6 | Idempotency | High | Punch dedupe is a parts/time heuristic; `inFlight` is in-memory; direct webhook path not serialised; Whapi messages lack persistent dedupe | Duplicate SOs (seen live: JAGDAMBE, ORD-1661) | No server idempotency key | Ask the portal team for an idempotency key on confirm; persist message-id dedupe for groups | Future (needs portal) |
| R7 | Maintainability | High | `customerBot.js` 12,855 lines; ~2,000 lazy requires; 4 human-handling mechanisms; 3 order paths | Each fix risks regressions elsewhere | Hard onboarding; slow change | Gradually extract by workflow (payments, approvals, groups) behind explicit interfaces; retire the legacy desk / shadow paths that are not used | Future |
| R8 | Quality signal | High | No CI; ~12 test files permanently failing; ad-hoc harness; some tests hit paid / live services | Regressions reach customers (frequent same-day fixes) | No trustworthy green build | Fix or quarantine the failing files; a CI job running the offline suite on every push; guard against real `.env` in tests | Soon |
| R9 | Security | High | XSS in `/classic`; plain HTTP 3011; plaintext portal passwords; superuser DB role; xlsx CVEs; shared-key sessions | Account or data compromise | — | See §11 S2–S10 | Soon |
| R10 | Scheduling | Medium | node-cron no catch-up; reports marked done on failure; intervals without reentrancy guards; no job monitoring | Missed or duplicate reports and reminders | Silent failures | Record job runs (start/end/ok) and alert on failure; reentrancy flags | Future |
| R11 | Config drift | Medium | Server compose ≠ repo; DB compose project not in the repo; `_migrations` drift; `GEMINI_MODEL` env ignored; `.env` (256 lines) not documented in full | Surprises on rebuild or migration | Unreproducible environment | Commit the real compose files (minus secrets); `.env.example` parity; run migrations as the only DDL path | Soon |
| R12 | Coupling to people | Medium | Real staff phone numbers as code defaults; the bot signs as a named person; approvals routed to individuals | Staff changes need code changes | — | Move all people to dashboard config (partly done via `approvalRoutes`) | Future |
| R13 | LLM dependency | Medium | One pinned Gemini model for everything; a credit outage stops the agent (seen 30 Sep) | Service degraded to humans | — | Budget alerts; tested fallback model; keep deterministic paths for orders | Future |
| R14 | Integration resilience | Medium | Meta send has no 429/backoff; Whapi posts not retried; the portal has no SLA (500s that actually succeed) | Lost notifications | — | Retry with backoff + dedupe keys on outbound; keep read-back checks | Future |

Technologies **not** recommended at this stage: microservices, Kafka, Kubernetes, Redis. The load is modest; the bottlenecks are durability, security configuration, host capacity and code structure, not throughput. Postgres is already present and is the natural home for orders and queues if `state.json` is retired.

---

## 16. Important files reference map

| Path | Responsibility | Key functions | Why read it |
|---|---|---|---|
| `src/index.js` | Boot sequence, crash handlers | `main`, `buildBots` | What starts and in what order |
| `src/config.js` | All configuration and defaults | `GEMINI_MODEL` (:10), role lists, switches | Every behaviour switch and default person |
| `src/store.js` | JSON state persistence | `load`, `save`, `writeNow`, `log` | The real system of record |
| `src/wa/relayPoller.js` | Inbound pull, per-chat queues, burst merge | `start`, chain logic | How messages arrive and are ordered |
| `src/wa/cloudTransport.js` | Meta send/receive, webhook parsing, dedupe | `handleWebhook`, `_post`, `_holdIfClosed` | Message in/out |
| `src/wa/transport.js` | Transport factory, `watched` proxy (takeover/holds) | `createTransport`, `watched` | Why a send is blocked or held |
| `src/bots/customerBot.js` | Main handler | `handleMessage` (:955), `isOperator` (:5616), `askAgent` (:6150), approvals, payments | Most behaviour lives here |
| `src/pipeline/route.js` | Staff vs customer; which chats | `forBot`, `isStaff`, `handleRoles` | Routing rules |
| `src/agent/index.js` | Customer agent, guards, rewrite | `handle`, `run`, `checkReply`, `firstViolation` | LLM behaviour and safety nets |
| `src/agent/staff.js` | Staff agent | `takes`, `handle`, desk tool | Agent / staff workflows |
| `src/agent/tools/orders.js` | Cart and confirm tools | `confirm_order`, `addToOrder` | Order flow from the agent |
| `src/core/orders.js` | Punch with guards | `confirm` (:350-604) | Money path |
| `src/core/listJob.js`, `partCard.js`, `agentPick.js` | Lists and cards | `start`, `sendList`, `punchCards`, `oneText` | Long-list flow |
| `src/core/portalQueue.js` | Durable portal retries | `add`, `runOnce` | What happens when the portal is down |
| `src/core/escalation.js` | Ask a person, resume | `create`, `askGroup`, resume | Human-in-the-loop |
| `src/core/takeover.js`, `src/core/convo/live.js` | Human takeover and soft holds | `holdIncoming`, `handBack`, `holdForLater` | Who speaks in groups |
| `src/core/lossPortal.js`, `portalApprovals.js`, `discountWatch.js` | Approvals | `submit`, `poll`, `take`, `decide` | Approval logic |
| `src/core/orderUpdates.js`, `customerDocs.js` | Status and PDFs | `onPortalEvent`, `tellBill`, `send` | Post-order messaging |
| `src/core/stockLists.js` | Stock mail → PDFs | `due`, `check` | Daily stock lists |
| `src/core/scheduler.js` | Cron jobs | `start` | Report timings |
| `src/core/kb/db.js` | Postgres pool and query wrapper | `query`, `tx`, `configured` | DB usage pattern |
| `src/integrations/dealerPortal.js` | Portal client | `analyze`, `confirm`, `punchedAlready`, review calls | Most important dependency |
| `src/integrations/whapi.js` | Group number | `postToGroup`, `sendFile`, `teamPosted` | Group messaging |
| `src/console/server.js` | HTTP servers and routes | `start`, `mountGate`, portal endpoints | API surface and auth |
| `relay/server.js` | Render webhook relay | `/webhook/*`, `/pull`, `/ack` | Inbound reliability and security |
| `scripts/deploy-ec2.sh`, `rollback-ec2.sh` | Deployment | — | How releases happen |
| `migrations/*.sql`, `scripts/migrate.js` | Schema | — | Database structure |
| `docs/api/*` | Portal API contracts | — | Inbound API expectations |

---

## 17. Missing information and verification checklist

| # | Not established | Why | What is needed |
|---|---|---|---|
| 1 | Whether the Render relay verifies Meta signatures (`APP_SECRET` on Render) | Render dashboard not accessed | Render env settings (presence only) |
| 2 | AWS security-group rules for 3010 / 3011 / 22; instance type; Elastic IP; EBS snapshots | Not visible inside the VM | AWS console / CLI read access |
| 3 | Backups of the AutoFlow DB and `/data` volume | No job found in the user crontab or `/etc/cron.d`; root crontab and AWS snapshots not checked | `sudo crontab -l`, AWS Backup / snapshot list |
| 4 | Compose file of the `autoflow-kb` project that runs the DB | Not in the repo | `docker inspect cartrends-autoflow-db` labels → its compose path |
| 5 | What the `cloudflared` tunnel routes | Config is inside the container's token | Cloudflare Zero Trust dashboard |
| 6 | Values of switches not read: `STAFF_AGENT_TOOLS`, `CUSTOMER_DMS`, approver lists | Only selected safe values were read | Read-only review of the server `.env` by the owner |
| 7 | Dealer Portal API documentation, SLA, rate limits, idempotency support | External system | Portal team (Vagmine) |
| 8 | Whapi / Meta rate limits and quality rating | External dashboards | Meta Business Manager, Whapi panel |
| 9 | Real query performance (slow queries, seq scans) | `pg_stat_statements` absent; no EXPLAIN run | Enable the extension; EXPLAIN key queries off-peak |
| 10 | Test pass rate today | Tests not run in this audit (paid LLM risk) | Run the offline suite in a sandbox |
| 11 | ProcureHub's role beyond pushing vendor stock to the portal | Separate system | ProcureHub repository |
| 12 | Odoo usage beyond the reads seen | External | Odoo admin |
| 13 | Python port state (`PY_MIRROR`) | Off in prod; separate code base | Python repository |
| 14 | Exact behaviour under concurrent load | No load test | Staging + load test |
| 15 | The 4 parked bots' last working state | Not running | Product decision: delete or revive |

**Evidence types used in this audit:**
- **Repository evidence:** source code, migrations, compose/Docker, scripts, docs.
- **Live evidence (read-only, 1 Dec 2026 ~06:30 UTC):**
  - OS, CPU, RAM, swap, disk;
  - container list, limits and usage;
  - server compose; `.env` key names and selected non-secret values;
  - port probes;
  - Postgres version, extensions, tables, sizes, row estimates, FKs, roles, `_migrations`;
  - data-volume file sizes;
  - crontab;
  - nginx state.

---

## 18. Evidence and completeness report (Deliverable C)

**Inspected:**
- `src/` (all 266 files, through targeted reading and search by four parallel read-only reviews plus direct reading): `index.js`, `config.js`, `store.js`, `bots/`, `wa/`, `pipeline/`, `agent/` and `tools/`, the main `core/` workflow modules, `integrations/` (all 12), `console/` (`server.js`, `kbRoutes`, `historyRoutes`, legacy pages).
- `web/` (`package.json`, `App.jsx`, pages, `lib`, `vite.config.js`).
- `relay/` and `render.yaml`.
- `migrations/` (all 42) and `scripts/migrate.js`.
- `Dockerfile`, `docker-compose.yml`, `scripts/deploy-ec2.sh`, `rollback-ec2.sh`, `.gitignore`, `.env.example`.
- The test harness pattern, sampled across about 15 `scripts/test-*.js`.
- `docs/api/*`.

**Not read line by line:** most of the 148 test scripts, the one-off ops scripts in `scripts/`, every one of the ~195 `core` modules (the less central ones were seen only through search hits), the parked bots in depth, `demo/`.

**Database:** 38 live tables discovered and matched to migrations plus runtime DDL (§5.3). 5 foreign keys and 117 indexes confirmed live.

**Integrations identified:**
- Dealer Portal (+ Cloudflare Access), Meta Cloud API, Render relay, Whapi, SensiBot;
- Gemini (LangChain + REST: chat, vision, speech, embeddings, web search);
- Gmail REST, Odoo JSON-RPC, gstinapi.in, Cashfree RC, Shopify, the cartrends.in sitemap;
- Twilio (mock), the Python mirror (off), LiteLLM, Tesseract, Postgres.

**Workflows traced end to end:** (a) enquiry, (b) long list, (c) punch → PDFs, (i) takeover/handback — from entry point to portal call and state writes. (d)–(h) and (j)–(l) traced to their main modules and external calls.

**Live infrastructure verified:** see §17, "Evidence types used".

**Low-confidence areas:**
- relay signature checking;
- network exposure of 3011;
- backups;
- the DB compose project;
- runtime performance;
- the gating of some `convo` calls on live paths;
- exact behaviour of the parked bots.

**Completeness:** this is **not** a 100% line-by-line audit of 87k lines. It covers every entry point, every integration, the data stores, all schedulers found by search, and the main business workflows, with source references.
