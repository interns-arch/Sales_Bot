# Cartrends AutoFlow — Low-Level Design prompts for Eraser AI

Built from the code on 12 Oct 2026 (not from the September docs). Paste **one prompt at a time** into Eraser → *AI Diagram* (DiagramGPT), with the diagram type named at the top of each prompt. Together the 11 diagrams are the full LLD.

| # | Diagram | Eraser type |
|---|---|---|
| 1 | System context & deployment | Cloud architecture |
| 2 | Bot internals — components | Cloud architecture |
| 3 | One message, end to end | Sequence |
| 4 | Gate chain inside handleMessage | Flowchart |
| 5 | Customer agent (LLM) and its tools | Cloud architecture |
| 6 | Customer order → portal punch | Sequence |
| 7 | Discount setup & approval (DSC / DSB) | Sequence |
| 8 | New customer account (WA-) | Sequence |
| 9 | Notify API (other app → customer) | Sequence |
| 10 | Scheduled jobs & pollers | Flowchart |
| 11 | Data model (Postgres + state.json) | Entity relationship |

---

## 1. System context & deployment

```
Cloud architecture diagram: "Cartrends AutoFlow — system context and deployment".

People (left): Customer (garage / retailer), Sales Agent (sales team), Admin, Approvers (Arun Sir: accounts + discounts; Prateek Sir: self-opened accounts, loss billing, credit exceptions, discount Super Admin), Accountant (payments, cheques), Helper/Specialist (answers parts questions), Learning Teacher (slang and lessons), Tez Experts (ERP data entry).

All people talk to one WhatsApp Business number via "Meta WhatsApp Cloud API (Graph API v23)".

Render cloud: "Webhook Relay" (Node, relay/server.js) — POST /webhook/wa from Meta (signature checked), in-memory queue (max 500), GET /pull?lease=1 and POST /ack for the bot, lease 30 s.

AWS EC2 host 52.66.83.8 (Docker, ~16 containers, no public port for the bot):
- Container "cartrends-autoflow" (Node 22, image cartrends-autoflow:kb, 512 MB / 0.5 CPU): the sales bot. Console on 127.0.0.1:3010, dashboard + notify API on port 3011.
- Container "cartrends-autoflow-db" (Postgres 17 + pgvector): knowledge base, parts catalogue vectors, agent checkpoints, order map, LLM usage.
- Container "cartrends-dataentry": IT-mailbox watcher creating customers/vendors/parts on the portal (admin login).
- Container group "ProcureHub" (frontend :4008, backend, db): purchase / advance-order system.
- Volumes: autoflow-data (/data: state.json, logs, learning, agent-map.json, site catalogue), autoflow-shared (/shared: chats.jsonl, approvals.jsonl, behaviour events, media; shared with dataentry).
- Image tags: :kb (live, n), :rollback (n-1), v-<commit>.

External systems (right): Dealer Portal API (vagmine.vagminetech.com /api/v1; logins: sales, admin, approver, per-agent staff logins), Odoo ERP (JSON-RPC: ledger, invoices, credit notes, statements, partner create), Google Gemini API (model gemini-3.5-flash-lite for chat/vision/voice/web search; gemini-embedding-001 for 768-dim vectors), Shopify / cartrends.in (product photos, sitemap catalogue), gstinapi.in (GST lookup), Cashfree VAHAN (number plate → car), Gmail (IT mailbox for dataentry), "Other app" (calls POST /api/notify/customer with an API key).

Connections: Meta → Relay (webhook); Bot → Relay (pull/lease/ack, outbound HTTPS only); Bot → Meta (send text, buttons, lists, templates, documents, images); Bot ↔ Dealer Portal; Bot ↔ Odoo; Bot ↔ Gemini; Bot ↔ Postgres; Bot ↔ ProcureHub API (advance orders); Bot → Shopify, GST API, VAHAN; Dataentry ↔ Gmail and Dealer Portal; Dealer Portal ↔ Odoo (sync); Other app → Bot :3011 notify API.
Deploy: developer PC runs scripts/deploy-ec2.sh (tar over SSH → docker build → health check "[boot] ready" → auto-rollback to n-1 on failure).
```

---

## 2. Bot internals — components

