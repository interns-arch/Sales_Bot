# Global Conversation Engine: audit and Module 1

The bot is Node.js. The modules are built in Node, on what is already there.

## What already exists

| Need | Already in the bot | Gap Module 1 fills |
|---|---|---|
| Capture every message | `core/chatLog`, called from `wa/transport` (both directions) and `integrations/whapi` `othersOf` (voice, video and the rest). Written to `chats.jsonl` and `bot_chat_messages` | No customer, quoted message or conversation; a video logged as "file" |
| 1:1 or group | `whapiGroup`, `sensibotGroup`, `isGroup`, the `wag-` and `sbg-` chat ids | One key for a group, whichever path it came by |
| Duplicates | `core/seen` (24 hours, handling only), `chatLog.groupIds` | Stored once, for good, by a unique key |
| Quoted message | `m.contextId`, `quotable` (last 40 per chat, in memory), `whapi.quotedFor` | Kept permanently, both directions |
| Short-term memory | `core/conversation` (20 turns, summary, 3 days), `core/groupContext` (15 lines, 24 hours), LangGraph checkpoints | Conversations inside a group; anything older than days |
| Who a customer is | `groupCustomer.get`, `customers.resolve`, `salesOrder.activeCustomer`, `pocBook` | Stored on each message |
| Staff or customer | `groupCustomer.isStaffNumber`, `staffDirectory`, `salesAgents` | Module 2 reads the full role; Module 1 keeps staff or customer |
| Shadow running | `pipeline/shadow` (model beside the bot, to a file), `wa/pyMirror` | Own flag, own tables |
| Takeover, orders, loss, documents | `core/takeover`, `core/orders`, `core/lossPortal`, `core/customerDocs`, `core/orderUpdates` | Later modules build on these |

## How the modules map onto this

| Module | Builds on | Note from the audit |
|---|---|---|
| 2 Message Intelligence | `is_caption`, `quoted_id`, `mentions`, `customerForBot`, `forBot`, `replyReader` | Caption rule is already live for the advance order questions (`captionOnly`) |
| 3 Context and tasks | `core/convo`, `offeredParts`, `partOptions`, carts | Conversations here are by person and quote. Tasks are finer |
| 4 Customer memory | `core/behavior`, `bot_customer_events`, `kb/embeddings`, pgvector | Key memory on `customer_id` |
| 5 Part search | `partHunt`, `partFamily`, `availability`, `partOptions` | Conflicts with today's rule: see below |
| 6 Handover | `core/takeover`, group checks | Already holds and resumes; needs staff replies in context |
| 7 Order tracking | `core/orderMap`, `customerLookup`, portal `order()` | |
| 8 Loss billing | `core/lossPortal`, `core/lossBilling`, `core/advanceNo` | **Changes a founder rule:** on 10 Oct loss billing went straight to the portal, with Prateek Sir only informed. Module 8 puts his approval first |
| 9 SO and invoice | `core/customerDocs`, `core/orderUpdates`, `whapi.replyTo` | Whapi quotes only for 10 minutes today; Cloud API replies do not quote yet |
| 10 Regression | `scripts/smoke.js` and the 12-group report | |

Module 5 Case A says show only the exact part. The bot's Maruti twin rule (`core/partFamily`, founder, 2 Nov) shows every revision of a number. One has to give way. Module 5 keeps the 2 Nov rule by default (`CONVERSATION_PART_EXACT=family`) and records how often it matters, until the founder decides.

## Module 1

`CONVERSATION_ENGINE=off` (default), `shadow` or `on`. `CONVERSATION_IDLE_HOURS` (default 12).

- `core/convo/engine.js`: reads each message, stores it, places it in a conversation, keeps the summary, parts and what is unanswered. Read back with `context()` and `resume()`.
- `core/convo/pgRepo.js`: the store. `core/convo/memRepo.js`: the same in memory, for tests.
- `migrations/011_conversation_engine.sql`, with its `.down.sql`: two new tables, nothing existing touched.
- `core/chatLog` hands every message over, inside a `try`, and work runs later on a queue per chat.

Which conversation, by rule and in this order: what it quotes; in a 1:1 chat, the current one for that customer; in a group, that person's own; our staff with no quote go to whoever is waiting, else their own, else what was active in the last 30 minutes. A new one starts after the idle hours or on a bare "hi". Old ones are not closed.

## Module 2

`CONVERSATION_INTELLIGENCE=off` (default) or `shadow`. `CONVERSATION_INTELLIGENCE_MODEL=on` lets the model name an intent the rules left open; off by default because it costs credit.

- `core/convo/intelligence.js`: sender role, audience, intent, attachment meaning, new or going on, answer to our question, whether it needs a reply. Each with its reason.
- `migrations/012_message_insights.sql`, with its `.down.sql`: one new table, read by nothing in the bot.
- `scripts/conv-report.js [hours]`: read-only comparison with what the bot did. Run in the bot's container.

