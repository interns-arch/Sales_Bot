'use strict';
// WHEN TO ASK A HUMAN — and the pause while he answers.
//
// The rule the founder set: a person is asked only when the dealer portal
// could not answer. Everything upstream of this tool — the learned aliases,
// the catalogue index, the portal search, the web search, the approved
// knowledge — exists so that this tool is reached as rarely as possible.
//
// THIS TOOL DOES NOT RETURN. It calls LangGraph's interrupt(), which stops
// the graph mid-turn and checkpoints it. The customer is told a specialist is
// looking. When the specialist answers, the thread is resumed from exactly
// this point with his words, the model reads them like any other tool result,
// and writes the reply itself — so he is understood, not forwarded.
//
// core/escalation owns everything on the human side: the dedupe, the
// timeout, the waiters who asked the same thing, and the learning that stops
// the same question being asked twice. None of it is re-implemented here.
const { tool } = require('langchain');
const { interrupt } = require('@langchain/langgraph');
const { z } = require('zod');

const escalation = require('../../core/escalation');
const store = require('../../store');
const { contextFrom } = require('../context');

// ALREADY ASKED, ON THIS THREAD, FOR THIS THING.
//
// LangGraph re-runs the WHOLE node when a thread resumes — everything before
// interrupt() happens a second time. That is documented behaviour, and here
// it bit hard: on resume, escalation.create ran again, found the alias it had
// itself just taught the bot a moment earlier, answered "already learned, no
// human needed", and the tool returned that instead of ever reaching the
// specialist's words. The customer was left with nothing.
//
// So the question is remembered while it is in flight, and a re-entry goes
// straight to the interrupt to collect the answer.
//
// After a restart this map is empty and create() runs again — where it
// answers from what was learned, so the customer is still answered. Losing
// the polish is a fair price; losing the customer is not.
// A question for the accounts team, not the parts specialist.
const ACCOUNTS_RE = /\b(payment|pay|paid|ledger|balance|due|dues|outstanding|invoice|bill|billing|credit\s*note|cn|debit\s*note|cheque|check|pdc|refund|udhaar|udhar|baaki|baki|statement|tds|hold|ruka|ruki|ruke|account\s*statement|settle|settlement)\b/i;
const inFlight = new Set();
const flightKey = (chatId, item) => String(chatId) + '|' + String(item).toLowerCase().trim();

// THE PAUSE ITSELF.
//
// interrupt() throws a signal LangGraph catches: the graph stops here, the
// state is checkpointed, and invoke() returns an __interrupt__ instead of a
// reply. The caller tells the customer a specialist is looking.
//
// When the thread is resumed with the specialist's words, execution re-enters
// and interrupt() RETURNS them. Nothing below this line runs until then —
// which may be hours, and may be on the other side of a deploy.
function waitForSpecialist(key, escalationId, what, tellCustomer) {
  const fromSpecialist = interrupt({
    kind: 'ask_a_person',
    escalationId,
    item: what,
    holding: true,
    // What the customer is told while this waits — written by the MODEL, in
    // their language, when it called this tool. The model is not running
    // once paused, so the line travels here and the caller sends it. Empty
    // only if the model left it out; the caller has a plain line for that.
    // Long enough to carry the answer for every other part in the message
    // (29 Sep: four photos, one unknown part, and the other answers were lost
    // behind a bare "senior se confirm karke batata hoon").
    tellCustomer: String(tellCustomer || '').trim().slice(0, 1500) || null,
  });

  inFlight.delete(key);

  const answer =
    typeof fromSpecialist === 'string' ? fromSpecialist : (fromSpecialist && fromSpecialist.answer) || '';
  if (!answer) {
    return JSON.stringify({
      answered: false,
      why: 'nothing came back from the specialist',
      note: 'apologise briefly and say the team will follow up',
    });
  }

  return JSON.stringify({
    answered: true,
    // HIS WORDS, NOT A REPLY. They are for you to understand, not to forward
    // — he writes to a colleague, not to a customer, and often answers with a
    // bare part number or "haan hai, 2 din".
    specialistSaid: answer,
    note:
      'Turn this into a proper reply to the customer, in THEIR language. ' +
      'If it names a part number, call check_stock_and_price on it before quoting anything — his answer tells you WHICH part, the portal tells you the price and stock. ' +
      'Never repeat a price he typed; never repeat his message word for word.',
  });
}