```
Cloud architecture diagram (component view): "AutoFlow bot — internal components" inside container cartrends-autoflow. Group components into labelled layers, left to right.

1. Intake (src/wa): relayPoller (pulls every 2 s, re-verifies HMAC signature with WA_APP_SECRET, per-chat serial queue, 3 retries then drop, burst-merge of a customer's texts within 2.2 s), cloudTransport (Graph API send: text split at 3800 chars, reply buttons ≤3 / list 4–10, Approve/Reject buttons "OK <id>"/"NO <id>", templates, documents, images, typing indicator, media download), seen (dedupe 24 h), deliveryWatch (failed deliveries, resend to approvers).
2. Handler chain: admin commands (REPORT, ORDERS, LOSS, LEARN, CUSTOMER ADD, OFFER, CN, HELP) → escalation (helper replies "E<n> …") → customerBot.handleMessage (wrapped by pipeline/shadow).
3. Routing (pipeline/route): forBot (allowed DMs, bot-created groups only), roles: customer, sales team, admin, staff, approvers, accountant, helper, teacher, Tez team. Operator vs customer split.
4. AI agents (src/agent, LangChain createAgent + LangGraph): Customer Agent (writes every customer reply; tools; Postgres checkpointer; 90 s turn deadline; max 10 tool calls; reply verifier + regex guards; lessons), Staff Agent (sales team/admin; "desk" tool re-enters the deterministic desk; order, discount, approval, ledger tools), Verifier (second model call: ok/problem + rewrite), Memory (cart note + customer notes + running summary + last 20 messages).
5. Deterministic desk & domain (src/core): salesOrder (agent orders for a customer), orders + soReview + punchRefused (cart → portal punch → review), availability + rates + parts (stock, price, part search), advanceOrders / etaConsent / etaAsk (out-of-stock via ProcureHub), discountSetup + bulkDiscount + discountCheck + discountWatch, customerCreate + agentGroups (new accounts), creditException, lossBilling + lossPortal, payments + chequeSubmissions + chequeWatch + creditNotes + mrpIssues, collectionReminders, pendency, outstandingReport, dailyApprovalReport, escalation (human in the loop), learning + knowledge + kb (pgvector knowledge base), notifyContext, groups/groupChat, behavior events, agentMap.
6. Media (pipeline/media + core/ai, ocr, sheet, documents, speech): photo/handwriting (Gemini vision), PDF (pdfplumber/PyMuPDF), Excel/CSV, voice notes (Gemini transcription).
7. Persistence: store (state.json, atomic write, debounced 2 s), chatState (per-chat slots), chatLog (chats.jsonl), approvalLog, metrics, llmUsage, Postgres repositories.
8. Integrations (src/integrations): dealerPortal (+ portalContracts id-kind checks), odoo, procureHub, shopify + siteCatalog, gst, vahan, speech, web search.
9. HTTP (src/console/server.js, Express): console 3010 (DASHBOARD_KEY cookie login), dashboard server 3011, POST /api/notify/customer (x-api-key), /api/kb (bearer token), React web app (Dashboard, Console, LLM usage, Purchase-bot link).
10. Scheduler (node-cron, IST) and interval pollers.

Show main arrows: Intake → Handler chain → Routing → (customer) Customer Agent / (staff) Staff Agent → tools → domain modules → Integrations; domain ↔ Persistence; Scheduler → domain modules → cloudTransport.
```

---

## 3. One message, end to end

```
Sequence diagram: "One WhatsApp message, end to end".
Participants: Customer, Meta Cloud API, Render Relay, relayPoller, seen (dedupe), customerBot, Customer Agent (LangGraph), Tools, Dealer Portal, Gemini, Verifier, state.json/Postgres, cloudTransport.

1. Customer sends a WhatsApp message (text, photo, PDF, Excel or voice).
2. Meta POSTs the webhook to Render Relay; Relay checks X-Hub-Signature and queues it.
3. Loop every 2 s: relayPoller GET /pull?lease=1 (Bearer secret); Relay returns leased events (not deleted).
4. relayPoller re-verifies the HMAC on the raw body; forged → ack and drop.
5. relayPoller ignores events for another phone_number_id; downloads media to base64; merges a customer's quick texts (burst window 2.2 s).
6. seen.begin(id): duplicate → skip.
7. Per-chat queue: same chat serial, different chats parallel.
8. customerBot.handleMessage: forBot check, role, 24-h window noted, typing indicator, conversation recorded.
9. Customer path: media read into facts (Gemini vision / transcription), then agent.handle(chatId, text).
10. Customer Agent loads checkpoint + memory context (cart, notes, summary, last 20 messages) from Postgres.
11. Agent loop (≤10 tool calls, 90 s deadline): Gemini chooses tools → Tools call Dealer Portal (stock, price, punch), Postgres KB, web search → results back to Gemini.
12. Draft reply → Verifier / regex guards (no invented money, ids, approvals, "order placed"); on failure one rewrite with the reason, else safe fallback; the mistake is saved as a lesson.
13. cloudTransport sends the reply (split into 2–3 short bubbles) to Meta → Customer.
14. state.json saved (debounced), chats.jsonl appended, seen.done(id).
15. relayPoller POST /ack {ids} → Relay deletes the event. On error: retried up to 3 times, then acked and dropped; customer gets one apology line and admins an alert.
Alt: staff sender → Staff Agent instead of Customer Agent. Alt: model out of credit → fixed fallback replies.
```