The rules have the last word. Words on a photo are never an answer. A yes counts only against an open question of ours, from the person asked. "ok" is never an order confirmation. With no evidence of whom someone means, the audience is "unknown".

## Module 3

`CONVERSATION_TASKS=off` (default) or `shadow`. Needs `CONVERSATION_INTELLIGENCE=shadow`.

- `core/convo/tasks.js`: each enquiry, order, payment, complaint or decision on one of our numbers is a task. A message attaches to one, starts one, is on none, or could be several, in which case the tasks it could be are kept and nothing is guessed.
- `core/convo/contextBuilder.js`: the group, customer and task contexts for one message, read only, with who said what. Carts and held orders come from the bot's own record and are marked so.
- `migrations/013_conversation_tasks.sql`, with its `.down.sql`: two new tables, read by nothing in the bot.

A task's stage is what we said (`draft_said`, `punched_said`), not what the portal holds; that is Module 7. Time closes nothing.

## Module 4

`CONVERSATION_MEMORY=off` (default) or `shadow`. Needs Module 3. `CONVERSATION_MEMORY_EMBED=on` turns on search by meaning; off by default because embedding costs credit.

- `core/convo/memory.js`: cars, parts asked for and parts named, per portal account, each counted with its source messages. `recall()` adds placed orders from the bot's record, `core/behavior`'s preferences, what is unresolved, and past summaries. `correct()` marks a wrong fact, and new mentions do not revive it.
- `migrations/014_customer_memory.sql`, with its `.down.sql`: two new tables, read by nothing in the bot.

Only a verified account is remembered, never a similar name. Search by meaning stays inside one customer, and with no vector it finds nothing.

## Module 5

`CONVERSATION_PART_SEARCH=off` (default) or `shadow`. Needs Module 3. `CONVERSATION_PART_EXACT=family` (default) or `only`.

- `core/convo/partSearch.js`: for each part asked, what the rules would show, in `bot_part_searches`, and how the bot's next reply naming a part compares (`verdict`). Migration 015.
- Uses only the portal's `GET /search`, one at a time, 10 seconds at most. It never calls the price check, which adds a row to the portal's enquiry log on every call. Tried live on 4 Nov: the log did not change.
- From that search: a row with no stock is out of stock; no row is a number that does not exist; an error is `unverified`, never "not found".
- The search is sorted by stock, so it reads 200 rows: the exact row can sit behind others.
- An alternative is another Maruti revision (`core/partFamily`). The same name on the same car is `related`, with `fitClaimed: false`. The catalogue holds no compatibility data, so nothing more can be claimed.
- Its price is not the customer's, so a proposed reply carries none. Before going live, prices must come from the price check at the moment of the answer.
- Web and vector search cost credit, so shadow names them as the next step and does not run them.

Test: `npm run test:part-search`. Report: `scripts/conv-report.js`.

## Module 6

`CONVERSATION_HANDOVER=off` (default) or `shadow`. Needs Module 2. `CONVERSATION_HANDOVER_HOLD_MIN` (default 30).

- `core/convo/handover.js`: `bot`, `taken_over`, `staff_engaged`, `addressed_person`, per conversation in a group and per chat in a 1:1. Migration 016: the current state, and every change.
- `core/takeover` still decides live, and is only read here.
- Records what waits (`pending`), what a person replied to (`replied_to`), their replies, and the plan for when it ends: answer the latest once with all of it, stay silent after a thanks, or read whether the person answered or only promised.
- The measure: `bot_spoke_during_handover`, and `bot_answered_handled` for a swipe on what a person already replied to. Replies with one of our numbers are marked, because collection passes a takeover on purpose.
- A message to a named person never runs out. Ending a state closes no job.

Test: `npm run test:handover`. Report: `scripts/conv-report.js`.

## Module 7

`CONVERSATION_ORDER_STATUS=off` (default) or `shadow`. Needs Module 2.

- `core/convo/orderStatus.js`: when someone asks, what the portal says now (`kind = 'asked'`), and each time the bot says an order was punched, booked or billed, whether the portal agrees (`kind = 'claim'`). Migration 017.
- Someone asked: the rules, or the live model calling `order_status` or `invoice_status` (one guarded line in `agent/tools/fulfilment.js`; `msg_key` starts `tool|`). The rules alone miss most wordings.
- GET only: `/orders/{id}`, `/orders/`, track and invoice status. One at a time, 15 seconds at most.
- One stage for each of cart, draft, advance offered, advance submitted, approval, payment or credit hold, punched, billed, dispatched, delivered, returned, cancelled. Only a portal row is punched; only a bill number is billed.
- The portal cannot tell a confirmed advance order from a normal one, and its ids for an account are not ours, so ownership goes by exact name.
- A customer sees only their own. A loss approval reads "being processed" to them.