// A customer asking to have a discount SET or CHANGED, or a new customer
// account OPENED. Asking what discount they get is not this: my_discounts
// answers that.
const WANTS_DISCOUNT = /\b(discount|disc|chhoot|chhut|chut|chuut|scheme)\b[^.?\n]{0,40}\b(set|create|chahiye|chaiye|de\s?do|dedo|do|kar\s?do|kardo|karo|badha\w*|increase|more|zyada|jyada|change|laga\w*|add|bana\w*|lagwa\w*|milega|mil sakta|kar sakta|karne)\b|\b(set|create|badha\w*|increase|change|laga\w*|add|bana\w*)\b[^.?\n]{0,25}\b(discount|chhoot|chhut|scheme)\b/i;
const WANTS_ACCOUNT = /\b(new|naya|nayi|naye)\s+(customer|account|khata|party|dealer)\b|\b(account|khata|registration|register|customer)\b[^.?\n]{0,30}\b(open|create|khol\w*|bana\w*|kar\s?do|karo|register|add)\b|\b(open|create|register)\b[^.?\n]{0,20}\b(account|customer)\b/i;
function customerOnlyRefusal(text) {
  const s = String(text || '');
  if (WANTS_DISCOUNT.test(s)) {
    return { kind: 'discount_by_sales_team', say: 'Discounts are set by our sales team, not on this chat. Tell them that in a line, in their language, and offer to help with parts or an order. Do not say anyone will call or confirm.' };
  }
  if (WANTS_ACCOUNT.test(s)) {
    return { kind: 'account_by_sales_team', say: 'Not a question for a person. Their OWN account: open it with account_form "start". An account for someone else: our sales team opens it (or that person messages from their own number) — say so in a line.' };
  }
  return null;
}