---

## 4. Gate chain inside handleMessage

```
Flowchart: "customerBot.handleMessage — gate chain" (first gate that settles the message replies).

Start: message in →
Decision "For the bot?" (allowed DM / bot-created group / not our own number / not staff talking in a group) — no → Ignore.
→ Bookkeeping: note 24-h window; resend undelivered approvals; next-day resend of pending approvals to approvers; credit-exception and lesson button taps; deliver queued notices.
→ Typing indicator, language note, behaviour event, echo guard, record conversation.
→ Decision "Answer to an ETA / advance-order question?" yes → etaOffer / etaConsent / purchase-ETA handler.
→ Decision "Fixed request?" (MRP-xxxx, credit days, credit note, cheque submission, order self-confirm, Tez 'done', choice from a list) yes → fixed handler.
→ Decision "Sender is operator (sales team, admin, approver, accountant, helper, Tez, creation team)?"
   No (customer) → Account-form media (shop photo / location) → read media for agent → payment screenshot to accountant → CUSTOMER AGENT (LLM) → reply. If agent unavailable → fallback (greeting, accounts question to accountant, escalate).
   Yes (operator) →
     "hi" → fresh start (clear open work, say what was closed).
     → Decision "Staff agent takes it?" yes → STAFF AGENT (LLM) with desk tool (desk re-enters this chain with m._desk).
     → Pending enquiry / recall ORD → account form answers → discount setup answers → media handler.
     → Decision "Approval reply?" : OK/NO PAY- (accountant) | DSC-/DSB- (discount approver) | ORD- (loss approver / Sales Head) | WA- (account approver) | bare ok/no or number from pick list → decide handler, then show next pending.
     → Create-customer ask, discount change, number plate (VAHAN), greeting, cancel ask, new cart.
     → route.handleRoles: salesOrder (agent orders for a customer), partApprovals (data-entry desk).
     → Order gates: only/available edits, ORD-nnn cancel/details, own-account questions, SO review (Sahi hai? → confirm/edit/cancel), voice order, part info, list edits, ask quantity, clarify.
     → Parser (parseCustomerMessage) → processOrderLines / afterGates.
     → Understand model (followModel) → order read-back / order status / chat / re-ask open question.
     → Escalate to helper (never silent).
End: reply sent.
```

---

## 5. Customer agent (LLM) and its tools

```
Cloud architecture diagram: "Customer Agent and Staff Agent — tools".

Centre: "Customer Agent" (LangChain createAgent, Gemini gemini-3.5-flash-lite, temperature 0.2). Around it: System prompt (persona 'Prateek', language rules, learning prompt, tool index), Memory middleware (cart note, customer notes, running summary, last 20 messages), Tool-call limit 10, Postgres checkpointer (thread = chatId#session; new session on greeting), Verifier + guards, Lessons store, 'ask_a_person' interrupt → Helper → resume.

Tool groups (each a box with its tools):
- Parts: lookup_known_part, search_catalogue_index (pgvector bot_parts), search_portal_catalogue, find_part, resolve_order_list.
- Web & photos: search_the_web (grounded, ≥90 confidence), identify_part_from_photo, shopify_image.
- Price & stock: check_stock_and_price, my_discounts, part_status, check_shortages.
- Cart & order: show_cart, add_to_order, change_quantity, remove_from_order, confirm_order (portal punch), cancel_order, payment_done, eta_offer (advance order), answer_order_check.
- Account & fulfilment: lookup_customer, my_account (balance, credit notes, orders), order_status, invoice_status, signed_bill, account_form (open own account), lookup_vehicle (VAHAN).
- Knowledge: answer_business_question (approved KB), answer_general_chat, find_similar_past_question (historical chats).
- People: ask_a_person (specialist), ask_credit_exception (CRX to Prateek Sir), report_wrong_mrp / mrp_report_status, ask_teacher / note_mistake (learning).

Second centre: "Staff Agent" (thread staff:<chat>#n) with: desk (instruction to deterministic desk), find_customer, use_customer, cart tools for that customer, reduce_discount, place_order, request_discount (DSC), bulk_discount (DSB Excel), request_credit_note (CNR), new_account (WA- form), send_ledger (Odoo PDF), list_invoices, send_invoice, recent_orders, send_signed_bill, pending_enquiries, recall_enquiry, pending_approvals, decide_request, lookup_vehicle, find_part, teacher tools (teach_bot, decide_lesson).

Tool targets (right): Dealer Portal API, Postgres (KB, parts vectors, checkpoints), Odoo, Shopify, Gemini web search, VAHAN, WhatsApp (to approvers/helper).
```

