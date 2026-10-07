# Customer behaviour layer — implementation plan (7 Oct 2026)

## What the repo already has (inspected)
| Area | What exists | Used for this |
|---|---|---|
| Customer | `store.customers()` = `{phone,name}` only; `core/customers.resolve(phone)` → portal account `{buyerId,name,…}` (30-min cache); `pocBook` maps extra numbers to an account | subject = phone + portal account id |
| Messages | `chatLog` → `SHARED_DIR/chats.jsonl` (kind text/photo/voice/file); `lang.note` per chat | `message` events |
| Orders | `core/orders.js`; every punch — customer's own or an agent's for an account — ends in `punch()` (`status='confirmed'`); lines carry partNo, qty, rate, mrp, discountPercent (no brand) | `order_placed`, `order_cancelled` |
| Enquiries | `core/inquiries.record` (one choke point: partNo, qty, outcome) | `part_enquiry` |
| Escalation | `core/escalation.create` (reason) | `escalation` |
| Alternatives | `find_part` "options"; `add_to_order`; `advanceOrders.accept/decline` (ETA offer) | `options_offered`, `alternative_accepted/rejected`, `eta_offer_*` |
| Vehicle | `core/vehicle.remember` (per chat, 24 h) | `vehicle` events (kept long-term) |
| Agent | `createAgent` (LangChain) + `memory.contextMiddleware.wrapModelCall` builds the per-turn system note ("WHAT WE KNOW ABOUT THIS CUSTOMER") | profile is injected there |
| DB | Postgres via `core/kb/db` (`query` never throws); pgvector for KB/parts; runtime `CREATE TABLE IF NOT EXISTS` pattern (orderMap, pocBook); migrations `NNN_name.sql` | new table `bot_customer_events` |
| Brands | `bot_parts(norm_part_no, brand)` | brand of a part, at profile time |
| Cache | no Redis; in-memory Maps | profile cache (10 min) |
| Logs / tests | `store.log`; `scripts/smoke.js` sections with a faked DB pool | tests in a new smoke section |

No vector search or LLM is needed: every trait is a count over events.

## Design
1. **Events** (`core/behavior/events.js`) — append-only, objective facts only:
   `message {kind, lang, chars, hasPartNo, asks:{price,stock,discount,human}}`, `part_enquiry {partNo,qty,outcome}`,
   `order_placed {orderId, so, via self|agent, by, lines[{partNo,qty,rate,mrp,disc}], value}`, `order_cancelled`,
   `options_offered {parts}`, `alternative_accepted {partNo}`, `alternative_rejected {offered, how}`,
   `eta_offer_accepted|declined`, `escalation {reason}`, `vehicle {maker,model,year,fuel}`.
   Subject = customer phone (normalised) + portal account id when known. Staff/admin numbers are never subjects;
   an agent's order is recorded against the customer's account.
   Stored in Postgres `bot_customer_events` (created at runtime; migration 006 is the record). DB down → appended to
   `SHARED_DIR/behavior-events.jsonl` so nothing is lost. Kept 365 days.
2. **Profile** (`core/behavior/profile.js`) — derived on read from the last 365 days of events; each trait is from a
   fixed whitelist, carries its evidence count, and is only shown past a minimum sample. No free-text labels, no
   judgements ("cheap", "difficult" are impossible by construction — the text comes from templates).
3. **Use** — `askAgent` warms the profile; the agent's per-turn note gets "OBSERVED HABITS" (adapt the reply; never
   mention it to the customer). Console API `GET /api/behavior/:phone` and a panel in the chat view.
4. **Tests** — smoke section: recording, staff excluded, fallback file, each trait's threshold, no label words, the
   prompt note.
