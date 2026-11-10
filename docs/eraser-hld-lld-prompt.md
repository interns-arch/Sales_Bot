Create ONE cloud-architecture diagram with two clearly labelled zones, side by side: left zone "HLD – High Level Design", right zone "LLD – Low Level Design". Connect matching boxes between the zones with dashed lines. Use icons (WhatsApp, AWS EC2, Docker, Google Gemini, database, Node.js, React). Colour groups: users = green, channels = teal, bot server = blue, AI = purple, external systems = orange, storage = grey.

System name: "Cartrends AutoFlow – WhatsApp B2B Auto-Parts Bot"

==================== HLD (left zone) ====================

Actors (left edge):
- Customers (garages / retailers) – 1:1 WhatsApp chat
- Customer WhatsApp groups
- Staff: sales agents, warehouse, finance/collection, approvers, admins
- Founder / Management (dashboard)

Channels:
- Meta WhatsApp Cloud API (bot number, direct chats, webhooks + templates)
- Whapi / SensiBot (WhatsApp groups)

Core platform (box "AWS EC2 – Docker container cartrends-autoflow, Node.js"):
- Webhook receiver + message pipeline
- AI Agent (Google Gemini 3.5 Flash Lite) with tools
- Business bots: Customer, Purchase, Warehouse, Finance, Helpdesk
- Schedulers (morning follow-up 9:00, payment reminders 10:00, back-in-stock, cart nudges, reports)
- Admin Console / Dashboard (React web app)

External systems:
- Vagmine Dealer Portal API (parts search, price/stock analyze, commercial-analyze, order confirm, SO PDF, customers, agent mapping, credit control)
- Odoo ERP (sales orders, SO PDF)
- ProcureHub purchase bot (advance orders via API)
- GST / Vahan lookup, Shopify / site catalog, IVR, mailbox

Storage:
- /data volume: state.json, daily logs (jsonl), agent maps, sales agents, media (8 GB cap)
- Knowledge base + learning store (embeddings)
- Shared chat log (chats.jsonl)

HLD flow arrows:
Customer/Group → WhatsApp (Meta / Whapi) → Webhook → Pipeline → AI Agent ↔ Dealer Portal / Odoo → Reply back via WhatsApp.
Staff ↔ same flow for approvals, payments, collections.
Founder → Console → Bot data.
Schedulers → WhatsApp (proactive messages).
Deploy: Developer → scripts/deploy-ec2.sh → versioned Docker image on EC2 (live + previous for rollback).

==================== LLD (right zone) ====================

Show these as nested boxes (module → files) with numbered arrows for the message sequence.

1. Transport layer (src/wa):
   cloudTransport.js (Meta send/receive, greet-once, team-name filter), transport.js, signature.js (webhook verify), relayPoller.js
   integrations/whapi.js, sensibot.js (group messages, group names)

2. Pipeline (src/pipeline):
   route.js (who is it: customer / staff / group / bot) → media.js (photo, PDF, voice → OCR / speech) → understand.js → shadow.js

3. Bots (src/bots):
   customerBot.js (main entry: chats, groups, payment photos, payer lookup), purchaseBot.js, warehouseBot.js, financeBot.js, helpdeskBot.js

4. AI Agent (src/agent):
   index.js (agent loop) → prompt.js + context.js + memory.js + lessons.js → Gemini → verifier.js (checks reply before send)
   staff.js (staff agent)
   tools/: parts, partFacts, orders, staffOrders, advance, commerce, fulfilment, customerChecks, creditException, collectionDays, beat, escalation, staffApprovals, knowledge, learning, askAgent, web, workflows

5. Core domain services (src/core), group them:
   - Parts: partSearch, partCard, optionCard (stock + MRP), partOptions, partFamily, packSize, packs.json, availability, restockWatch
   - Orders & cart: orders, cartDraft, cartNo, cartNudge, listJob / listParse (take_list), advanceOrders, salesOrder, orderUpdates, deliveryWatch, cancelWatch
   - Customers & agents: customers, customerLookup, customerMatch, customerAgent, agentMap, agentCustomers, beatRoute, customerGroup, groupContext
   - Money: payments, groupPayment, cheques, chequeWatch, creditTerms, creditBlock, collectionDays, collectionReminders, creditNotes, discountCheck, bulkDiscount
   - Conversation: convo/engine, convo/live, convo/memory, convo/handover, chatState, greetOnce, teamNames, safeText, lang
   - Learning: kb/ (embeddings, retrieval, learner, validator), learning.js, knowledge.js, history/
   - Schedulers: morningFollowup, cartNudge, restockWatch, collectionReminders, dailyApprovalReport, outstandingReport
   - Notifications: fyi (management copies), escalation, notifyContext

6. Integrations (src/integrations):
   dealerPortal.js → endpoints: /PUSH_ORDER/analyze, /PUSH_ORDER/commercial-analyze, /purchase-orders/confirm, /orders/{id}/confirm-do, /odoo/documents/so/pdf, /users/customers/list, /accounts/search, agent mapping (Cloudflare Access headers)
   odoo.js, gst.js, vahan.js, shopify.js, siteCatalog.js, ivr.js, speech.js, mailbox.js, portalContracts.js

7. Storage (src/store.js, bus.js): state.json, logs/YYYY-MM-DD.jsonl, agent-map.json, agent-customers.json, sales-agents.json, media files, KB db

8. Console (src/console): server.js (REST API: chats, history, KB routes) → React web UI (web/src/pages/Console.jsx)

LLD sequence (numbered arrows) for "customer orders a part":
1 WhatsApp webhook → cloudTransport
2 → pipeline/route (customer?) → media (if photo)
3 → customerBot → agent/index
4 Agent calls tool parts → dealerPortal /PUSH_ORDER/analyze (price + stock)
5 → optionCard sent to customer
6 Customer says "haan" → tool orders → cartDraft → dealerPortal commercial-analyze → /purchase-orders/confirm
7 → confirm-do → Odoo SO PDF → sent to customer + sales agent (from agentMap)
8 Everything logged to store / chat log; console shows it

Second small sequence for "payment photo in group":
group photo → whapi → media/ocr (cheque / UPI / bank / QR) → groupPayment → findPayer (agentMap + portal) → collection group → staff confirm

Layout: HLD left, LLD right, title at top, legend of colours at bottom-right.