const askAPerson = tool(
  async ({ item, qty, reason, options, whatYouTried, webCandidates, tellCustomer }, config) => {
    const asList = await require('./workflows').customerListFirst(config);
    if (asList) return asList;
    const ctx = contextFrom(config);
    const bot = (config && config.configurable && config.configurable.bot) || null;
    if (!bot) return JSON.stringify({ asked: false, why: 'no way to reach a person from here' });

    const what = String(item || '').trim();
    if (!what) return JSON.stringify({ asked: false, why: 'nothing to ask about' });

    // NOT FOR CUSTOMERS (founder, 28 Sep): setting a discount and opening a
    // new customer account are done by our sales team. A customer asking for
    // either is told so - not passed to a person, who would only have to say
    // the same. (Every caller of this tool is a customer: staff never reach
    // the agent, bots/customerBot.isOperator.)
    const salesOnly = customerOnlyRefusal(what);
    if (salesOnly) return JSON.stringify({ asked: false, refused: salesOnly.kind, tellCustomer: salesOnly.say });

    // THE SPECIALIST TAKES PARTS QUESTIONS ONLY (founder, 6 Oct: "prateek sir
    // only get technical question through bot ... bot response customer with
    // itself"). Business, account, a complaint, chit-chat: answered here.
    if (reason === 'business_question') {
      // AN ACCOUNTS QUESTION GOES TO THE ACCOUNTS TEAM (founder, 6 Oct: "if
      // any thing related to accounts team send anurag") — payment, a held
      // order, ledger, balance, bill, credit note, cheque.
      if (ACCOUNTS_RE.test(what) && bot.toAccounts) {
        const sent = await bot.toAccounts({ chatId: ctx.chatId, phone: ctx.phone, name: (ctx.customer && ctx.customer.name) || null }, what, String(whatYouTried || '').trim() || null).catch(() => null);
        if (sent && sent.sent) {
          return JSON.stringify({
            asked: true,
            sentTo: 'our accounts team (' + sent.names.join(', ') + ')',
            note: 'Tell them, warmly and in a line, that our accounts team has their question and will get back to them. Never promise a time, and never answer the money question yourself.',
          });
        }
      }
      return JSON.stringify({
        asked: false,
        refused: 'not_technical',
        note:
          'Our specialist takes parts questions only — nothing was sent. Answer it yourself from answer_business_question / answer_general_chat and what you know, warmly and briefly. ' +
          'If it truly needs our team (closing or deleting an account, a complaint, a payment dispute, a rate negotiation), say their sales representative will contact them about it — never promise a time, and never say it is done.',
      });
    }

    const key = flightKey(ctx.chatId, what);
    // A re-run of this node. The specialist has already been asked; all that
    // is wanted now is his answer.
    if (inFlight.has(key)) return waitForSpecialist(key, null, what);

    // THE EXPERT IS THE LAST STEP (founder, 3 Oct: "it should ask the expert in
    // the end of process if the bot is not able to find the part ... bot
    // should use the escalation as the last process if the user is not
    // satisfy with the result"). A PART question reaches him only after the
    // bot's own search (find_part / identify_part_from_photo) found nothing,
    // or found something the customer has since said is not theirs. Business
    // questions and voice notes are not part searches and go as before.
    // THEY HAVE JUST BEEN SHOWN THE PARTS (founder, 7 Nov; live, Anik Sir: "200 ltr drum motul" — the near parts went
    // to Prateek Sir as options and Anik Sir got only "Prateek Sir ko bhej diya"). The card the bot sent a moment ago
    // with stock and MRP is theirs to answer first; a person is asked once they say none of it is the part.
    {
      const shown = require('../../core/partOptions').get(ctx.chatId);
      let answeredSince = false;
      try {
        answeredSince = require('../../core/conversation')
          .turns(ctx.chatId)
          .some((t) => (t.role === 'customer' || t.role === 'admin') && (t.at || 0) > (shown ? shown.at : 0) + 2000);
      } catch (_) {
        answeredSince = false;
      }
      if (shown && Date.now() - shown.at < 10 * 60 * 1000 && !answeredSince) {
        store.log('agent', `${ctx.chatId}: ask_a_person held back — the parts were just sent to them with stock and MRP`);
        return JSON.stringify({ asked: false, refused: 'options_shown', why: 'They have JUST been sent the closest parts, with stock and MRP, by the bot. Nothing more to say: reply exactly (no reply). Wait for their answer; a person is asked only if they say none of it is the part.' });
      }
    }
    let hunted = null;
    // SEVERAL PARTS FIT AND THE BOT CANNOT TELL WHICH (founder, 12 Oct: "if
    // bot not sure about which part is correct and want to give option then
    // this option goes to prateek sir to choose ... then give reply to
    // agent/customer"). The options go to him as buttons, not to the
    // customer; his pick comes back here. The options are the model's, or
    // what the last search offered when it left them out.
    let choices = [];
    if (reason === 'ambiguous') {
      const h = require('../../core/partHunt').last(ctx.chatId);
      const given = (options || []).filter((o) => o && o.partNo);
      // The search's options for these words come first, so every chat asking
      // the same thing puts the same choices to him (30 Oct).
      const found = require('../../core/partHunt').optionsFor(ctx.chatId, what);
      choices = (found.length >= 2 ? found : given.length ? given : (h && h.status === 'options' && h.candidates) || []).map((o) => ({ partNo: String(o.partNo).trim(), name: o.name || null }));
      choices = choices.filter((o, i) => o.partNo && choices.findIndex((x) => x.partNo === o.partNo) === i).slice(0, 10);
      if (choices.length < 2) {
        return JSON.stringify({ asked: false, refused: 'no_options', why: 'Give the parts you could not choose between in "options" (two or more) — or, with one part, check it with check_stock_and_price.' });
      }
      hunted = h;
    } else if (reason === 'not_in_catalogue' || reason === 'no_part_number') {
      const gate = require('../../core/partHunt').mayEscalate(ctx.chatId);
      if (!gate.ok) {
        store.log('agent', `${ctx.chatId}: ask_a_person held back — ${gate.why.slice(0, 90)}`);
        return JSON.stringify({ asked: false, refused: 'search_first', why: gate.why });
      }
      hunted = gate.hunt;
    }

    // WHAT HE NEEDS TO SEE.
    //
    // A bare "customer wants a cabin filter" makes him do the work the bot
    // already did. Telling him where it has been — that the catalogue has
    // nothing, that the web suggests two numbers the portal does not carry —
    // turns a question into a confirmation, which is seconds instead of
    // minutes.
    // What the bot's own search did goes with the question, in its own words,
    // even when the model leaves it out — rounds, and what the customer
    // turned down.
    const huntLine = hunted && reason !== 'ambiguous'
      ? [
          (hunted.rounds || []).map((r) => `R${r.round} ${r.source}: ${r.confidence}`).join(', '),
          hunted.candidates && hunted.candidates.length ? 'customer said these are not theirs: ' + hunted.candidates.map((c) => c.partNo).join(', ') : '',
        ]
          .filter(Boolean)
          .join(' — ')
      : '';
    const tried = [String(whatYouTried || '').trim(), huntLine ? 'Bot searched: ' + huntLine : ''].filter(Boolean).join('\n');
    const leads = [...new Set([...(webCandidates || []), ...((hunted && hunted.webCandidates) || [])].filter(Boolean))].slice(0, 4);
    const context =
      [
        tried ? 'Already tried: ' + tried : '',
        leads.length ? 'Web suggests (unconfirmed, portal does not carry them): ' + leads.join(', ') : '',
      ]
        .filter(Boolean)
        .join('\n') || null;

    let created = null;
    try {
      created = await escalation.create(bot, {
        chatId: ctx.chatId,
        customerPhone: ctx.phone,
        customerName: (ctx.customer && ctx.customer.name) || null,
        item: what,
        qty: Number(qty) || 1,
        kind: 'order',
        // WHAT KIND OF QUESTION THIS IS decides what the customer hears if
        // the specialist is slow. A part question that times out asks them
        // for the exact part number, which is helpful. The same line after
        // "do you deliver to Gurgaon?" is the bot losing the thread — seen
        // exactly that, live: an English delivery question answered five
        // minutes later with "Exact part number bhej dijiye".
        //
        // NOT_A_PART is on escalation's no-fallback list, so a business
        // question waits quietly instead.
        reason:
          reason === 'business_question'
            ? 'NOT_A_PART'
            : reason === 'ambiguous'
              ? 'AMBIGUOUS'
              : reason === 'voice_note'
              ? 'VOICE'
              : reason === 'no_part_number'
                ? 'NO_PART_NUMBER'
                : 'NOT_IN_CATALOGUE',
        // THE PHOTO BEING TALKED ABOUT goes with the question (agent/incoming
        // holds it). A recording goes too: core/escalation picks the held clip
        // up itself (core/voiceNote).
        photo: require('../incoming').heldPhoto(ctx.chatId) || undefined,
        context,
        ...(choices.length ? { options: choices } : {}),
        // Marks this as the agent's question, so that when the answer lands
        // core/escalation hands it back to THIS paused conversation instead
        // of replying to the customer itself. Without it the customer would
        // get two answers: escalation's, and then the agent's.
        agentThread: ctx.chatId,
      });
    } catch (e) {
      store.log('agent', 'escalation failed: ' + String((e && e.message) || e).slice(0, 90));
      return JSON.stringify({ asked: false, why: 'could not reach a person' });
    }

    // NOBODY NEEDED TO BE DISTURBED.
    //
    // create() checks what has been learned before it asks anyone, and when
    // it already knows the answer it hands it back rather than sending it —
    // this conversation belongs to the agent, and two voices answering the
    // same customer is the thing the whole handover exists to prevent.
    //
    // So these are not "already answered"; they are the answer, and the model
    // still has to write the reply.
    if (created && created.knownAlready && created.partNo) {
      return JSON.stringify({
        asked: false,
        answered: true,
        partNo: created.partNo,
        note:
          'Nobody had to be asked — we already knew this part. Call check_stock_and_price on it and answer the customer normally.',
      });
    }
    if (created && created.fromNote) {
      return JSON.stringify({
        asked: false,
        answered: true,
        // What a person said about this before, approved and reusable.
        weSaidBefore: created.answerText || (created.note && created.note.answer) || '',
        note: 'This was answered before. Say the same thing, in the customer\'s language. Do not add to it.',
      });
    }
    // A send that failed outright: create() has already told the customer
    // something itself, and there is nothing to wait for.
    if (created === null) {
      return JSON.stringify({
        asked: false,
        alreadyAnswered: true,
        note: 'the customer has already been dealt with — say nothing more',
      });
    }

    // create() returns the id as a bare NUMBER when it opened a new question,
    // and { alreadyOpen } when it folded into one already open. Reading `.id`
    // off the number gave undefined, so every paused question logged "#?" and
    // could not be tied to the escalation it was waiting on.
    const escalationId = typeof created === 'number' ? created : created.alreadyOpen || null;
    inFlight.add(key);
    return waitForSpecialist(key, escalationId, what, tellCustomer);
  },
  {
    name: 'ask_a_person',
    description:
      'Hand this question to the specialist at the shop (Prateek Sir) and WAIT for his answer. The customer is told a specialist is reviewing it, and this conversation pauses — possibly for hours — until he replies. ' +
      'WHEN SEVERAL PARTS FIT, the customer chooses from them first (founder, 15 Oct: back to the rule before 12 Oct); only when they say none is theirs, or cannot tell, use reason "ambiguous" with those parts in "options" and he picks. ' +
      'This is the LAST step. For a PART it is refused until find_part (or identify_part_from_photo for a photo) has searched — and then only if that found nothing, or the customer has said what it found is not theirs. For a business question, use it when answer_business_question found nothing approved. ' +
      'Tell it what you already tried, so he is confirming rather than starting from scratch. ' +
      'Write the customer\'s message yourself in tellCustomer — it is sent the moment this pauses, because you are not running while it waits, so it is ALL they get until he answers. ' +
      'When the same message asked for other parts too, check those FIRST (check_stock_and_price) and put their answer in tellCustomer: every part, in stock or not, then the one you are asking about, named — never only a holding line. Never guess at the part you are asking about.',
    schema: z.object({
      item: z.string().describe('what the customer asked for, in their own words — this is what the specialist will read. Several items not found in one message: ALL of them here, in one question (e.g. "Mahindra Ultra 6L, 7L; Gulf X10 7L") — it pauses the chat, so a second question is never sent'),
      qty: z.number().int().optional().describe('how many they want, if they said'),
      reason: z
        .enum(['ambiguous', 'not_in_catalogue', 'no_part_number', 'business_question', 'voice_note'])
        .describe(
          '"ambiguous" when two or more parts fit and you cannot tell which (give them in options); "not_in_catalogue" when nothing matched anywhere; "no_part_number" when you know the part but not its number; ' +
            '"business_question" when it is not about a part at all — delivery, payment, timings, returns, GST',
        ),
      options: z
        .array(z.object({ partNo: z.string(), name: z.string().optional() }))
        .optional()
        .describe('with reason "ambiguous": the parts that fit, as the search gave them (part number + name) — he taps the right one'),
      whatYouTried: z
        .string()
        .optional()
        .describe('one short line on where you have already looked, e.g. "not in our catalogue, portal search found only Fortuner blades"'),
      webCandidates: z
        .array(z.string())
        .optional()
        .describe('part numbers the web suggested that the portal did not recognise — worth him seeing'),
      tellCustomer: z
        .string()
        .optional()
        .describe(
          'ALWAYS give this: what the customer gets NOW, in THEIR language and your own voice. If they asked for other parts in the same message, it is your full answer for those (each part: in stock / not in stock and when, with the price the tools gave) followed by the part you are checking, BY NAME and number — e.g. "…aur 29938434 (TVS rear brake shoe) note kar liya hai ji — confirm karke batata hoon." For a single part, one short line naming it. Never say where you looked or that it was not found (no "portal / catalogue / website pe nahi mila") — it is noted, and being confirmed. No promise of a time, no guess at that part, no price for it.',
        ),
    }),
  },
);

module.exports = { askAPerson };