---

## 6. Customer order → portal punch

```
Sequence diagram: "Customer order to Dealer Portal punch".
Participants: Customer, Customer Agent, Tools (resolve_order_list / check_stock_and_price / add_to_order / confirm_order), payments, Dealer Portal (staff login of the agent, else sales login), Accountant, Prateek Sir, Odoo, Customer's sales agent.

1. Customer: "16510M68K10 x2, 2630002752 x40" (or photo / voice / Excel).
2. Agent → resolve_order_list → Portal PUSH_ORDER/commercial-analyze: stock, MRP, discount rule, rate per line; unknown parts get close matches.
3. Agent → add_to_order → cart saved in state (per chat).
4. Agent replies with the cart (price, stock) and asks to confirm.
5. Customer: "haan / ok".
6. Agent → confirm_order. Checks: due balance (payments) → if due and no credit room → order held, PAY- request to Accountant, customer gets UPI QR; held orders re-checked every 15 min.
7. Punch: POST purchase-orders/confirm (only in-stock lines, in-stock qty) using the agent's own portal login when the order came from that agent's number.
8. Alt 409 credit hold → punchRefused explains; credit exception CRX to Prateek Sir (Done/Reject).
9. Alt LOSS_BILLING_DETECTED → POST /finance/approval-requests; Prateek Sir notified; lossPortal polls every 10 min and punches on approval.
10. Portal returns order id → ORD-nnnn mapped (bot_order_map); SO PDF from /odoo/documents/so/pdf.
11. Self-confirm (ORDER_SELF_CONFIRM): customer/agent "OK" → POST /orders/{id}/confirm-do; edit = DELETE + punch again; cancel = DELETE /orders/{id}.
12. Out-of-stock lines → eta_offer: advance order via ProcureHub API (ETA-ref), agent yes/no, polled every 3 min.
13. cancelWatch (10 min) tells customer and agent if the portal later cancels the order.
```

---

## 7. Discount setup & approval (DSC / DSB)

```
Sequence diagram: "Discount rule setup and approval".
Participants: Sales Agent, Staff Agent / discountSetup, discountCheck, Dealer Portal (admin + approver logins), Arun Sir (discount approver), Prateek Sir (Super Admin on portal), discountWatch, Customer.

1. Agent: "Satguru Motors ka discount setup karna hai" → bot finds the customer (account → dealer id via odoo_partner_id).
2. Bot asks: brand-wise or part-wise? Agent answers step by step (brand/part, % or sale rate, min/max qty, min/max amount, validity) OR sends an Excel sheet (type "format" for the template).
3. discountCheck per rule: brand exists on portal (/parts/brands), part exists + MRP, sale rate → % off MRP, limits sane, existing rule → becomes a CHANGE. Part name stored beside part number.
4. Agent confirms "haan" → request filed: DSC-xxxx (single) or DSB-xxxx (batch of rules).
5. Bot sends Arun Sir an approval message with Approve/Reject buttons (customer, part no + part name, %, MRP → sale price, limits, asked by). If his 24-h window is closed: held as undelivered and sent when he next writes; every day his first message re-sends all still-pending requests (no age limit).
6. Arun Sir: "OK DSC-xxxx" (or NO → agent told, nothing written).
7. On OK: POST /discount-rules/ (new) or PUT (change) with approval_status PENDING, valid from midnight yesterday; rule name "<customer> <target> <n>% (by <agent>)". Agent and Prateek Sir told.
8. Prateek Sir approves or rejects the rule on the Dealer Portal (Super Admin; /discount-rules/{id}/review).
9. discountWatch polls every 5 min → APPROVED: agent told + customer gets "discount set" message; REJECTED: agent only; 14 days still pending → stops watching.
10. Approved rules are applied by the portal at punch and by the bot in quotes (most specific wins: part > brand > all parts).
```