Test: `npm run test:order-status`. Report: `scripts/conv-report.js`.

## Module 8

`CONVERSATION_LOSS=off` (default) or `shadow`. Migration 018; its tables hold cost figures, never for a customer.

- `core/convo/lossApproval.js`: Prateek Sir's approval first, then the portal's, as `decide()`, with no sending. `state` is what this workflow would wait for; `live` is what `core/lossPortal` really did. Today's rule (founder, 10 Oct) is unchanged: a loss goes straight to the portal and he is told. Going live reverses it, and is the founder's decision.
- Safeguards in `decide()`: no submission without his approval on these exact lines; the approver is the number the message came from; a repeat does nothing; a changed order is asked again.
- Who sees what: approver cost and loss, agent parts and selling price, customer one neutral line.
- Four guarded notes in `core/lossPortal` record each real request, approval, rejection and withdrawal. `audit()` records any loss word in a customer's chat, which must be 0.
- The WhatsApp fallback approval (`approvalKind: 'loss'`) is not observed.

Test: `npm run test:loss`. Report: `scripts/conv-report.js`.

## Module 9

`CONVERSATION_DOC_LINKS=off` (default) or `shadow`. Migration 019.

- `core/convo/docLinks.js`: each SO, advance order and bill PDF the bot sent, with its message id, chat and delivery, read from what already reaches the engine. No live send changes.
- A bill matches only by the order number in the bot's own file name, in the same chat; a split order's bill finds its parent from the portal. Otherwise it gets the fallback, which names the order.
- Going live needs: `cloudTransport.sendDocument` to take a reply id, Whapi's `quoted` past its 10 minutes, and a real test of how old a message each will quote.

Test: `npm run test:doc-links`. Report: `scripts/conv-report.js`.

## Module 10

- `npm run test:regression`: every module on together, with the real failures as scenarios.
- `node -r ./scripts/smoke-all-shadow.js scripts/smoke.js`: the whole simulated bot with every module on. Compare with plain `npm run smoke`: what the bot does must not change.
- The context now holds what the portal said when last asked, with when (`customer.verifiedOrders`). It is not a substitute for reading it fresh before answering.

Going live is one flag per module, each on results, and none is built to act yet.

## Going live

`CONVERSATION_LIVE` lists what acts; empty means all in shadow. `bash scripts/conv-live.sh status | on <names> | off`. It keeps a backup of `.env` and restarts only the bot. It cannot undo a message or an order.

- `quiet` (Module 6, `core/convo/live.js`): a customer's group message waits while our person is answering that customer, then is answered after the quiet time. Every doubt lets the bot reply.
- `context` (Modules 3, 4, 7): the model reads a short block about the group. Costs about 500 more tokens a group message.
- Module 8 for a customer's own order is live without a switch: Prateek Sir on WhatsApp first, then the portal (founder, 4 Nov). `LOSS_PORTAL=false` goes the old way.

Built, off until named in `CONVERSATION_LIVE`:

- `decide` (Step 9, `core/convo/decision.js`): each message gets reply, search, ask, act, escalate or silent, written beside what the bot did (`CONVERSATION_DECISIONS=shadow`, table `bot_conv_decisions`). Live it only keeps the bot silent where a customer swiped on our person's message; after the quiet time with no answer, the bot answers (`bot_conv_held`).
- `claims` (Module 7): the bot's own "punched" is checked with the portal; known wrong, the customer hears it is being confirmed and the admins are told.
- `parts` (Module 5): options for another car or the other side are dropped (logged as "would be dropped" while off), and the start of a number shows every number holding it. Maruti revisions stay.
- `billreply` (Module 9): a bill goes as a reply to its SO in that chat, by order number. Refused as a reply, it goes plain. A template cannot be a reply.

- `waiting`: a customer's message read as for a person is kept; after the quiet time, if nobody answered and the model says they still wait on the shop, the bot answers.
- `remind` (`core/takeover`): a takeover with a customer waiting over 30 minutes and nobody replying: the admins are told, every 6 hours, 9am to 9pm. Nothing is handed back.
- `askperson` (`agent/index`): the model reads the rule that a request for a person goes to their agent (`ask_my_agent`) each turn, and when it chooses silence on real words it looks once more.

- `promises` (`core/convo/promises`): the bot said it would confirm and come back. After 12 minutes with nothing sent, the model looks again with its tools. After 15 more, the team gets an enquiry (9am to 9pm). Our own groups and numbers are left out.

- `optioncard` (`core/optionCard`): when a search finds several parts, the bot sends the numbered list itself, in stock first, each with its MRP, rate and stock. A portal that cannot answer sends nothing here, and the model goes on as before.

`node scripts/replay-decisions.js` runs the decisions over the chat log, with no model and nothing written or sent.