---

## 8. New customer account (WA-)

```
Sequence diagram: "New customer account opening".
Participants: Sales Agent or Customer, Bot (customerCreate form), GST API, Arun Sir (agent-opened accounts) / Prateek Sir (self-opened), Dealer Portal (admin login), Odoo, agentGroups, Tez Experts, discountSetup.

1. Agent: "New customer create karna hai" (or customer opens own account via account_form tool).
2. Bot asks the customer's WhatsApp number, then GST number → GST API fills legal name, address, state; failed GST → review step.
3. Bot collects shop photo, location pin, collection days, credit limit; form kept until complete, cancelled or "hi" (paused, never timed out).
4. Form complete → request WA-XXXXXXXX → approver with Approve/Reject buttons (photo as caption + buttons).
5. Bot asks the agent for an optional discount rule; rules wait on the account request.
6. Approver "OK WA-…" → POST /users/customer/create (sales representative = agent's portal login; refused if that login is not an active portal user).
7. Odoo ensurePartner creates res.partner; agentGroups sets the agent group via PATCH /account/update/customer-agent-mapping (Super Admin may need to approve the mapping).
8. Pending discount rules for this account go to the portal (as in the discount flow).
9. Agent and decision-notify list told; Tez Experts asked to add it on Tez ERP and reply "done".
10. Reject → agent told with the reason; rules dropped.
```

---

## 9. Notify API (other app → customer)

```
Sequence diagram: "Notify API — another app has the bot message a customer".
Participants: Other App, Bot HTTP server (:3011), escalation.windowOpen, Meta Cloud API, Customer, notifyContext, Customer Agent.

1. Other App: POST http://<host>:3011/api/notify/customer, header x-api-key, JSON {phone, params[], name?, context (order no, items, eta), introduce?}.
2. Server checks: key set (503 if not), 10 wrong keys / 15 min → 429, wrong key → 401, template configured, phone is an Indian mobile (400 otherwise).
3. Server → Meta: send approved template CUSTOMER_NOTIFY_TEMPLATE with params as {{1}}, {{2}}…; Meta error (e.g. 131042 billing) → 502 {sent:false, error}.
4. Message logged in chats.jsonl.
5. Intro: if the customer wrote in the last 24 h → send one-line text "Namaste <name> ji 🙏 Main Prateek, Cartrends se. Parts, rate ya order — kuch bhi chahiye to yahin message kijiye." (introduced = sent); else intro deferred (introduced = on first reply); introduce:false → skipped.
6. notifyContext.record(phone, template text, order context, introPending).
7. Response 200 {sent:true, to, template, messageId, introduced}.
8. Later the customer replies → Customer Agent receives a note in front of the message: the update we sent + the order context (+ "open with the one-line intro" when pending) → answers about that order.
```

---

## 10. Scheduled jobs & pollers

```
Flowchart: "Scheduled jobs and background pollers (IST)". Two swimlanes.

Lane A — Daily cron (node-cron, Asia/Kolkata):
03:15 orderArchive (closed orders → bot_orders_archive) →
09:00 outstandingReport (Odoo receivables grouped by agent → Prateek Sir, Arun Sir; PDF) →
10:00 collectionReminders (2 days before collection day; only customers who chatted in 24 h) →
11:00 & 17:00 restockWatch (back-in-stock alerts) →
18:00 dailyApprovalReport (CSV to Sales Heads) →
19:00 pendency report (held orders → Arun, Prateek) + per-agent pendency →
20:00 admin daily report.

Lane B — Interval pollers:
every 2 s relay pull; every 5 min discountWatch (portal rule approvals); every 10 min lossPortal (loss-billing approvals), cancelWatch (orders cancelled on portal), chatState janitor; every 15 min held-order re-check, chequeWatch (bounced cheques); every 120 s cheque-submission PDC watch; every 3 min etaAsk (ProcureHub advance orders); every 1 h KB + phrase embedding catch-up; every 6 h agentGroups (map new accounts to agents) and GST index + agent map refresh (full portal customer list, ~85 s); every 24 h website catalogue freshness; 30 s after boot resend undelivered approvals.

Boot sequence box: load state → attach admin + escalation handlers → start console/dashboard servers → scheduler → bots → relay poller → background warm-ups (GST index, site catalogue, KB health + embedding backfill, phrase memory, agent checkpointer, LLM usage helper) → "[boot] ready".
```

---

## 11. Data model (Postgres + state.json)

```
Entity relationship diagram: "AutoFlow data model".

Postgres (pgvector) tables:
- bot_knowledge (id PK, canonical_question, answer, category, subcategory, keywords[], scope [global/customer/agent/customer_agent], customer_id, agent_id, source, source_message_id, status [pending_review/approved…], embedding vector(768), usage_count, last_used_at, supersedes_id FK→bot_knowledge, approved_by, approved_at, created_at, updated_at)
- bot_escalations (id PK, local_ref, customer_id, agent_id, conversation_id, customer_message_id, question, reason, status, assigned_to, prateek_response, response_message_id, knowledge_id FK→bot_knowledge, created_at, answered_at)
- bot_knowledge_misses (id PK, question, customer_id, agent_id, best_score, reason, created_at)
- bot_parts (id PK, part_no, norm_part_no UNIQUE, name, brand, fitment, category, searchable, embedding vector(768), source, source_file, active; trigram index) ; bot_parts_imports
- bot_part_aliases (id PK, phrase, norm_phrase UNIQUE, part_no, norm_part_no, part_name, source, taught_by, embedding vector(768), hits, last_used_at)
- bot_slang (id PK, term, norm_term UNIQUE, meaning, examples[], taught_by, embedding vector(768), uses, last_used_at)
- bot_poc_numbers (phone PK, account_id, account_name, account_phone, branch_id, gst_no, label, added_by, added_at)
- bot_customer_events (id PK, phone, account_id, type [message/part_enquiry/order_place], chat_id, data jsonb, at)
- bot_order_map (bot_order_id PK ORD-nnnn, portal_order_id, unallocated_order_id, odoo_so, account_id, customer_name, chat_id, punched_by, punched_at)
- bot_orders_archive (id PK, chat_id, status, created_at, closed_at, data jsonb, archived_at)
- bot_llm_calls (id PK, at, feature, model, input_tokens, output_tokens, cost_usd, priced_by, ms)
- historical_imports (id PK, file_name, file_hash, chats, messages, examples, mappings, stats) → historical_chat_examples (id PK, import_id FK, conversation_id, customer_message, employee_response, intent, resolved_part_no, embedding vector(768), review_status) ; historical_part_mappings (id PK, phrase, resolved_part_no, evidence_count, confidence, portal_verified, review_status)
- LangGraph checkpoint tables (thread_id = chatId#session or staff:<chat>#n)
Relations: bot_escalations n–1 bot_knowledge (answer becomes knowledge); bot_knowledge supersedes bot_knowledge; bot_part_aliases n–1 bot_parts (by norm_part_no); historical_chat_examples n–1 historical_imports; bot_order_map 1–1 bot_orders_archive (bot_order_id = id); bot_customer_events n–1 bot_poc_numbers (account_id).

state.json (/data, one JSON document) main collections:
- orders (id ORD-nnnn, chatId, customer, lines, status, portalOrderId)
- customers (phone, name, addedAt), knowledge {aliases, notes}, conversations (per chat turns), groups, soReview, escalationsOpen, agentLessons, seenMessages, chatLang
- chatState slots: discountRequests (DSC-xxxx: customer, rule {kind, target, partName, value, mrp, limits}, status, by, chatId), discountBatches (DSB-xxxx → requestIds), discount.awaitingPortal (ruleId → agent/customer), customerCreate (WA- forms), payments.requests (PAY-), creditException (CRX-), creditNotes (CNR-), chequeSubs (CHQ-), mrpIssues (MRP-), advance.offers (ETA-), delivery.undelivered, approvals.dailyResend, notify.sent, agent.session, staffAgent.session, sales.session.
Relations: discountBatches 1–n discountRequests; discountRequests n–1 customerCreate (accountRequestId); orders 1–1 bot_order_map; discount.awaitingPortal 1–1 discountRequests.

Files: /shared/chats.jsonl (every message in/out), approvals.jsonl (every request/decision), behavior-events.jsonl; /data/logs/YYYY-MM-DD.jsonl, agent-map.json (account → agent from portal), learning/*.json.
```

---

### Notes

- The code lives in `C:\Project\Autoflow-main\src`. For a single "everything" view, use prompt 2. For a review, use prompts 3, 6 and 7.
- No secrets, keys or customer phone numbers are in these prompts. Keep it that way if you edit them.
