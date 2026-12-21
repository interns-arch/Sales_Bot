'use strict';
// A salesman ordering FOR a customer.
//
// Sir, 11 Sep: a salesman writes "Kalra Motors ka SO bana do". The bot finds
// the customer by name, asks the salesman WHICH customer, takes the parts,
// shows the draft SO to check, punches it on "haan", and then asks once more
// before Confirm SO — the step that starts allocation.
//
// How it talks: like a colleague, not a form. No "Reply *haan*", no "Number
// bhejiye", no capitals. "Sahi hai?" is a question anyone answers with haan /
// ok / yes / hn, and a numbered list is answered with a number without being
// told to. Every one of those answers is understood.
//
// Facts from the live portal (11 Sep) that shape this file:
//   * The portal's name search matches anywhere inside a name: "Anuj" also
//     brings back "Tanuj R". Here every word typed must START a word of the
//     name, so "Anuj" finds anuj / Anuj / ANUJ GOSAIN and never Tanuj.
//   * That search answers in 0.2 s. The full customer list took 77-80 s every
//     time, far past the portal client's 20 s limit, so it is not used.
//   * A customer's account id IS the buyer id an SO is punched for (M/S Maan
//     Motors: 345 by name, 345 by mobile).
//   * The search gives no home branch, and the branch decides which warehouse
//     stock is checked and allocated from. See enrich() below.
//   * Company SIMs are saved as customer phones — 9217030422 is Agent Hajra
//     AND customer M/S Maan Motors; the helper's 9999492550 is Fixit Auto. So
//     the salesman's own number must never decide who the order is for. Only
//     the customer picked here does.
//
// Who may: the sales team list (SALES_TEAM_NUMBERS) and admins. Anyone else
// writing "X ka order" is a customer talking about their own order.
const config = require('../config');
const store = require('../store');
const lookup = require('./customerLookup');
const chatState = require('./chatState');

const CHOOSE_TTL_MS = 15 * 60 * 1000; // picking a customer, answering Confirm SO
const ACTIVE_TTL_MS = 2 * 60 * 60 * 1000; // ordering for one customer
const MAX_CANDIDATES = 5;

function isSalesPerson(phone) {
  const p = store.normPhone(phone);
  if (!p) return false;
  return (config.salesTeamNumbers || []).includes(p) || (config.adminNumbers || []).includes(p);
}

// ---------------------------------------------------------------- reading the request
//
// "Kalra Motors ka SO bana do"          "Anuj ka SO: 16510M65L10 2"
// "Maan Motors ka order punch kar do"   "order for Kalra Motors: 16510M65L10 2"
// "Kalra ke liye 16510M65L10 2"
// with the parts, if any, after the trigger or on the lines below.
const PART_LIKE = /\b(?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{5,}\b/;
const ORDER_WORD = String.raw`(?:order|orders|so|s\.o\.?|sale\s*order|sales\s*order)`;
const RE_KA = new RegExp(String.raw`^([^\n]{2,60}?)\s+(?:ka|ki|ke)\s+(?:(?:ye|yeh|this|wo|woh|wala|wali)\s+)?` + ORDER_WORD + String.raw`\b([\s\S]*)$`, 'i');
// "punch this order for Kalra Motors and give me order id", "place order for
// Maan Motors: 16510M65L10 2". The verb comes first in English; 13 Sep this
// read as nothing at all and went to the helper as an unknown part.
const RE_VERB_FOR = new RegExp(
  String.raw`^(?:please\s+|pls\s+)?(?:punch|place|create|book|make|put|laga|lagao|bana|banao)\s+(?:(?:this|that|the|an?|my|ye|yeh)\s+)?` +
    ORDER_WORD +
    String.raw`\s+(?:for|of)\s+([^\n:,]{2,60}?)(?:\s+(?:and|aur)\b[^\n:]*)?\s*(?:[:,]([\s\S]*))?$`,
  'i',
);
const RE_FOR = new RegExp(
  String.raw`^` + ORDER_WORD + String.raw`\s+(?:for|of)\s+([^\n:,]{2,60}?)\s*(?:[:,]([\s\S]*))?$`,
  'i',
);
const RE_KE_LIYE = /^([^\n]{2,60}?)\s+ke\s+liye\b([\s\S]*)$/i;
// "order karna hai National trading company", "mujhe order karna hai Kalra
// Motors" — the verb first, the customer after (8 Oct, live, Mukesh Bhagat:
// this read as nothing, no customer was picked, and his photo of parts was
// answered as his own enquiry). Weak: only a real customer counts.
const RE_ORDER_KARNA = /^(?:(?:mujhe|mujhko|muje|mujha|hame|hume|humein|hamein)\s+)?(?:order|so)\s+(?:karna|krna|lagana|lgana|punch\s+karna|banana|bnana|dena)\s+(?:hai|h|ha|he|hain)\s+(?:for\s+|ka\s+)?([^\n:,]{2,60}?)\s*(?:[:,\n]([\s\S]*))?$/i;
// "punch this order", "ye order punch kr do", "punch this order and give me
// order id" - an order with no customer named in it.
const PUNCH_THIS =
  /^\s*(?:please\s+|pls\s+)?(?:(?:punch|place|book|laga|lga|lagao|bana|bna|banao)\s+(?:(?:this|that|the|ye|yeh|is|wo)\s+)?(?:order|so)|(?:(?:this|that|the|ye|yeh|is|wo)\s+)?(?:order|so)\s+(?:punch|place|laga|lga|bana|bna)(?:\s+(?:kr|kar|karo|kro))?(?:\s+(?:do|de|dijiye))?)(?:\s+(?:and|aur)\b[^\n]*)?[\s.!]*$/i;
// "Kalra ka order kab aayega" asks about an order; it does not place one.
const STATUS = /\b(kab|status|kahan|kaha|aaya|aayega|aya|dispatch|deliver|delivery|track|pahuncha|bheja|gaya)\b/i;
const LEAD =
  /^\s*[:,-]?\s*(?:karna\s*(?:hai|h|ha|he)|krna\s*(?:hai|h|ha)|punch\s*kar\s*do|punch\s*karo|punch|bana\s*do|banao|bana|laga\s*do|lagao|daal\s*do|dalo|kar\s*do|karo|please|pls|plz|bhai|sir|ji)?\s*[:,-]?\s*/i;

function cleanItems(rest) {
  let s = String(rest || '');
  for (let i = 0; i < 4; i++) {
    const n = s.replace(LEAD, '');
    if (n === s) break;
    s = n;
  }
  s = s.trim();
  return s || null;
}

function cleanName(name) {
  return String(name || '')
    .replace(/^\s*m\s*[/.]\s*s\.?\s*/i, '')
    .replace(/\s+(?:bhai|sir|ji|wale|wala)\s*$/i, '')
    .replace(/[\s.:,-]+$/, '')
    .trim();
}

// text -> { customer, items, weak } or null. `weak` is "X ke liye": it only
// counts when X turns out to be a customer ("Swift ke liye brake pad" is a car).
function parseOrderFor(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (STATUS.test(t.split('\n')[0])) return null;
  let m;
  let name;
  let rest;
  let weak = false;
  if ((m = t.match(RE_KA))) [, name, rest] = m;
  else if ((m = t.match(RE_FOR))) [, name, rest] = m;
  else if ((m = t.match(RE_VERB_FOR))) [, name, rest] = m;
  else if ((m = t.match(RE_KE_LIYE))) {
    [, name, rest] = m;
    weak = true;
  } else if ((m = t.match(RE_ORDER_KARNA))) {
    [, name, rest] = m;
    // "order karna hai brake pad" names a part, not a customer.
    weak = /\b(pad|pads|filter|plate|shocker|absorber|bumper|lamp|light|clutch|brake|oil|belt|bearing|mirror|glass|wiper|horn|bulb|kit|assy|arm|coil|part|parts|tyre|battery|mat|cover|seat)\b/i.test(name);
  } else return null;
  name = cleanName(name);
  if (name.length < 2 || PART_LIKE.test(name)) return null;
  return { customer: name, items: cleanItems(rest), weak };
}

// ---------------------------------------------------------------- finding the customer
function words(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/\bm\s*[/.]\s*s\b\.?/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(' ')
    .filter(Boolean);
}

// Every word typed must START a word of the name. Tried on the live list of
// 7,492 customers (11 Sep): "Anuj" -> anuj, Anuj, ANUJ GOSAIN, Anuj Kumar
// Ph-3 and not Tanuj; "Kalra" -> Kalra Motors, Kalra Car Decor.
// A typed word that STARTS a word of the name - or, 6 letters or more, is the
// name's words run together: "autospare" is "Auto Spare" (30 Sep, live,
// Shubham Maurya: "Lucky autospare" found nobody for Lucky Auto Spare Parts).
function wordHit(w, n) {
  if (n.some((x) => x.startsWith(w))) return true;
  return w.length >= 6 && n.join('').includes(w);
}
function match(query, rows) {
  const q = words(query);
  if (!q.length) return [];
  const out = [];
  for (const r of rows) {
    const n = words(r.name);
    if (!n.length) continue;
    // A WORD THAT IS THE PLACE OR THE AGENT, not the name (search repair,
    // 9 Oct): "Chaudhary Motors Loni", "Kalra Motors Gurgaon", "Anuj Ronak
    // wala" — the account's address, city, state or agent carries it. At least
    // one word must still be the name's.
    const nameHits = q.filter((w) => wordHit(w, n));
    if (!nameHits.length) continue;
    if (nameHits.length < q.length) {
      let agent = null;
      try {
        agent = require('./agentMap').forAccount(r.id);
      } catch (_) {
        agent = null;
      }
      const place = words([r.address, r.city, r.city_name, r.state_name, r.group_name, agent && agent.agent].filter(Boolean).join(' '));
      if (!place.length || !q.every((w) => wordHit(w, n) || wordHit(w, place))) continue;
    }
    const exact = q.every((w) => n.includes(w));
    const whole = n.join(' ') === q.join(' ');
    out.push({ r, score: (whole ? 1000 : 0) + (exact ? 100 : 0) - (n.length - q.length) - (q.length - nameHits.length) * 5 });
  }
  return out.sort((a, b) => b.score - a.score).map((x) => x.r);
}

// The portal finds names CONTAINING the phrase — a superset, "Anuj" with
// "Tanuj R" in it — and match() keeps only the right ones. The whole phrase
// is asked first because it is the most specific; if the portal knows no name
// containing it (words in another order, a missing "M/S"), the first word.
// ARCHIVED AND INACTIVE ACCOUNTS ARE NOT OFFERED (founder, 8 Oct: "hide
// archived accounts"). The portal's search returns them, unmarked, beside the
// live account of the same shop, and an order punched on one is refused
// (core/agentMap.listed). -> { keep, hidden }
function activeOnly(rows) {
  const agentMap = require('./agentMap');
  const keep = [];
  const hidden = [];
  for (const r of rows || []) (agentMap.listed(r && r.id) === false ? hidden : keep).push(r);
  if (hidden.length) store.log('sales', `not offered (archived / inactive on the portal): ${hidden.map((r) => r.id + ' ' + r.name).join(', ').slice(0, 200)}`);
  return { keep, hidden };
}

async function findCustomers(query) {
  const phrase = String(query || '').trim();
  const q = words(phrase);
  if (!q.length) return { total: 0, top: [] };
  const portal = require('../integrations/dealerPortal');
  // Both at once: a name the portal does not have costs a 4 s wait each
  // (see ACCOUNT_SEARCH_MS), so asking them one after the other doubled it.
  const [full, firstWord] = await Promise.all([
    portal.searchAccounts(phrase),
    q.length > 1 ? portal.searchAccounts(q[0]) : Promise.resolve([]),
  ]);
  const rows = full.length ? full : firstWord;
  const { keep: all, hidden } = activeOnly(match(phrase, rows));
  // Found, but only archived: that is the answer, not a reason to guess.
  if (all.length || hidden.length) return { total: all.length, top: all.slice(0, MAX_CANDIDATES), hidden };
  // NOTHING BY THAT SPELLING: the names that are CLOSE, every caller alike
  // (9 Oct, live, Rajeev: "Gurukripa automobiles" and "Guru kripa automobiles"
  // found nobody — the portal has "Guru Kirpa Automobiles"). Several close
  // ones come back as the list to pick from.
  const near = await findCustomersFuzzy(phrase, firstWord.concat(full));
  return { ...near, hidden: hidden.concat(near.hidden || []) };
}

// THE CUSTOMER BY PHONE OR GST NUMBER (founder, 25 Sep): "first he needs
// the customer's phone number or GST number, so the bot, the portal and Odoo
// know who the order is for and where to ship it". A name finds several
// Anujs; a number finds one account.
//
// "9812345678", "+91 98123 45678", "customer 9812345678", "gst 07ABCDE1234F1Z5"
// -> { phone } | { gst } | null. Only when the message IS that — a part
// number with digits in it is not a phone number.
const GSTIN_IN = /^(?:gst(?:in)?(?:\s*(?:no|number))?\s*[:\-]?\s*)?([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z])$/i;
// ...and the same number followed by only "this customer's": "9122781913. Is
// customer ke liye", "9122781913 ke liye", "9122781913 for this customer"
// (28 Sep, live: that was answered "Theek hai sir" and the customer dropped).
const PHONE_TAIL = String.raw`(?:[\s.,:\-]*(?:for\s+)?(?:(?:is|iss|es|this|us|ye|yeh)\s+)?(?:customer|cust|party|client)?\s*(?:ke\s+liye|ke\s+lie|ke\s+liya|for)?)?[\s.!]*`;
const PHONE_IN = new RegExp(
  String.raw`^(?:(?:customer|cust|party|mobile|mob|phone|number|no)\.?\s*(?:no\.?|number)?\s*[:\-]?\s*)?(?:\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5})` + PHONE_TAIL + '$',
  'i',
);
// MOBILE NUMBER ONLY (founder, 26 Sep): "make customer search using only
// mobile no. not gst or name". Names and GSTINs are not searched; the agent
// is asked for the mobile number instead. CUSTOMER_SEARCH_BY=any brings the
// GST and name searches back.
const mobileOnly = () => String(config.customerSearchBy || 'mobile').toLowerCase() === 'mobile';
const askMobile = (t) =>
  t(
    "Send the customer's 10-digit mobile number — customers are searched by mobile number only (not by name or GST).",
    'Customer ka 10 digit mobile number bhejiye — customer sirf mobile number se search hota hai (naam ya GST se nahi).',
  );
const isGstinOnly = (text) => GSTIN_IN.test(String(text || '').trim().replace(/\s+/g, ' '));
// The customers a NAME points at — or, searching by mobile only, the ones
// for the mobile number in it; { needMobile: true } when there is none.
async function customersFor(name) {
  if (!mobileOnly()) {
    return findCustomers(name);
  }
  const k = findKeyIn(name);
  if (k && k.phone) {
    const rows = await findByKey(k);
    return { total: rows.length, top: rows.slice(0, MAX_CANDIDATES) };
  }
  return { total: 0, top: [], needMobile: true };
}

// THE ACCOUNT'S OWN ID, said as one ("account id 7980", "customer id: 7980",
// "a/c no 7980", "cust #7980") — search repair, 9 Oct. A bare number is not
// an id: it is a quantity, a pick from a list, or part of a phone number.
const ACCOUNT_ID_IN = /\b(?:account|acct|acc|a\/c|customer|cust|party)\s*(?:id|no\.?|number|#)\s*[:#-]?\s*(\d{2,7})\b/i;
function readCustomerKey(text) {
  const t = String(text || '').trim();
  const a = t.match(ACCOUNT_ID_IN);
  if (a && t.replace(ACCOUNT_ID_IN, '').replace(/[\s.,:!?-]+/g, '').length === 0) return { accountId: Number(a[1]) };
  const g = t.replace(/\s+/g, ' ').match(GSTIN_IN);
  if (g && !mobileOnly()) return { gst: g[1].toUpperCase() };
  const p = t.match(PHONE_IN);
  if (p) return { phone: '91' + p[1].replace(/\D/g, '') };
  return null;
}

// The portal accounts for that phone or GSTIN. For a GSTIN the portal has no
// search, so the GST register gives the firm's name, the name search finds
// the candidates, and only the one carrying this GSTIN is kept.
async function findByKey(key) {
  const portal = require('../integrations/dealerPortal');
  if (key.accountId) {
    const a = await portal.account(key.accountId).catch(() => null);
    return a && a.id ? activeOnly([a]).keep : [];
  }
  if (key.phone) {
    // The portal's customer_mobile filter reads the `mobile` column, which
    // accounts the bot opened leave empty (the number is in `phone`) — live,
    // 25 Sep, MIYA JI MOTORS was not found by it. The lookup every customer
    // message already uses finds them; the mobile search adds any others.
    const rows = [];
    const c = await portal.lookupCustomer(key.phone).catch(() => null);
    if (c && c.found && c.buyerId) {
      const raw = c.raw || {};
      rows.push({
        id: c.buyerId,
        name: c.name,
        gst_no: c.gstNo || raw.gst_no || null,
        phone: key.phone,
        address: raw.address || null,
        state_name: raw.state_name || null,
        home_branch_dealer_id: c.branchId || raw.home_branch_dealer_id || null,
      });
    }
    for (const r of await portal.searchAccountsByMobile(key.phone).catch(() => [])) {
      if (!rows.some((x) => Number(x.id) === Number(r.id))) rows.push(r);
    }
    return activeOnly(rows).keep;
  }
  if (key.gst) {
    const firm = await require('../integrations/gst').lookup(key.gst).catch(() => null);
    const names = [firm && firm.name, firm && firm.tradeName, firm && firm.legalName].filter(Boolean);
    for (const n of names) {
      const found = await findCustomers(n).catch(() => ({ top: [] }));
      const rows = (found.top || []).filter((r) => String(r.gst_no || '').toUpperCase() === key.gst);
      if (rows.length) return rows;
      // A first word alone brings back more; the GSTIN still decides.
      const wide = await portal.searchAccounts(String(n).split(/\s+/)[0]).catch(() => []);
      const hit = activeOnly(wide.filter((r) => String(r.gst_no || '').toUpperCase() === key.gst)).keep;
      if (hit.length) return hit;
    }
    return [];
  }
  return [];
}

// "Customer ka order punch karna hai" names nobody: "customer" is the word
// for the person, not their name. 25 Sep, live: it was searched as a name and
// listed "BIKE OIL CUSTOMER", "Walk In Customer"… — so a generic word asks
// whose order it is instead.
const GENERIC_NAME = /^(?:(?:ek|kisi|koi|new|naya|nayi|another|dusre|doosre|is|us|mere|mera|apne)\s+)?(?:customer|customers|cust|party|client|dealer|shop|dukaan|dukan|garage|account)(?:\s+(?:ka|ke|ki|ko|ne))?$/i;
const isGenericName = (name) => GENERIC_NAME.test(String(name || '').trim());

// A reply that can only be a customer's name: a few words, letters, no part
// number, no question, not a yes/no.
function looksLikeName(text) {
  const s = String(text || '').trim();
  if (s.length < 3 || s.length > 60 || s.split(/\s+/).length > 6) return false;
  if (PART_LIKE.test(s) || /\d{3,}/.test(s) || /\?/.test(s)) return false;
  if (/^(haan|han|ha|yes|ok|okay|nahi|nhi|no|na|cancel|rehne do|thik|theek|done)\b/i.test(s)) return false;
  if (/\b(kya|kitna|kitne|kaise|kab|kahan|rate|price|stock|order|discount|detail|check)\b/i.test(s)) return false;
  return /[a-z]/i.test(s);
}

// ASKING ABOUT A CUSTOMER: "customer ki detail", "check customer 9654078241",
// "is GST ka account", "customer ka due kitna hai", "mere number pe koi
// account hai". Answered with the customer card — due balance included.
const INFO_RE = /\b(customer|party|client|account|khata|gst|gstin)\b[\s\S]{0,40}\b(detail|details|info|information|jankari|jaankari|check|search|dhundh\w*|find|kaun|hai\s*kya|due|balance|baaki|baki|outstanding)\b|\b(detail|details|info|check|search|find|dhundh\w*|due|balance)\b[\s\S]{0,30}\b(customer|party|client|account|gst|gstin)\b|\b(mere|mera|my)\s+(number|no\.?)\b[\s\S]{0,30}\b(account|khata)\b|\b(gst|gstin|number|no\.?)\b[\s\S]{0,40}\b(ka|ki|ke|kiska|kaun|whose)\b[\s\S]{0,20}\b(account|customer|party|khata)\b/i;
// A phone number or GSTIN anywhere in a sentence.
function findKeyIn(text) {
  const s = String(text || '');
  const a = s.match(ACCOUNT_ID_IN);
  if (a) return { accountId: Number(a[1]) };
  const g = s.toUpperCase().match(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/);
  if (g && !mobileOnly()) return { gst: g[0] };
  const p = s.replace(/[\s-]/g, ' ').match(/(?:\+?91\s?)?\b([6-9]\d{9})\b/) || s.replace(/[\s-]/g, '').match(/(?:\+?91)?([6-9]\d{9})/);
  return p ? { phone: '91' + p[1] } : null;
}

// SEARCHING A CUSTOMER BY NAME / SHOP NAME (founder, 25 Sep): "search Vinod
// automobiles", "customer Kalra Motors", "shop name Miya ji motors", "Kalra
// Motors ki detail", "Kalra Motors ka due kitna hai". -> the name, or null.
const SEARCH_LEAD = /^(?:please\s+|pls\s+)?(?:search|find|dhundh\w*|dhoondh\w*|dhundo|check|lookup|look\s+up|show)\s+(?:(?:the|a|this)\s+)?(?:(?:customer|party|shop|dukan|dukaan|dealer|account|client)\s*)?(?:name\s*)?[:\-]?\s*(.+)$/i;
const TYPE_LEAD = /^(?:customer|party|shop|dukan|dukaan|dealer|client|firm)\s*(?:name|ka\s+naam|ka\s+name)?\s*[:\-]?\s*(.+)$/i;
const NAME_THEN = /^(.+?)\s+(?:ki|ka|ke)\s+(?:detail|details|info|information|jankari|jaankari|account|profile|due|balance|baaki|baki|outstanding)\b[\s\S]*$/i;
function nameAsked(text) {
  const t = String(text || '').trim().replace(/[?.!]+$/, '');
  const m = t.match(SEARCH_LEAD) || t.match(TYPE_LEAD) || t.match(NAME_THEN);
  if (!m) return null;
  const name = m[1].replace(/\b(ki|ka|ke|details?|info|please|pls|bhejo|batao|dikhao|chahiye)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  if (!name || isGenericName(name) || findKeyIn(name) || PART_LIKE.test(name) || name.length < 3) return null;
  // "show cart", "check stock", "search order status" are not names.
  if (/\b(order|orders|cart|stock|rate|price|mrp|list|report|ledger|discount|bill|bills|invoice|status|part|parts|payment|dispatch|challan)\b/i.test(name)) return null;
  // ...nor "check balance", "check due" (30 Sep, live, Shubham Maurya: "No
  // customer or shop called balance").
  if (/^(?:balance|bal|due|dues|baaki|baki|bakaya|outstanding|pending|credit|limit|credit\s+limit|khata|khaata|hisab|hisaab)$/i.test(name) || LEDGER_RE.test(name)) return null;
  return name;
}

// A customer found by name, shown to the agent: one -> the card; several ->
// the list, and picking one shows its card; none exactly -> the near misses
// ("kalara" -> Kalra Motors). `quiet`: say nothing when there is no match
// (a bare name that might be something else).
async function showByName(m, name, reply, t, { quiet = false } = {}) {
  if (mobileOnly()) return quiet ? false : reply(askMobile(t));
  let found;
  let hidden = [];
  try {
    found = await findCustomers(name);
    hidden = found.hidden || [];
  } catch (e) {
    store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 140));
    if (quiet) return false;
    return reply(t("I can't open the customer list right now - try again in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein phir bhejiye?'));
  }
  if (!found.total) {
    if (quiet) return false;
    // Only archived / inactive accounts by that name: said so, not "not found".
    if (hidden.length) {
      const ids = [...new Set(hidden.map((r) => r.id))].slice(0, 4).join(', ');
      return reply(
        t(
          `"${name}" is on the portal only as an archived / inactive account (ID ${ids}) — an order cannot be punched on it. Get it made active on the portal, or send the customer's mobile number.`,
          `"${name}" portal pe sirf archived / inactive account hai (ID ${ids}) — is pe order punch nahi hoga. Portal pe active karwaiye, ya customer ka mobile number bhejiye.`,
        ),
      );
    }
    return reply(
      t(
        'No customer or shop called "' + name + '". Try their phone number or GST number, or another part of the name.',
        '"' + name + '" naam se koi customer / shop nahi mila. Phone number ya GST number bhejiye, ya naam ka dusra hissa.',
      ),
    );
  }
  store.log('sales', m.from + ' searched the customer "' + name + '": ' + found.total + ' match(es)');
  if (found.top.length === 1) {
    start(m.chatId, found.top, null);
    return cardAndAsk(m, found.top[0], reply, t);
  }
  start(m.chatId, found.top, null, 'card');
  const listed = found.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
  const more = found.total > found.top.length ? t('\n...and more - send more of the name.', '\n...aur bhi hain - naam thoda aur bataiye.') : '';
  return reply(t('Which one? Send the number.\n', 'Kaunsa wala? Number bhejiye.\n') + listed + more);
}
// A bare name counts only when every word IS a word of a customer's name —
// "Kalra Motors" yes, "swift headlight" (a part) no.
async function bareName(text) {
  if (mobileOnly()) return null;
  const tt = String(text || '').trim();
  if (!looksLikeName(tt) || tt.split(/\s+/).length < 2) return null;
  const found = await findCustomers(tt).catch(() => ({ top: [] }));
  const q = words(tt);
  // Every word the name's own, or - 4 letters or more - the start of one, or
  // its words run together: "Kalra motor" is Kalra Motors (30 Sep, live,
  // Shubham Maurya: "Sorry, didn't get that" three times).
  const hit = (w, n) => n.includes(w) || (w.length >= 4 && wordHit(w, n));
  const exact = (found.top || []).filter((r) => q.every((w) => hit(w, words(r.name))));
  return exact.length ? tt : null;
}

// PARTS SENT BEFORE THE CUSTOMER. A salesman sends the parts and is asked
// whose order it is; the parts are kept here (as the lines he would have
// typed) and become that customer's draft the moment he answers.
const heldItems = chatState.slot('salesOrder.heldItems'); // chatId -> { text, at }
const HELD_TTL_MS = 60 * 60 * 1000;
function holdItems(chatId, lines) {
  const add = (lines || [])
    .map((l) => ((l.partNo || l.item) ? (l.partNo || l.item) + ' ' + (Number(l.qty) || 1) : null))
    .filter(Boolean);
  if (!add.length) return;
  const was = heldItems.get(chatId);
  const keep = was && Date.now() - was.at < HELD_TTL_MS ? String(was.text).split('\n').filter(Boolean) : [];
  const parts = new Map(keep.map((x) => [x.split(' ')[0].toUpperCase(), x]));
  for (const x of add) parts.set(x.split(' ')[0].toUpperCase(), x);
  heldItems.set(chatId, { text: [...parts.values()].join('\n'), at: Date.now() });
}
function takeItems(chatId) {
  const h = heldItems.get(chatId);
  heldItems.delete(chatId);
  return h && Date.now() - h.at < HELD_TTL_MS ? h.text : null;
}
function heldCount(chatId) {
  const h = heldItems.get(chatId);
  return h && Date.now() - h.at < HELD_TTL_MS ? String(h.text).split('\n').filter(Boolean).length : 0;
}

// Enough to tell two "Anuj"s apart: where they are, and whose customer.
// "M/S Maan Motors (Babarpur, Haryana · agent Seema)".
function place(row) {
  const parts = String(row.address || '')
    .split(',')
    .map((p) => p.replace(/\(IN\)/i, '').trim())
    .filter((p) => p && p.length > 2 && !/^[0-9 ]+$/.test(p));
  const pl = parts.slice(-2).join(', ');
  return pl || String(row.state_name || '').replace(/\(IN\)/i, '').trim();
}
function agentOf(row) {
  // The portal's Agent column first (founder, 6 Nov; core/agentMap loginAgent).
  const byLogin = require('./agentMap').loginAgent(row && row.achead2name);
  if (byLogin) return byLogin.agent;
  const m = String(row.group_name || '').match(/Agent\s*([A-Za-z .]+?)\s*-/i);
  return m ? m[1].trim() : '';
}
function label(row) {
  const extra = [place(row), agentOf(row) ? 'agent ' + agentOf(row) : ''].filter(Boolean).join(' · ');
  return extra ? row.name + ' (' + extra + ')' : row.name;
}

// COLLECTION DAYS, not credit days (founder, 30 Sep: "in customer creation
// change credit day with collection days"). The portal's credit_days is 1 for
// every bot account - one invoice on credit at a time - so "1 day(s)" after
// the limit told nobody anything; the days a bill may stay unpaid are the
// collection days, on the account's credit control. Kept an hour.
const collectionCache = new Map(); // accountId -> { at, days }

// Does the customer read this chat? A Whapi group that is one customer's (core/groupCustomer), not one of ours.
function customerReads(chatId) {
  if (!chatId || !/@whapi$|^wag-/.test(String(chatId))) return false;
  try {
    const gc = require('./groupCustomer');
    return Boolean(gc.get(chatId)) && !gc.isInternal(chatId);
  } catch (_) {
    return false;
  }
}

// The account as its owner may read it: who it is, nothing of ours.
function publicCard(full) {
  const dash = (v) => (v === null || v === undefined || String(v).trim() === '' ? '—' : String(v).trim());
  return [`*${dash(full && full.name)}*`, 'GST: ' + dash(full && full.gst_no), 'Phone: ' + dash(full && (full.phone || full.mobile)), 'Location: ' + dash(place(full || {}))].join('\n');
}

async function collectionDaysOf(accountId, row) {
  if (row && row.collection_days != null && row.collection_days !== '') return Number(row.collection_days);
  const id = String(accountId == null ? '' : accountId).replace(/\D/g, '');
  if (!id) return null;
  const hit = collectionCache.get(id);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.days;
  const cc = await require('../integrations/dealerPortal')
    .creditControl(id)
    .catch(() => null);
  const v = cc && (cc.collection_days != null ? cc.collection_days : cc.collectionDays);
  const days = v != null && v !== '' && Number(v) > 0 ? Number(v) : null;
  // Only an answer is kept: a portal that did not answer is asked again.
  if (days) collectionCache.set(id, { at: Date.now(), days });
  return days;
}
const creditLine = (money, limit, days, sep = ' · ') => `${money(limit)}${days ? `${sep}collection ${days} day${days === 1 ? '' : 's'}` : ''}`;

// EVERYTHING ABOUT ONE CUSTOMER, for the agent to check before acting on
// the account (founder, 25 Sep: "show complete detail about the customer to
// agent and after that agent say yes"). The portal's account row carries the
// credit terms and balance; a row that came from the phone lookup is filled
// in from the name search. The discounts are the ones that apply today.
// CREDIT TERMS ARE FOR ADMINS (founder, 4 Nov: credit limit, credit days and
// collection days not to the customer or the agent, anywhere). viewer = who reads it.
//
// IN A CUSTOMER'S OWN GROUP THE CUSTOMER READS IT (founder, 7 Dec, "Fix 8"; live, Technic Automobiles, 4 Dec 14:10:
// our person's "Rate galat hai" started a discount setup, and the group read "Agent: Accounts Team", "⚠️ Credit
// control: BLOCKED", "Overdue payment pending"). chatId: where it goes. A Whapi group that is a customer's gets only
// who the account is — no agent, credit control, due or discount.
async function customerCard(row, t, { viewer = null, chatId = null } = {}) {
  const admin = Boolean(viewer) && (config.adminNumbers || []).includes(store.normPhone(viewer));
  const portal = require('../integrations/dealerPortal');
  let full = row;
  if (row && row.credit_limit === undefined && row.name) {
    const rows = await portal.searchAccounts(row.name).catch(() => []);
    full = { ...row, ...(rows.find((r) => Number(r.id) === Number(row.id)) || {}) };
  }
  if (customerReads(chatId)) return publicCard(full);
  const money = (v) => (v === null || v === undefined || v === '' ? null : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
  const discounts = await portal.activeDiscounts(full.id).catch(() => []);
  // The warehouse their orders go from (founder, 28 Oct: "add customer home branch").
  const branch = await portal.homeBranchOf(full.id, full.name).catch(() => null);
  // Cheques given and not yet in Odoo count as paid (core/cheques).
  const pos = await require('./cheques')
    .positionOf(full.id)
    .catch(() => null);
  const left = pos && pos.cheques.length ? pos.afterCheques : full.balance;
  // WHETHER IT HOLDS AN ORDER IS THE PORTAL'S CALL (founder, 13 Oct: "if
  // customer pdc is clear then why bot say due balance. bot check due balance
  // from dealer portal" — Anil Auto Spare Part: ₹9,670.70 invoiced, not yet
  // dispatched, credit control clear, and the card said "settle before a new
  // order"). The portal's credit control says allowed or blocked, and why;
  // an amount owed is only "to settle" when it blocks.
  const cc = await portal.creditControl(full.id).catch(() => null);
  // THE CUSTOMER CARD AN AGENT GETS, EVERY LINE EVERY TIME (founder, 15 Oct:
  // "send the full details of customer always its mandatory and dont send
  // account id or dealer id … name gst phone number location agent name
  // credit limits and day due balance discount"; contact under the phone,
  // the credit control under the collection days, "Discount: none", and
  // "Credit control: ✅ clear" when nothing holds it). A value the portal does
  // not have is "—"; no ids.
  const dash = (v) => (v === null || v === undefined || String(v).trim() === '' ? '—' : String(v).trim());
  const location = (() => {
    const bits = [full.address, full.state_name]
      .filter(Boolean)
      .join(', ')
      .replace(/\s*\(IN\)/g, '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const seen = new Set();
    return bits.filter((b) => (seen.has(b.toLowerCase()) ? false : seen.add(b.toLowerCase()))).join(', ');
  })();
  let agentName = agentOf(full);
  if (!agentName) agentName = ((await require('./customerAgent').agentFor(full.id, full.name).catch(() => null)) || {}).name || '';
  const collection = admin ? await collectionDaysOf(full.id, full) : null;
  const creditDays = full.credit_days != null ? full.credit_days : cc && cc.credit_days != null ? cc.credit_days : null;
  const ccLines = (() => {
    if (!cc) return [t('Credit control: could not be checked just now', 'Credit control: abhi check nahi ho paya')];
    if (cc.allowed === false && !cc.bypassed) {
      const why = require('./creditBlock').explain(cc, { terms: admin });
      const rows = why.length ? why.map((w) => '• ' + w) : ['• ' + (cc.block_reasons || []).join(', ')];
      const cheques = pos && pos.cheques.length ? require('./cheques').chequeLines(pos, t) : [];
      return [t('⚠️ Credit control: BLOCKED — a new order will be refused until it is cleared', '⚠️ Credit control: BLOCKED — naya order portal nahi lega jab tak clear na ho'), ...rows, ...cheques];
    }
    // The portal judged an order of Rs 0 here: an advance-only account passes
    // that, and any real order is refused (core/creditBlock).
    const block = require('./creditBlock');
    if (block.advanceOnly(cc) && !(Number(cc.unused_advance_amount) > 0))
      return [
        block.noAgent(cc)
          ? t('⚠️ Credit control: ADVANCE-ONLY — no sales agent is mapped on the portal, so a new order will be refused. The Super Admin maps the agent, or the order is paid in advance.', '⚠️ Credit control: ADVANCE-ONLY — portal pe koi sales agent mapped nahi hai, isliye naya order portal nahi lega. Super Admin agent map kare, ya order ka advance aaye.')
          : t('⚠️ Credit control: ADVANCE-ONLY — a new order needs advance payment first.', '⚠️ Credit control: ADVANCE-ONLY — naye order ke liye pehle advance chahiye.'),
      ];
    if (block.advanceOnly(cc))
      return [t(`⚠️ Credit control: ADVANCE-ONLY — only orders up to the unused advance of Rs.${cc.unused_advance_amount} go through.`, `⚠️ Credit control: ADVANCE-ONLY — sirf Rs.${cc.unused_advance_amount} ke unused advance tak ka order jayega.`)];
    // THE SAME RULE AS THE ORDER HOLD (founder, 9 Dec, live, CARIGARI
    // AUTOMOBILE: the card said "✅ clear", the punch held the order — a
    // Rs.9,005 bill 37 days past its 1 credit day). The portal allows it; the
    // bot's hold (payments.creditRoom, credit days) does not, so the card says
    // what the punch will do. Amounts and terms only to admins.
    const holdDays = (() => {
      if (!config.payments.creditRoom) return null;
      const overdue = Number(cc.uncovered_overdue_amount) || 0;
      const tol = cc.balance_tolerance != null && cc.balance_tolerance !== '' ? Number(cc.balance_tolerance) : 10;
      // nothing owed: the punch never asks (it holds only when money is due)
      const owedNow = left != null ? Number(left) : Number(cc.net_receivable_amount) || 0;
      if (!(owedNow >= 1)) return null;
      if (!(Number(cc.credit_limit) > 0)) return 'no limit';
      if (!(Number(cc.credit_days) > 0)) return 'no days';
      if (overdue > tol || cc.credit_days_blocked === true) return { overdue, bills: (cc.overdue_invoices || []).length };
      return null;
    })();
    if (holdDays && typeof holdDays === 'object')
      return [
        admin
          ? t(`⚠️ Credit control: HOLD — ${money(holdDays.overdue)} overdue past the credit days (${holdDays.bills} bill(s)); a new order waits for payment`, `⚠️ Credit control: HOLD — ${money(holdDays.overdue)} credit days se upar overdue (${holdDays.bills} bill); naya order payment ke baad jayega`)
          : t('⚠️ Credit control: HOLD — a bill is past its credit days; a new order waits for payment', '⚠️ Credit control: HOLD — ek bill credit days se upar hai; naya order payment ke baad jayega'),
      ];
    if (holdDays)
      return [t('⚠️ Credit control: HOLD — no credit on this account; a new order goes once the balance is paid', '⚠️ Credit control: HOLD — is account pe credit nahi hai; balance clear hone par naya order jayega')];
    return ['Credit control: ✅ clear'];
  })();
  const dueLine = (() => {
    const owed = left != null ? Number(left) : cc ? Number(cc.net_receivable_amount) || 0 : null;
    if (owed == null || !Number.isFinite(owed)) return 'Due balance: —';
    if (!(owed >= 1)) return 'Due balance: nil';
    const notes = [];
    if (pos && pos.cheques.length) notes.push(t(`cheque ${money(pos.chequeAmount)} counted`, `cheque ${money(pos.chequeAmount)} gina gaya`));
    const notDispatched = cc ? Number(cc.undispatched_invoiced_amount) || 0 : 0;
    if (notDispatched >= 1) notes.push(t(`${money(notDispatched)} invoiced, not dispatched yet`, `${money(notDispatched)} bill bana, abhi dispatch nahi`));
    return `Due balance: ${money(owed)}` + (notes.length ? ' (' + notes.join('; ') + ')' : '');
  })();
  const lines = [
    `*${full.name}*`,
    'GST: ' + dash(full.gst_no),
    'Phone: ' + dash(full.phone || full.mobile),
    'Contact: ' + dash(full.person),
    'Location: ' + dash(location),
    'Home branch: ' + dash(branch && branch.name),
    'Agent: ' + dash(agentName),
    ...(admin ? ['Credit limit: ' + dash(full.credit_limit != null ? money(full.credit_limit) : null), `Credit days: ${dash(creditDays)} · Collection days: ${dash(collection)}`] : []),
    ...ccLines,
    // The due only to an admin, or to agents when DUE_TO_AGENTS=on (core/dueShare; founder, 28 Nov).
    (admin ? require('./dueShare').toAdmins() : require('./dueShare').toAgents()) ? dueLine : null,
    'Discount: ' + (discounts.length ? discounts.map((d) => `${d.on} ${d.percent}%${d.validTill ? ' (till ' + d.validTill + ')' : ''}`).join('; ') : 'none'),
  ];
  return lines.filter(Boolean).join('\n');
}

// THE SAME CUSTOMER IN A FEW LINES, for whoever approves something for them
// without having picked them (founder, 30 Sep: Prateek Sir, told of Arun Sir's
// decision on a discount, "give him short brief about the customer"). In
// English; whatever the portal cannot say is left out, never guessed.
async function customerBrief(row) {
  const portal = require('../integrations/dealerPortal');
  if (!row || !row.id) return null;
  let full = row;
  if (row.credit_limit === undefined && row.name) {
    const rows = await portal.searchAccounts(row.name).catch(() => []);
    full = { ...row, ...(rows.find((r) => Number(r.id) === Number(row.id)) || {}) };
  }
  const money = (v) => '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 });
  const discounts = await portal.activeDiscounts(full.id).catch(() => []);
  const pos = await require('./cheques')
    .positionOf(full.id)
    .catch(() => null);
  const left = pos && pos.cheques.length ? pos.afterCheques : full.balance;
  const lines = [
    [full.phone || full.mobile ? 'Phone ' + (full.phone || full.mobile) : null, full.gst_no ? 'GSTIN ' + full.gst_no : null].filter(Boolean).join(' · ') || null,
    [place(full), agentOf(full) ? 'agent ' + agentOf(full) : null].filter(Boolean).join(' · ') || null,
    [
      full.credit_limit != null && full.credit_limit !== '' ? 'Credit ' + creditLine(money, full.credit_limit, await collectionDaysOf(full.id, full), ' / ') : null,
      // The due only with DUE_TO_ADMINS=on (core/dueShare; founder, 30 Nov).
      left != null && left !== '' && require('./dueShare').toAdmins() ? (Number(left) >= 1 ? 'Due ' + money(left) : 'No dues') : null,
    ]
      .filter(Boolean)
      .join(' · ') || null,
    'Discounts now: ' + (discounts.length ? discounts.map((d) => `${d.on} ${d.percent}%`).join('; ') : 'none'),
  ];
  return lines.filter(Boolean).join('\n');
}

// The same shape customers.resolve() returns, so the order and confirm paths
// cannot tell a picked customer from one found by phone.
function ctxFor(row) {
  return {
    found: true,
    buyerId: row.id,
    branchId: row.home_branch_dealer || row.home_branch_dealer_id || null,
    name: row.name,
    gstNo: row.gst_no || null,
    canAnalyze: true,
    canConfirm: true,
    onBehalf: true,
    raw: row,
  };
}

// Which warehouse serves this customer. The portal's own record is the truth,
// so look the customer up by their phone — and trust the answer ONLY if it is
// the SAME account: company SIMs are saved on other customers, and a phone
// that belongs to someone else would move the order to their branch.
//
// Otherwise the company rule: Rajasthan -> Mansarovar, everyone else ->
// Bijwasan (the one the Data Entry automation uses). On 11 Sep the phone
// lookup came back as the same account 11 times out of 11, and the rule
// agreed with the portal 10 times out of 11 — the eleventh, S R Motors, sits
// on branch 8638. That is why the rule is the fallback and not the method.
async function enrich(ctx, row) {
  const phone = String(row.mobile || row.phone || '')
    .replace(/[^0-9]/g, '')
    .slice(-10);
  if (phone.length === 10) {
    try {
      const lk = await require('../integrations/dealerPortal').lookupCustomer(phone);
      if (lk && lk.found && lk.buyerId === row.id) {
        Object.assign(ctx, {
          branchId: lk.branchId || ctx.branchId,
          canAnalyze: lk.canAnalyze !== false,
          canConfirm: lk.canConfirm !== false,
          odooSynced: lk.odooSynced,
          branchFrom: 'portal',
        });
      } else if (lk && lk.found) {
        store.log('sales', 'phone of ' + row.name + ' belongs to ' + lk.name + ' (buyer ' + lk.buyerId + ') - not used');
      }
    } catch (e) {
      store.log('sales', 'branch lookup failed for ' + row.name + ': ' + String((e && e.message) || e).slice(0, 100));
    }
  }
  if (!ctx.branchFrom) {
    if (ctx.branchId) ctx.branchFrom = 'record';
    else {
      // THE PORTAL'S BRANCH MAPPING BEFORE THE RULE (founder, 8 Dec: "if servan has home branch mansorver then why bot
      // punch order on delhi branch?"): Shravan Enterprises has no phone, so the lookup above never ran, and the rule
      // put a Gurgaon customer on Bijwasan; the portal's mapping says Mansarovar (ORD-2460, SO 5113).
      try {
        const hb = await require('../integrations/dealerPortal').homeBranchOf(row.id, row.name);
        if (hb && hb.id) Object.assign(ctx, { branchId: hb.id, branchFrom: 'mapping' });
      } catch (e) {
        store.log('sales', 'branch mapping not read for ' + row.name + ': ' + String((e && e.message) || e).slice(0, 100));
      }
    }
  }
  if (!ctx.branchFrom) {
    const { branchFor } = require('./dataEntryRequests');
    ctx.branchId = branchFor({ state: row.state_name || '', city: '', address: row.address || '' });
    ctx.branchFrom = 'rule';
  }
  store.log('sales', 'branch for ' + ctx.name + ': ' + ctx.branchId + ' (' + ctx.branchFrom + ')');
  return ctx;
}

// ---------------------------------------------------------------- about a named customer
//
// "kalra motor give me pending", "Kalara mortor discount", "16510M65L10 10 pcs
// for kalra motors, detailed analysis". Whatever is left after the part
// number, the quantity and the asking words is the customer's name, and it
// only counts if the portal actually has an account by that name - so an
// ordinary message from a salesman is never hijacked.
// The words that ask for the FULL analysis. Founder, 13 Sep: only when asked
// - "analyse", "analysis", "detail". A customer's name next to a part is
// otherwise an availability question like any other.
const ANALYSIS_WORD = /\b(analy[sz]e|analy[sz]is|analyses|details?|detailed)\b/i;

const ABOUT_INTENT = [
  ['credit', /\b(credit\s*notes?|cn)\b/i],
  ['ledger', /\b(pending|dues?|balance|outstanding|ledger|ledgar|ladger|ladgar|leger|legar|lejer|lezer|legder|ledgr|khata|khaata|hisaab|hisab|baki|baaki|bakaya|payment)\b/i],
  ['discount', /\b(discount|disc)\b/i],
  ['status', /\b(status|kab\s*aayega|kahan\s*hai|where\s*is)\b/i],
];
const ABOUT_FILLER = /^(give|me|my|the|a|an|for|of|to|please|pls|sir|ji|detailed|detail|details|analysis|analyze|analyse|check|send|bhejo|batao|bata|do|dena|kya|hai|ka|ki|ke|ko|pcs|pc|pieces|piece|nos|no|pise|qty|x|and|aur|stock|mrp|rate|price|discount|disc|pending|dues|due|balance|outstanding|ledger|ledgar|ladger|ladgar|leger|legar|lejer|lezer|legder|ledgr|khaata|khata|hisaab|hisab|baki|baaki|bakaya|payment|credit|notes|note|cn|order|orders|status|where|is|kahan|kab|aayega|this|that|tell|show|what|how|much|about|customer|party|wala|wale|as|well|also|all|full|complete|everything|part|parts|item|items|iska|iske|iski|isko|same|bhi|sab|saari|sari|poori|puri|info|information|breakdown|i|need|needs|want|required|require|chahiye|chaiye|karo|kro|krdo|kardo|dijiye|plz|asap|urgent|jaldi)$/i;

function parseAbout(text) {
  const line = String(text || '').trim();
  if (!line || line.length > 140 || line.indexOf('\n') >= 0) return null;
  const partish = require('./partish');
  // A digits-only part number (2630002752) is a part here too; nameFrom drops
  // it from the name either way.
  const part = partish.partNumber(line) || (line.match(/(?:^|\s)(\d{7,13})(?=\s|$)/) || [])[1] || null;
  // Several part numbers on one line are not a question about one of them;
  // a list for a customer goes one part per line (parseAboutMany).
  if (part && line.split(/[\s,;]+/).filter((w) => partish.isPartNumber(w)).length > 1) return null;
  let intent = part && ANALYSIS_WORD.test(line) ? 'analysis' : null;
  if (!intent) for (const [name, re] of ABOUT_INTENT) if (re.test(line)) { intent = name; break; }
  if (!intent) return null;

  let rest = partish.joined(line);
  if (part) rest = rest.split(/\s+/).filter((w) => partish.partNumber(w) === null).join(' ');
  // "(HARYANA, Haryana)" is where they are, not part of the name - it is how
  // our own list tells two Anujs apart, and the desk types it back.
  const placeM = rest.match(/\(([^)]*)\)/);
  const place = placeM ? placeM[1].trim() : null;
  if (placeM) rest = rest.replace(placeM[0], ' ');
  const qm = rest.match(/(?:^|\s)(\d{1,4})\s*(?:pcs?|pieces?|nos?|pise|qty)?(?=\s|$)/i);
  const qty = qm ? parseInt(qm[1], 10) : 1;
  // Only a number standing on its own is a quantity. "Ph-3" is part of
  // "Anuj Kumar Ph-3" and was cut to "Ph-" (13 Sep, live).
  const name = rest
    .replace(/(^|\s)\d+\s*(pcs?|pieces?|nos?|pise|qty)?(?=\s|$)/gi, ' ')
    .replace(/[^A-Za-z0-9&./\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[.,!?;:]+$/, ''))
    .filter((w) => w.length >= 2 && !ABOUT_FILLER.test(w))
    .join(' ')
    .trim();
  const asked = {
    intent,
    part: part ? String(part).toUpperCase() : null,
    qty: qty > 0 && qty <= 9999 ? qty : 1,
    // "all details", "detailed analysis": the whole picture, not one figure
    full: /\b(details?|detailed|analysis|analy[sz]e|all|full|complete)\b/i.test(line),
    place,
  };
  // No name at all: "give me discount as well for this part. all details."
  // That is about the customer just discussed - handle() decides whether
  // there is one. Only for the words that ask ABOUT a customer; a bare
  // "16510M65L10 5" is still an ordinary order line.
  if (!name) return ABOUT_INTENT.some(([, re]) => re.test(line)) ? { customer: null, ...asked } : null;
  if (name.length < 3 || partish.isVehicle(name)) return null;
  return { customer: name, ...asked };
}

// The customer's name out of whatever is left once the parts are taken out:
// asking words dropped, "(place)" kept aside, a number standing alone
// dropped ("Ph-3" stays).
function nameFrom(rest) {
  let s = String(rest || '');
  const placeM = s.match(/\(([^)]*)\)/);
  const place = placeM ? placeM[1].trim() : null;
  if (placeM) s = s.replace(placeM[0], ' ');
  const name = s
    .replace(/(^|\s)\d+\s*(pcs?|pieces?|nos?|pise|qty)?(?=\s|$)/gi, ' ')
    .replace(/[^A-Za-z0-9&./\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/[.,!?;:]+$/, ''))
    .filter((w) => w.length >= 2 && !ABOUT_FILLER.test(w))
    .join(' ')
    .trim();
  return { name, place };
}

// The parts in a message, one per LINE (founder, 13 Sep: "not comma only new
// line"): each line that starts with a part number - hyphenated kind too -
// is a part with its quantity; a leading "1." from a copied list is skipped.
// Everything else comes back as `rest`.
function itemsAndRest(text) {
  const partish = require('./partish');
  const { groupedPart } = require('./availability');
  const items = [];
  const rest = [];
  for (const raw of String(text || '').split(/\n/)) {
    const piece = raw.trim().replace(/^\d{1,2}[.)]\s+/, '');
    if (!piece) continue;
    const m = piece.match(/^(\S+)(?:\s*[-x×*:=]?\s*(\d{1,4})\s*(?:pcs?|pieces?|nos?|pise|p|qty)?\.?)?(?:\s+(.*))?$/i);
    const head = m ? m[1] : '';
    // Digits only (2630002752) counts when a quantity comes with it - that is
    // what makes the line a part and not a phone number.
    const part = partish.isPartNumber(head) ? partish.joined(head) : groupedPart(head) || (/^\d{7,13}$/.test(head) && m[2] ? head : null);
    if (!part) {
      rest.push(piece);
      continue;
    }
    items.push({ part: String(part).toUpperCase(), qty: m[2] ? parseInt(m[2], 10) : 1, qtyGiven: Boolean(m[2]) });
    if (m[3]) rest.push(m[3]);
  }
  return { items, rest };
}

// "Detail analysis for kalra motors": the analysis word and a customer's name,
// and no part in it - the parts were in the message before (13 Sep, live: this
// was handed to the helper as "not a parts question"). Discount, pending and
// the rest stay parseAbout's.
function parseAnalysisAsk(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 120 || t.indexOf('\n') >= 0 || !ANALYSIS_WORD.test(t)) return null;
  const partish = require('./partish');
  const { groupedPart } = require('./availability');
  if (t.split(/\s+/).some((w) => partish.isPartNumber(w) || groupedPart(w) || /^\d{7,13}$/.test(w))) return null;
  if (ABOUT_INTENT.some(([, re]) => re.test(t))) return null;
  const { name, place } = nameFrom(t);
  if (!name || name.length < 3 || partish.isVehicle(name)) return null;
  return { customer: name, place };
}

// The parts an analysis without part numbers is about: the message it was
// swiped onto, else the latest message in this chat, within the hour, that
// had parts in it.
function recentItems(chatId, contextId) {
  const row = chatState.slot('quotable').get(chatId);
  const msgs = (row && row.items) || [];
  if (contextId) {
    const qi = msgs.findIndex((x) => x.id === contextId);
    const q = qi >= 0 ? msgs[qi] : null;
    const got = q ? itemsAndRest(q.text).items : [];
    // Our own reply names the parts but often not how many ("16510M65L10 -
    // available"); the customer's message it answered has the quantities.
    if (got.length && q.dir === 'us' && got.every((g) => !g.qtyGiven)) {
      const key = (v) => String(v).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const want = new Set(got.map((g) => key(g.part)));
      for (let i = qi - 1; i >= 0; i--) {
        if (msgs[i].dir !== 'customer') continue;
        const theirs = itemsAndRest(msgs[i].text).items;
        if (theirs.length && theirs.some((x) => want.has(key(x.part)))) return theirs;
      }
    }
    if (got.length) return got;
  }
  for (let i = msgs.length - 1; i >= 0; i--) {
    const x = msgs[i];
    if (x.dir !== 'customer' || !x.at || Date.now() - x.at > 60 * 60 * 1000) continue;
    const got = itemsAndRest(x.text).items;
    if (got.length) return got;
  }
  return [];
}

// Several parts for one customer: "26300-02752 40 pcs\n16510m65L10 100
// pcs\nkalra motors analysis", "16510M65L10 10, 13780M76SA0 5 for kalra
// motors". Founder, 13 Sep: "Kai parts ek saath chahiye ... bna do" - the
// portal chat answered a list in one table, the bot one part a message.
// Each line or comma piece that STARTS with a part number is a part; what
// else is written is the name and the asking words. Two parts at least -
// one part is parseAbout's.
function parseAboutMany(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 1500) return null;
  const partish = require('./partish');
  const { groupedPart } = require('./availability');
  const { items, rest } = itemsAndRest(t);
  if (items.length < 2) return null;
  const restText = rest.join(' ');
  // Only when the analysis is asked for; a list with a name and nothing else
  // is an availability question.
  if (!ANALYSIS_WORD.test(restText)) return null;
  const { name, place } = nameFrom(restText);
  if (!name) {
    // No name: handle() uses the customer being discussed, if any.
    return { customer: null, intent: 'analysis', items, many: true, place };
  }
  if (name.length < 3 || partish.isVehicle(name)) return null;
  return { customer: name, intent: 'analysis', items, many: true, place };
}

// A typed name one or two letters off: "Kalara mortor" for Kalra Motors,
// "Guru kripa" / "Gurukripa" for Guru Kirpa (9 Oct, live, Rajeev). The
// portal's search is a plain substring match, so it finds nothing; ask it for
// the first letters and keep the names that are close to what was typed.
// Distance counts a swapped pair of letters as one ("kripa" / "kirpa").
function editDistance(a, b) {
  a = String(a || '').toLowerCase();
  b = String(b || '').toLowerCase();
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}
// Words every second shop has: they say nothing about WHICH shop, and a typed
// "automobile" must not have to match "Auto".
const GENERIC_NAME_WORDS = new Set('auto autos automobile automobiles automotive motor motors parts part spare spares store stores traders trader trading enterprise enterprises agency agencies and co company pvt ltd private limited the services service garage car cars accessories workshop sales centre center india new'.split(' '));
// How far apart two words may be: none on a short word, one up to 5 letters,
// two up to 10, three beyond.
const allowed = (len) => (len <= 3 ? 0 : len <= 5 ? 1 : len <= 10 ? 2 : 3);
// ...a misspelt one too: "mortor" is "motors".
const isGenericWord = (x) =>
  GENERIC_NAME_WORDS.has(x) || (x.length >= 5 && [...GENERIC_NAME_WORDS].some((g) => g.length >= 5 && g[0] === x[0] && editDistance(x, g) <= 2));
const coreWords = (s) => {
  const w = words(s);
  const core = w.filter((x) => !isGenericWord(x));
  return core.length ? core : w;
};
async function findCustomersFuzzy(phrase, seen0 = []) {
  const typed = coreWords(phrase).filter((w) => w.length >= 3);
  if (!typed.length) return { total: 0, top: [] };
  const portal = require('../integrations/dealerPortal');
  const first = typed[0];
  const queries = [];
  // A short name is asked whole: "Max" of "Max automobiles" (4 Nov, live, Mukesh Bhagat).
  const ask = (q) => { if (q && (q.length >= 4 || q === first) && !queries.includes(q)) queries.push(q); };
  // The first letters of the first word ("guru" for "gurukripa" and for
  // "guru kripa"), and the first word with one letter taken out: "kalara" ->
  // ... "kalra" -> Kalra Motors. Never a two-letter prefix.
  ask(first.slice(0, 4));
  for (let i = 0; i < first.length; i++) ask(first.slice(0, i) + first.slice(i + 1));
  // All at once, and every answer kept: the first one with rows is not the
  // right one ("alara" -> Balaram Jeppesen), the closest one is.
  const answers = await Promise.all(queries.slice(0, 10).map((v) => portal.searchAccounts(v).catch(() => [])));
  const seen = new Set();
  const rows = [];
  for (const list of [seen0 || []].concat(answers)) {
    for (const r of list) {
      if (!r || seen.has(r.id)) continue;
      seen.add(r.id);
      rows.push(r);
    }
  }
  // Close means: same first letter, and within allowed() — word by word, or
  // the words run together ("gurukripa" is "Guru Kirpa"). "anuj" is not "tanuj".
  const close = (w, n) => {
    if (!n || w[0] !== n[0]) return 99;
    const d = editDistance(w, n);
    return d <= allowed(Math.max(w.length, n.length)) ? d : 99;
  };
  const typedRun = typed.join('');
  const scored = [];
  for (const r of rows) {
    const nameWords = coreWords(r.name);
    let total = 0;
    let ok = true;
    for (const w of typed) {
      const best = Math.min(99, ...nameWords.map((n) => (n.startsWith(w) && w.length >= 3 ? 0 : close(w, n))));
      if (best >= 99) { ok = false; break; }
      total += best;
    }
    if (!ok) {
      // Run together, compared with the same number of the name's words run
      // together: "gurukripa" against "gurukirpa".
      const run = nameWords.join('');
      const head = run.slice(0, typedRun.length + 1);
      const d = Math.min(close(typedRun, run), close(typedRun, head), close(typedRun, run.slice(0, typedRun.length)));
      if (d < 99) { ok = true; total = d; }
    }
    if (!ok) continue;
    // "Kalara mortor": Kalra Motors before Kalra Car Decor — the shop words
    // typed decide between names the core word already found.
    const all = words(r.name);
    const full = words(phrase).every((w) => w.length < 3 || all.some((n) => n.startsWith(w) || close(w, n) < 99));
    scored.push({ r, total, full });
  }
  const fullOnes = scored.filter((x) => x.full);
  const pool = fullOnes.length ? fullOnes : scored;
  pool.sort((x, y) => x.total - y.total);
  const { keep, hidden } = activeOnly(pool.map((x) => x.r));
  if (keep.length) store.log('sales', `"${phrase}" matched nobody exactly; close: ${keep.slice(0, MAX_CANDIDATES).map((r) => r.name).join(', ').slice(0, 160)}`);
  return { total: keep.length, top: keep.slice(0, MAX_CANDIDATES), hidden };
}

// Who a salesman is talking ABOUT right now - kept apart from "active", which
// means he is ORDERING for them. A price question is not an order.
const discussingMap = chatState.slot('sales.discussing'); // chatId -> { ctx, at }
function discussing(chatId) {
  const d = discussingMap.get(chatId);
  if (!d) return null;
  if (Date.now() - d.at > ACTIVE_TTL_MS) {
    discussingMap.delete(chatId);
    return null;
  }
  return d.ctx;
}

// The catalogue name as a person would say it. The portal sends
// "OIL FILTER | MARUTI SUZUKI ALTO | #16510M65L10" (read live 13 Sep): the
// part number is already on the line above, and capitals in pipes read as a
// database row, not a reply.
function prettyPartName(name) {
  const parts = String(name || '')
    .split('|')
    .map((s) => s.trim())
    .filter((s) => s && !/^#/.test(s));
  if (!parts.length) return null;
  const title = (s) =>
    s.replace(/[A-Za-z][A-Za-z']*/g, (w) => (/^[A-Z0-9]{1,3}$/.test(w) && /\d/.test(w) ? w : w[0].toUpperCase() + w.slice(1).toLowerCase()));
  return parts.map(title).join(' - ');
}

// The GST INSIDE a GST-inclusive amount. The portal's rate already includes
// it: Odoo bill CT-DL-26-27/3227 (Kalra, 12 Sep) is 10 x 105 at 12% = ₹924,
// untaxed 783.05 + tax 140.95, tax "price_include". Until 13 Sep the bot
// added 18% on top and said ₹1,090.32. Returns null without a tax percent.
function gstSplit(gross, taxPercent) {
  const tp = Number(taxPercent);
  if (!gross || !tp) return null;
  const taxable = Math.round((gross / (1 + tp / 100)) * 100) / 100;
  return { taxable, gst: Math.round((gross - taxable) * 100) / 100 };
}

function inr(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '-';
}

// THE CUSTOMER'S LEDGER AS A PDF (founder, 25 Sep): every posted entry on
// their account in Odoo for the last 90 days, the opening and closing
// balance, sent as a document into the agent's chat. -> true when it went.
// THE LEDGER IS NEVER SENT (founder, 6 Nov: "from now stop sending ledger to everyone who asking for or by
// any other ways bot never show customer ledger"). Nothing is made or sent, to anyone; the code below is
// kept for the day it is asked for again.
const LEDGER_SHARED = false;
const LEDGER_NOT_SHARED = (t) => t('The ledger is not shared here.', 'Ledger yahan share nahi hota.');
// Every account answer here: a ledger asked for says first that it is not shared, then gives the balance.
async function answerFor(row, intent, t) {
  const said = await lookup.answer(row, intent, t);
  return said; // a ledger asked for is answered in core/customerLookup: one line, no figures
}
async function sendLedgerPdf(bot, m, row, t) {
  if (!LEDGER_SHARED) {
    store.log('sales', `${(m && m.from) || '?'} asked for the ledger of ${(row && row.name) || '?'} — not sent: ledgers are not shared`);
    return false;
  }
  const portal = require('../integrations/dealerPortal');
  const odoo = require('../integrations/odoo');
  let full = row;
  if (!full.odoo_partner_id && full.name) {
    const rows = await portal.searchAccounts(full.name).catch(() => []);
    full = { ...full, ...(rows.find((r) => Number(r.id) === Number(full.id)) || {}) };
  }
  if (!odoo.enabled() || !full.odoo_partner_id) {
    store.log('sales', 'no ledger PDF for ' + full.name + ': ' + (odoo.enabled() ? 'no Odoo partner' : 'Odoo not configured'));
    return false;
  }
  try {
    const st = await odoo.statement(full.odoo_partner_id);
    const buf = await require('./pdf').ledgerPdf(st, {
      name: full.name,
      phone: full.phone || full.mobile || null,
      gst: full.gst_no || null,
      address: [full.address, full.state_name].filter(Boolean).join(', ') || null,
      portalId: full.id,
    });
    const safe = String(full.name || 'customer').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    // A cheque they gave and Odoo has not posted is not in this ledger; the
    // caption says so, and what is left after it (core/cheques).
    const pos = await require('./cheques')
      .positionOf(full.id)
      .catch(() => null);
    const rs = require('./pdf').rs;
    const due =
      (st.closing >= 1 ? 'due ' + rs(st.closing) : 'nothing due') +
      (pos && pos.cheques.length
        ? t(
            `; cheque(s) ${rs(pos.chequeAmount)} received, not in this ledger yet — after them ${pos.afterCheques >= 1 ? rs(pos.afterCheques) + ' due' : 'nothing due'}`,
            `; ${rs(pos.chequeAmount)} ke cheque mil gaye, is ledger mein abhi nahi — unke baad ${pos.afterCheques >= 1 ? rs(pos.afterCheques) + ' baaki' : 'kuch baaki nahi'}`,
          )
        : '');
    await bot.transport.sendDocument(
      m.chatId,
      buf,
      'Ledger-' + safe + '-' + st.to + '.pdf',
      'application/pdf',
      t(full.name + ' — ledger ' + st.from + ' to ' + st.to + ' (' + due + ')', full.name + ' — ledger ' + st.from + ' se ' + st.to + ' (' + due + ')'),
    );
    store.log('sales', m.from + ' was sent the ledger PDF of ' + full.name + ' (' + st.lines.length + ' entries, ' + due + ')');
    return true;
  } catch (e) {
    store.log('sales', 'ledger PDF for ' + full.name + ' failed: ' + String((e && e.message) || e).slice(0, 140));
    return false;
  }
}
// With the ways it is typed on a phone (30 Sep, live, Shubham Maurya: "Ladger
// of M/S Kumar Moters" was answered "Sorry, didn't get that").
const LEDGER_WORDS = 'ledger|ledgar|ladger|ladgar|leger|legar|lejer|lezer|legder|ledgr|khata|khaata|statement|hisab|hisaab';
const LEDGER_RE = new RegExp('\\b(' + LEDGER_WORDS + '|account\\s*statement)\\b', 'i');

// THE CUSTOMER'S INVOICES AS PDFs (founder, 25 Sep). Odoo lists them; each is
// sent as the portal's own bill PDF — the file the desk downloads — found
// through the portal order carrying that invoice number (CT-DL-26-27/3234 ->
// order 44900001), else the Odoo SO number, else the invoice's ref, which on
// newer invoices IS the portal order id.
const INVOICE_RE = /\b(invoice|invoices|bill|bills)\b/i;
const INVOICE_OF = /^(.+?)\s+(?:ka|ki|ke)\s+(?:(?:latest|last|pichla|pichhla|sab|saare|all)\s+)?(?:invoice|invoices|bill|bills)\b/i;
const LEDGER_OF = new RegExp('^(.+?)\\s+(?:ka|ki|ke)\\s+(?:(?:latest|last|pichla|pichhla|poora|pura|full)\\s+)?(?:' + LEDGER_WORDS + ')\\b', 'i');
// "ledger of Arjun motors", "invoice for Kalra Motors", "Arjun ka ledger".
const DOC_FOR = new RegExp('\\b(?:' + LEDGER_WORDS + '|invoice|invoices|bill|bills)\\s+(?:of|for)\\s+(.+?)\\s*[.?!]*$', 'i');
const DOC_FILLER = /^(?:(?:please|pls|plz|sir|ji|bhai|mujhe|muje|give\s+me|send\s+me|send|share|bhejo|bhej\s+do|de\s+do|dedo|i\s+want(?:\s+to)?|i\s+need|chahiye|the)\s+)+/i;
function docNameIn(text, want) {
  const s = String(text || '').trim();
  const m1 = s.match(want === 'ledger' ? LEDGER_OF : INVOICE_OF);
  const m2 = s.match(DOC_FOR);
  const raw = (m1 && m1[1]) || (m2 && m2[1]) || (want === 'ledger' ? ledgerLeftover(s) : '');
  return raw.replace(DOC_FILLER, '').replace(/\s+(?:ka|ki|ke|bhejo|bhej\s+do|de\s+do|dedo|please|pls)\s*$/i, '').trim() || null;
}
// THE NAME BESIDE THE WORD, with no "ka" / "of" between them (29 Sep, live,
// Krishna Kumar: "Khanna Motors ⏎ Ledger" sent Gaurav Automobiles' ledger -
// the customer looked at a minute before). What is left once the ledger word
// and the filler around it are taken out is the name; nothing left, no name.
const LEDGER_LEFTOVER_FILLER = new RegExp(
  '\\b(?:' + LEDGER_WORDS + '|account\\s*statement|pdf|bhejo|bhej\\s+do|bhejna|send|share|de\\s+do|dedo|do|chahiye|chaiye|please|pls|plz|sir|ji|bhai|ka|ki|ke|of|for|the|me|my|mujhe|muje|give|want|need|i|to)\\b',
  'gi',
);
function ledgerLeftover(s) {
  const left = String(s || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(LEDGER_LEFTOVER_FILLER, ' ')
    .replace(/[^\p{L}\p{N}&.'\s-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return /\p{L}{2,}/u.test(left) ? left : '';
}

async function withOdooPartner(row) {
  if (row.odoo_partner_id || !row.name) return row;
  const rows = await require('../integrations/dealerPortal').searchAccounts(row.name).catch(() => []);
  return { ...row, ...(rows.find((r) => Number(r.id) === Number(row.id)) || {}) };
}

async function sendInvoicePdf(bot, m, row, inv, t) {
  const portal = require('../integrations/dealerPortal');
  const orders = await portal.recentOrders(row.name, { limit: 60 }).catch(() => []);
  const hit =
    orders.find((o) => String(o.invoice_no || '') === inv.name) ||
    orders.find((o) => inv.orderId && String(o.odoo_so_name || '') === String(inv.orderId)) ||
    null;
  const orderId = hit ? hit.order_id : inv.orderId;
  let pdf = null;
  if (orderId) pdf = await portal.invoicePdf(orderId).catch(() => null);
  if (!pdf) {
    store.log('sales', 'no bill PDF for ' + inv.name + ' (' + row.name + ', order ' + orderId + ')');
    return false;
  }
  const clean = (x) => String(x || '').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  const pdfLib = require('./pdf');
  await bot.transport.sendDocument(
    m.chatId,
    pdf,
    ('Invoice ' + clean(inv.name) + ' - ' + clean(row.name)).slice(0, 80) + '.pdf',
    'application/pdf',
    row.name + ' · ' + inv.name + ' · ' + (inv.date || '') + ' · ' + pdfLib.rs(inv.total) + (inv.paid ? ' · paid' : ' · pending ' + pdfLib.rs(inv.pending)),
  );
  store.log('sales', m.from + ' was sent invoice ' + inv.name + ' of ' + row.name + ' (portal order ' + orderId + ')');
  return true;
}

// The customer's latest invoices: one is sent; several are listed to pick.
async function invoicesFor(bot, m, row, reply, t) {
  const odoo = require('../integrations/odoo');
  const full = await withOdooPartner(row);
  if (!odoo.enabled() || !full.odoo_partner_id) {
    return reply(t(full.name + ' is not linked to Odoo, so their invoices cannot be read.', full.name + ' Odoo se linked nahi hai, isliye invoice nahi mil rahe.'));
  }
  let list = [];
  try {
    list = await odoo.invoices(full.odoo_partner_id, { limit: 5 });
  } catch (e) {
    store.log('sales', 'invoices of ' + full.name + ' failed: ' + String((e && e.message) || e).slice(0, 120));
    return reply(t('The invoices could not be read right now — try again in a minute.', 'Invoice abhi nahi mil rahe — ek minute mein dobara bhejiye.'));
  }
  if (!list.length) return reply(t(full.name + ' has no invoice yet.', full.name + ' ka abhi koi invoice nahi hai.'));
  if (list.length === 1) {
    await reply(t('Sending invoice ' + list[0].name + ' of ' + full.name + '…', full.name + ' ka invoice ' + list[0].name + ' bhej raha hoon…'));
    if (!(await sendInvoicePdf(bot, m, full, list[0], t))) return reply(t('The PDF of ' + list[0].name + ' is not available on the portal yet.', list[0].name + ' ka PDF portal pe abhi nahi hai.'));
    return true;
  }
  const pdfLib = require('./pdf');
  sessions.set(m.chatId, { stage: 'pickInvoice', customer: { id: full.id, name: full.name, odoo_partner_id: full.odoo_partner_id }, invoices: list, at: Date.now() });
  const NL = String.fromCharCode(10);
  const rows = list.map((v, i) => (i + 1) + '. ' + v.name + ' · ' + (v.date || '') + ' · ' + pdfLib.rs(v.total) + (v.paid ? ' · paid' : ' · pending ' + pdfLib.rs(v.pending)));
  return reply(
    t(full.name + ' — latest invoices:' + NL + rows.join(NL) + NL + NL + 'Which one? Send the number (e.g. 1 or 1,3) — or "all".', full.name + ' ke latest invoice:' + NL + rows.join(NL) + NL + NL + 'Kaunsa bhejun? Number bhejiye (jaise 1 ya 1,3) — ya "sab".'),
  );
}

// THE CUSTOMER THE DESK IS ASKING ABOUT. 28 Sep, live (7355374975): invoices
// of a customer, then "ledger" - and the bot asked for the mobile number
// again. The customer lived only in the invoice pick-list session, which the
// ledger path does not read and which is cleared the moment an invoice is
// picked. Kept here, apart from any session, so a follow-up that names nobody
// ("ledger", "invoice bhejo", "iska khata") is about the same customer.
const lookedUp = chatState.slot('sales.lookedUp'); // chatId -> { row, at }
const LOOKED_UP_TTL_MS = 30 * 60 * 1000;
function rememberLookedUp(chatId, row) {
  if (!chatId || !row || !row.name) return;
  lookedUp.set(chatId, { row: { ...row }, at: Date.now() });
}
function lastLookedUp(chatId) {
  const l = lookedUp.get(chatId);
  if (!l) return null;
  if (Date.now() - l.at > LOOKED_UP_TTL_MS) {
    lookedUp.delete(chatId);
    return null;
  }
  return l.row;
}

// THE DESK IS ORDERING FOR THIS CUSTOMER NOW (the one `choose` just made
// active): the parts that came with the request go into their draft, or the
// parts are asked for.
async function orderFor(bot, m, chosen, reply, t, lead = null) {
  const orders = require('./orders'); // loaded late, like the rest of this file: orders requires this module
  const c = chosen.customer;
  rememberLookedUp(m.chatId, { ...(c.raw || {}), id: c.buyerId, name: c.name });
  // Parts gathered before the customer was picked belong to nobody: they
  // must not ride along into this customer's SO.
  const old = orders.findDraft(m.chatId);
  let dropped = 0;
  if (old && old.lines.length && !(old.portalCustomer && old.portalCustomer.buyerId === c.buyerId)) {
    dropped = old.lines.length;
    orders.cancel(old, { switching: true });
  }
  store.log('sales', m.from + ' is ordering for ' + c.name + ' (buyer ' + c.buyerId + ')' + (dropped ? ', cleared ' + dropped + ' earlier line(s)' : ''));
  const note = dropped ? t(' (cleared the earlier ' + dropped + ' item(s))', ' (pichhle ' + dropped + ' item hata diye)') : '';
  if (chosen.items) {
    const lines = require('./ai').parseLinesBlock(chosen.items) || [];
    if (lines.length) {
      return bot.processOrderLines(m, lines, reply, (lead ? lead + '\n\n' : '') + t('Draft for ' + c.name + note + ':', c.name + ' ka draft' + note + ':'));
    }
  }
  return reply((lead ? lead + '\n\n' : '') + t('Order for ' + c.name + note + ' — send the parts.', c.name + note + ' ka order — parts bataiye.'));
}

// "order karna hai 8800556388", "8800556388 ka order punch karo", "SO bana
// do 9812345678: 16510M65L10 2" (founder, 28 Sep: "bot understand the msg and
// start taking order for that customer - not 'ok send customer no.'"). The
// number in an ORDER request is the customer: one account for it, and the
// order is theirs straight away; several, and which is asked.
const ORDER_ASK = /\b(order|orders|so|s\.o\.?|punch|sale\s*order|sales\s*order)\b/i;
// An order wanted, and nothing else in the message: no customer, no part.
const ORDER_WANT = /^\s*(?:(?:mujhe|muje|hume|humein|mereko|sir|bhai|ji)\s+)?(?:(?:ek|naya|new|a|an)\s+)?(?:order|so|s\.o\.?|sale\s*order|sales\s*order)\s+(?:(?:punch|place)\s+)?(?:karna|karni|krna|krni|lagana|lgana|banana|bnana|dalna|daalna|dena|lena)\s*(?:hai|h|he|tha)?[\s.!?]*$|^\s*(?:new|naya)\s+(?:order|so)[\s.!?]*$|^\s*(?:(?:i|we)\s+)?(?:want|wanna|need|would\s+like|have)\s+(?:to\s+)?(?:place\s+|punch\s+|make\s+|create\s+|book\s+)?(?:an?\s+|new\s+|one\s+)?(?:order|so)(?:\s+(?:please|pls|now|sir))?[\s.!?]*$|^\s*(?:please\s+)?(?:place|punch|create|make|book)\s+(?:an?\s+|new\s+)?(?:order|so)(?:\s+(?:please|pls|now))?[\s.!?]*$/i;
function orderKeyIn(text) {
  const s = String(text || '');
  if (!ORDER_ASK.test(s) || STATUS.test(s) || LEDGER_RE.test(s) || INVOICE_RE.test(s)) return null;
  return findKeyIn(s);
}
// The request with its trigger words and the customer's number taken out:
// whatever is left is parts.
function partsAfterKey(text, key) {
  let s = String(text || '');
  const digits = key && key.phone ? key.phone.slice(-10) : null;
  if (digits) s = s.replace(new RegExp('(?:\\+?91[\\s-]?)?' + digits.slice(0, 5) + '[\\s-]?' + digits.slice(5)), ' ');
  if (key && key.gst) s = s.replace(new RegExp(key.gst, 'i'), ' ');
  s = s
    .replace(/\b(order|orders|so|s\.o\.?|sale\s*order|sales\s*order|punch|karna|karni|karo|kar|kr|do|de|dena|hai|h|ka|ki|ke|liye|lie|for|this|customer|cust|party|number|no|mobile|bana|banao|laga|lagao|please|pls|sir|ji|bhai|ye|yeh|is|iska|iske|isko|of|place|create|book|make)\b\.?/gi, ' ')
    .replace(/^[\s.,:;-]+|[\s.,:;-]+$/g, '')
    .trim();
  return s || null;
}

// What an agent asked for, once the customer is known.
async function deliverFor(bot, m, row, intent, reply, t) {
  rememberLookedUp(m.chatId, row);
  if (intent === 'invoice') return invoicesFor(bot, m, row, reply, t);
  // The PDF first, and only then a word about it: "Sending the ledger…" said
  // before a PDF that then could not be made told them one was on its way.
  if (await sendLedgerPdf(bot, m, row, t)) return true;
  return reply(
    (await answerFor(row, 'ledger', t).catch(() => t('The balance could not be read right now.', 'Balance abhi nahi mil paya.'))),
  );
}

async function answerAbout(bot, m, row, about, reply, t) {
  const portal = require('../integrations/dealerPortal');
  store.log('sales', m.from + ' asked about ' + row.name + ' (' + about.intent + (about.part ? ' ' + about.part : '') + ')');
  rememberLookedUp(m.chatId, row);
  if (about.intent === 'ledger') {
    await reply((await answerFor(row, about.intent, t)));
    await sendLedgerPdf(bot, m, row, t);
    return true;
  }
  if (about.intent === 'credit' || about.intent === 'status') {
    return reply(await answerFor(row, about.intent, t));
  }
  const ctx = await enrich(ctxFor(row), row);
  discussingMap.set(m.chatId, { ctx, at: Date.now() });

  // "Kalra Motors discount" names no part, and the discount is decided per
  // part. Their latest ordered part is priced for them, live.
  let part = about.part;
  let qty = about.qty || 1;
  let fromHistory = false;
  if (!part && about.intent === 'discount') {
    try {
      const recent = await portal.recentOrders(row.name, { limit: 5 });
      const hit = recent.find((o) => (o.lines || []).length) || null;
      if (hit) { part = hit.lines[0].part_no; qty = 1; fromHistory = true; }
    } catch (e) {
      store.log('sales', 'recent orders for ' + row.name + ' failed: ' + String((e && e.message) || e).slice(0, 90));
    }
    if (!part) {
      // The part number they send next is the one asked for (13 Sep, live: a
      // bare "83401M82P11" after this got no answer at all).
      discussingMap.set(m.chatId, { ctx, at: Date.now(), awaitPart: 'discount' });
      return reply(t(
        row.name + "'s discount depends on the part - send me a part number.",
        row.name + ' ka discount part pe depend karta hai - part number bhej dijiye.',
      ));
    }
  }

  let r = null;
  try {
    const rows = await portal.commercialAnalyze([{ item: part, partNo: part, qty }], ctx);
    r = rows && rows[0];
  } catch (e) {
    store.log('sales', 'commercial-analyze for ' + row.name + ' failed: ' + String((e && e.message) || e).slice(0, 110));
  }
  if (!r) return reply(t("I can't open the price for " + row.name + ' right now.', row.name + ' ka rate abhi khul nahi raha.'));
  // The part and quantity too, so "discount bhi batao" and "punch this order"
  // in the next message mean exactly this.
  discussingMap.set(m.chatId, { ctx, at: Date.now(), part, qty });
  try { require('./focus').remember(m.chatId, [r]); } catch (_) {}

  if (about.intent === 'discount') {
    // No discount is still an answer with a price in it (13 Sep, live: "No
    // discount set for Bhagwati Motors on 83401M82P11." and nothing else).
    if (!r.discountPercent) {
      return reply(
        t('No discount for ' + row.name + ' on ' + part, row.name + ' ka ' + part + ' pe koi discount nahi') +
          (r.mrp ? '\nMRP ₹' + inr(r.mrp) + ' -> ₹' + inr(r.rate || r.mrp) + (r.taxPercent ? ' incl. ' + r.taxPercent + '% GST' : ' incl. GST') : ''),
      );
    }
    return reply(
      row.name + ' - ' + r.discountPercent + t('% discount', '% discount') +
        (fromHistory ? t(' (on ' + part + ', their last order)', ' (' + part + ' pe, pichhle order ke hisaab se)') : ' - ' + part) +
        '\nMRP ₹' + inr(r.mrp) + ' -> ₹' + inr(r.rate) + (r.taxPercent ? ' incl. ' + r.taxPercent + '% GST' : ' incl. GST'),
    );
  }

  if (r.source === 'unidentified') {
    return reply(t(part + ' is not in the catalogue.', part + ' catalogue mein nahi mila.'));
  }
  const stock =
    r.source === 'unavailable'
      ? t('on order, ETA ', 'on order, ETA ') + (require('../config').onOrderEtaDays) + t(' days', ' din')
      : r.partial
        ? t('only ' + r.available + ' available', 'sirf ' + r.available + ' available')
        : t(r.available + ' available', r.available + ' available') + (r.tatDays ? t(', TAT ' + r.tatDays + ' day', ', TAT ' + r.tatDays + ' din') : '');
  // Everything the portal answered, the way the desk reads it on the portal
  // (founder, 13 Sep, comparing with a chat on the same API): the part's own
  // name, the warehouse, allocated and short, and the money with the GST
  // worked out. Our purchase price (allocations base_price) is never here.
  const warehouse = (r.vendors || []).map((v) => v.name).filter(Boolean)[0] || null;
  const allocated = Number(r.available) || 0;
  const short = r.shortfall != null ? r.shortfall : Math.max(0, qty - allocated);
  const lines = [row.name + ' - ' + part + ' x' + qty];
  if (r.partName) lines.push(prettyPartName(r.partName) || r.partName);
  lines.push(t('Stock: ', 'Stock: ') + stock);
  lines.push(
    t('Allocated ', 'Allocated ') + allocated + ' · shortfall ' + short +
      (warehouse ? t(' · from ' + warehouse, ' · ' + warehouse + ' se') : ''),
  );
  if (r.rate) {
    lines.push('MRP ₹' + inr(r.mrp) + ' · ' + (r.discountPercent || 0) + '% off · rate ₹' + inr(r.rate) + (r.taxPercent ? ' incl. ' + r.taxPercent + '% GST' : ' incl. GST'));
    // What the bill will say: the total, with the taxable value and the GST
    // inside it - never added on top (see gstSplit).
    const gross = Math.round(r.rate * qty * 100) / 100;
    const split = gstSplit(gross, r.taxPercent);
    lines.push('Total ₹' + inr(gross) + (split ? ' (taxable ₹' + inr(split.taxable) + ', GST ₹' + inr(split.gst) + ')' : ' incl. GST'));
  }
  if (r.hsn) lines.push('HSN ' + r.hsn);
  // "discount bhi batao": the thing asked for first, then the rest. Live on
  // 13 Sep the answer was the previous analysis again, word for word.
  if (about.lead === 'discount' && r.discountPercent) {
    lines.unshift(
      t(
        'Discount ' + r.discountPercent + '% for ' + row.name + ' - MRP ₹' + inr(r.mrp) + ' → ₹' + inr(r.rate) + ' per pc',
        row.name + ' ka discount ' + r.discountPercent + '% - MRP ₹' + inr(r.mrp) + ' → ₹' + inr(r.rate) + ' per pc',
      ),
    );
  }
  return reply(lines.join('\n'));
}

// ---------------------------------------------------------------- the conversation
const sessions = chatState.slot('sales.session'); // chatId -> { stage, candidates, items, customer, intent, at }

// The customers we listed for a QUESTION ("pending of anuj" -> five Anujs),
// kept after the first pick. 13 Sep, live: "1." answered, then "2", a swiped
// "3." and "4." were read as quantities of the part discussed earlier and
// went into a cart. A desk going down a list picks more than once. Dropped
// the moment a message is not a pick.
const lastLists = chatState.slot('sales.lastList'); // chatId -> { candidates, about, intent, at }

// The last few customer lists shown for a question, so a number swiped onto
// an OLDER one still picks from it. 13 Sep, live: "1." swiped onto the Anuj
// list after other messages got a stale "Kaunsi gaadi?" answer instead.
const listHistory = chatState.slot('sales.lists'); // chatId -> { at, lists: [{ candidates, about, intent, at }] }
function rememberList(chatId, candidates, intent, about) {
  const h = listHistory.get(chatId) || { at: 0, lists: [] };
  h.lists.push({ candidates, about: about || null, intent, at: Date.now() });
  if (h.lists.length > 5) h.lists.splice(0, h.lists.length - 5);
  h.at = Date.now();
  listHistory.set(chatId, h);
}

// "Pending for anuj (Haryana)", "Pending of Anuj Kumar Ph-3 (HARYANA,
// Haryana)" - our own label typed back. Every word of the label must be in
// the message; of those, the fullest label wins.
function byLabel(text, rows) {
  const said = new Set(words(text));
  let best = null;
  let bestLen = 0;
  for (const r of rows || []) {
    const lw = words(label(r));
    if (lw.length < 2 || !lw.every((w) => said.has(w))) continue;
    if (lw.length > bestLen) {
      best = r;
      bestLen = lw.length;
    }
  }
  return best;
}

function sweep() {
  const now = Date.now();
  for (const [k, s] of sessions) {
    const ttl = s.stage === 'active' ? ACTIVE_TTL_MS : CHOOSE_TTL_MS;
    if (now - s.at > ttl) sessions.delete(k);
  }
}
function session(chatId) {
  sweep();
  return sessions.get(chatId) || null;
}
// A CUSTOMER FOUND IS NOT AN ORDER (founder, 3 Oct: "when agent search any
// customer bot not directly ask for order bot firstly confirm customer and
// then ask inka kya kaam karna hai with option like discount, ladger, invoice
// order"). After the card, the desk asks what to do for them; only an agent
// who already asked to ORDER (or sent parts first) is asked about the order.
function menuText(name, t) {
  return t(
    `What do you want to do for ${name || 'them'}?\n1. Order\n2. Ledger\n3. Invoice / bill\n4. Discount\n5. Signed bill\n6. Credit note\n(send the number or the word)`,
    `${name || 'Inka'} — kya kaam karna hai?\n1. Order lagana\n2. Ledger\n3. Invoice / bill\n4. Discount\n5. Signed bill\n6. Credit note\n(number ya kaam ka naam bhejiye)`,
  );
}
const ORDER_Q = (t) => t('Is the order for this customer? (yes / no)', 'Order isi customer ke liye hai? (haan / nahi)');
// The card, then the menu — or, with parts already sent, the order question.
async function cardAndAsk(m, row, reply, t, { items = null } = {}) {
  const card = await customerCard(row, t, { viewer: m.from, chatId: m.chatId });
  if (items && items.length) return reply(card + '\n\n' + ORDER_Q(t));
  const s = sessions.get(m.chatId);
  if (s && s.stage === 'choose') sessions.set(m.chatId, { ...s, menu: true });
  return reply(card + '\n\n' + menuText(row.name, t));
}
// The agent's answer to the menu -> 'order' | 'ledger' | 'invoice' |
// 'discount' | 'pod' | 'cn' | 'no' | null. "haan" is still an order: the
// staff agent, and habit, answer the old question that way.
function readMenu(text) {
  const s = String(text || '').trim().toLowerCase();
  if (/^(1|order|ordr|odr|order\s*lagana|order\s*karna|haan|han|ha|haa|yes|y|ok|okay|punch)\b/.test(s)) return 'order';
  if (/^(2|ledger|ladger|ledgar|ladgar|leger|lejer|khata|khaata|hisab|hisaab|balance|statement)\b/.test(s)) return 'ledger';
  if (/^(3|invoice|invoic|bill|bil)\b/.test(s)) return 'invoice';
  if (/^(4|discount|disc|dis)\b/.test(s)) return 'discount';
  if (/^(5|signed|sign|pod|receiving)\b/.test(s)) return 'pod';
  if (/^(6|credit\s*note|cn|c\.n\.)\b/.test(s)) return 'cn';
  if (/^(nahi|nhi|nai|no|n|cancel|galat)\b/.test(s)) return 'no';
  return null;
}

function start(chatId, candidates, items, intent, about) {
  sessions.set(chatId, { stage: 'choose', candidates, items: items || null, intent: intent || 'order', about: about || null, at: Date.now() });
  if (intent && intent !== 'order') rememberList(chatId, candidates, intent, about);
}
async function choose(chatId, index) {
  const s = sessions.get(chatId);
  if (!s || s.stage !== 'choose') return null;
  const row = s.candidates[index];
  if (!row) return null;
  const customer = await enrich(ctxFor(row), row);
  sessions.set(chatId, { stage: 'active', customer, at: Date.now() });
  return { customer, items: s.items };
}
// A GROUP'S OWN CUSTOMER, made the one the staff in it order for (core/groupCustomer).
function activate(chatId, customer) {
  if (!chatId || !customer || !customer.buyerId) return;
  const cur = activeCustomer(chatId);
  if (cur && Number(cur.buyerId) === Number(customer.buyerId)) return;
  sessions.set(chatId, { stage: 'active', customer: { ...customer }, at: Date.now() });
}
// The customer this salesman is ordering for right now, or null.
function activeCustomer(chatId) {
  const s = session(chatId);
  if (!s || s.stage !== 'active') return null;
  if (s.stage === 'active') {
    s.at = Date.now();
    sessions.save(); // changed in place
  }
  return s.customer;
}
function clear(chatId) {
  sessions.delete(chatId);
}
// THE DESK MOVED ON TO AN ORDER. A "Kiska invoice?" still waiting must not
// take the number meant for the order. 28 Sep, live (7355374975): "Invoice
// dedo" -> "Kiska invoice?", then an order, "which customer is it for?",
// 9582314722 - and Lucky Auto Spare Parts' invoices came back, no order.
function orderAsked(chatId) {
  const s = sessions.get(chatId);
  if (s && s.stage === 'askCustomer' && (s.intent === 'ledger' || s.intent === 'invoice')) {
    sessions.set(chatId, { stage: 'askCustomer', items: s.items || null, at: Date.now() });
    store.log('sales', `${chatId}: the "whose ${s.intent}?" question is dropped - the desk is ordering now`);
  }
}

// "2" -> index 1; "haan" -> 0 when there is only one; "nahi" -> 'no'.
function readChoice(text, n) {
  const t = String(text || '').trim().toLowerCase();
  const num = t.match(/^(\d{1,2})[.)]?$/);
  if (num) {
    const k = Number(num[1]);
    return k >= 1 && k <= n ? k - 1 : null;
  }
  const said = require('./voiceOrder').readAnswer(t);
  if (said === 'yes' && n === 1) return 0;
  if (said === 'no') return 'no';
  return null;
}

// "1 ya 2", "1, 2 ya 3" — the way a person asks which one.
function oneOf(n, or) {
  const nums = Array.from({ length: n }, (_, i) => String(i + 1));
  return nums.length > 1 ? nums.slice(0, -1).join(', ') + ' ' + or + ' ' + nums[nums.length - 1] : nums[0];
}

// The draft to check, instead of a bare "Confirm sir?" — sir asked that the
// salesman sees the customer and every line before anything is punched.
function draftAsk(chatId, order, t) {
  const c = activeCustomer(chatId);
  if (!c || !order || !order.lines || !order.lines.length) return null;
  const orders = require('./orders');
  return t(
    'Draft for ' + c.name + ':\n' + orders.summary(order) + '\n\nAll good?',
    c.name + ' ka draft:\n' + orders.summary(order) + '\n\nSahi hai?',
  );
}

// Several parts for one customer in ONE answer: per part its name, stock,
// allocated and short, MRP, discount, rate incl. GST, line total and HSN; then
// one total with the taxable value and GST inside it, and how many are fully
// in stock. The same resolve the order path uses - commercial-analyze for the
// customer's account and the hyphen repair - so the numbers match the cart.
async function answerAboutMany(bot, m, row, about, reply, t) {
  const ctx = await enrich(ctxFor(row), row);
  store.log('sales', m.from + ' asked about ' + row.name + ' (analysis of ' + about.items.length + ' parts)');
  let lines = [];
  try {
    lines = await require('./availability').resolve(about.items.map((i) => ({ item: i.part, qty: i.qty })), ctx);
  } catch (e) {
    store.log('sales', 'analysis of ' + about.items.length + ' parts for ' + row.name + ' failed: ' + String((e && e.message) || e).slice(0, 110));
    return reply(t("I can't open the prices for " + row.name + ' right now.', row.name + ' ke rate abhi khul nahi rahe.'));
  }
  const known = lines.filter((l) => l.source !== 'unidentified');
  // Every part, so "punch this order" next means all of them.
  discussingMap.set(m.chatId, {
    ctx,
    at: Date.now(),
    part: known.length ? known[0].partNo || known[0].item : about.items[0].part,
    qty: known.length ? known[0].qty : about.items[0].qty,
    items: known.map((l) => ({ part: l.partNo || l.item, qty: l.qty })),
  });
  try { require('./focus').remember(m.chatId, known); } catch (_) {}

  const houses = [...new Set(lines.flatMap((l) => (l.vendors || []).map((v) => v.name)).filter(Boolean))];
  const out = [row.name + ' - ' + lines.length + ' parts' + (houses.length ? t(' from ' + houses.join(', '), ' - ' + houses.join(', ') + ' se') : '') + ':'];
  let gross = 0;
  let taxable = 0;
  let gst = 0;
  let priced = 0;
  let full = 0;
  // A part the portal does not have, with the catalogue numbers that begin
  // with it: a handwritten "71751M69R00" is 71751M69R005PK (13 Sep, live - 12
  // of 22 lines on the founder's list said only "not in the catalogue").
  const unknownAsked = lines
    .map((l, i) => (l.source === 'unidentified' ? (about.items[i] ? about.items[i].part : l.requested) : null))
    .filter(Boolean);
  const near =
    unknownAsked.length && bot && typeof bot.nearParts === 'function'
      ? await bot.nearParts(unknownAsked, { ctx, t, qtys: new Map(lines.map((l, i) => [about.items[i] ? about.items[i].part : l.requested, l.qty])) })
      : new Map();
  lines.forEach((l, i) => {
    const asked = about.items[i] ? about.items[i].part : l.requested;
    const pn = String(l.partNo || l.item || asked);
    const shown = pn.toUpperCase() + (asked && String(asked).toUpperCase() !== pn.toUpperCase() ? ' (' + asked + ')' : '');
    if (l.source === 'unidentified') {
      const close = near.get(asked);
      out.push(
        '',
        i + 1 + '. ' + asked + ' x' + l.qty + ' - ' +
          (close
            ? t('not in the catalogue; closest: ' + close.join(', '), 'catalogue mein nahi mila; milta-julta: ' + close.join(', '))
            : t('not in the catalogue', 'catalogue mein nahi mila')),
      );
      return;
    }
    const alloc = Number(l.available) || 0;
    const short = l.shortfall != null ? Number(l.shortfall) : Math.max(0, l.qty - alloc);
    if (!short) full++;
    const stock =
      l.source === 'unavailable'
        ? 'on order, ETA ' + config.onOrderEtaDays + t(' days', ' din')
        : short
          ? t(alloc + ' now, ' + short + ' on order', alloc + ' abhi, ' + short + ' on order')
          : t('in stock', 'stock mein') + (l.tatDays ? ', TAT ' + l.tatDays + t(' day', ' din') : '');
    const name = prettyPartName(l.partName);
    out.push('', i + 1 + '. ' + shown + ' x' + l.qty + (name ? ' · ' + name : ''));
    out.push('Allocated ' + alloc + ' · shortfall ' + short + ' · ' + stock);
    if (l.rate) {
      const g = Math.round(l.rate * l.qty * 100) / 100;
      gross += g;
      priced++;
      const s = gstSplit(g, l.taxPercent);
      if (s) {
        taxable += s.taxable;
        gst += s.gst;
      }
      out.push(
        'MRP ₹' + inr(l.mrp) + ' · ' + (l.discountPercent || 0) + '% off · ₹' + inr(l.rate) + '/pc incl. ' + (l.taxPercent ? l.taxPercent + '% ' : '') + 'GST · ₹' + inr(g) + (l.hsn ? ' · HSN ' + l.hsn : ''),
      );
    }
  });
  const r2 = (v) => Math.round(v * 100) / 100;
  out.push('');
  if (priced) out.push('Total ₹' + inr(r2(gross)) + (gst ? ' (taxable ₹' + inr(r2(taxable)) + ', GST ₹' + inr(r2(gst)) + ')' : ' incl. GST'));
  out.push(t(full + ' of ' + lines.length + ' fully in stock.', lines.length + ' mein se ' + full + ' poore stock mein.'));
  return reply(out.join('\n'));
}

// Several parts for one customer, in one answer - typed as a list (handle, step
// 2b-many) or read off a photo, a PDF or a sheet (analyseLines). false = no
// customer to answer for, and the caller decides what that means.
async function analyseMany(bot, m, many, reply, t) {
  if (!many.customer) {
    const d = discussingMap.get(m.chatId);
    if (d && Date.now() - d.at <= ACTIVE_TTL_MS && d.ctx && d.ctx.raw) return answerAboutMany(bot, m, d.ctx.raw, many, reply, t);
    return false;
  }
  let hits = { total: 0, top: [] };
  try {
    hits = await customersFor(many.customer);
  } catch (e) {
    // Not "no such customer": the portal did not answer. 13 Sep, live: a 401
    // SESSION_INACTIVE was told to the founder as "No customer called lagan
    // motors found".
    many.searchFailed = true;
    store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 120));
  }
  if (many.place && hits.top.length > 1) {
    const pw = words(many.place);
    const here = hits.top.filter((r) => pw.every((w) => words(label(r)).includes(w)));
    if (here.length) hits = { total: here.length, top: here };
  }
  if (hits.top.length === 1) return answerAboutMany(bot, m, hits.top[0], many, reply, t);
  if (hits.top.length > 1) {
    start(m.chatId, hits.top, null, 'analysis', many);
    sessions.get(m.chatId).about = many;
    sessions.save(); // changed in place
    const rows = hits.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
    return reply(t('Which one?\n' + rows, 'Kaunsa wala?\n' + rows));
  }
  return false;
}

// A photo, PDF or sheet from the desk with "analyse this for Kalra Motors"
// under it. 13 Sep, live, the founder: a photo of 30 parts captioned "analyze
// this order for kalra motors. I need all details." came back as a stock check
// on his own account, and a cart. "analysis vala saara kaam achhe se hona
// chahiye... jo poche jb pooche jiska pooche sb aana chahiye." The parts read
// off the file get the same analysis a typed list gets.
async function analyseLines(bot, m, lines, caption, reply, t) {
  if (!isSalesPerson(m.from) || !ANALYSIS_WORD.test(String(caption || ''))) return false;
  // The bare part number: vision sometimes gives "83401M82P11 REGULATOR ASSY,
  // FRONT WINDOW RH", and the analysis printed that whole string in brackets.
  const items = (lines || [])
    .map((l) => {
      const raw = String(l.partNo || l.item || '').trim();
      const pn = require('./ai').partNumberIn(raw) || raw;
      return { part: String(pn).toUpperCase(), qty: parseInt(l.qty, 10) > 0 ? parseInt(l.qty, 10) : 1 };
    })
    .filter((i) => i.part);
  if (!items.length) return false;
  // Kept like a typed list, so "Analysis this for Kalra Motors" next finds them.
  try {
    const q = chatState.slot('quotable');
    const row = q.get(m.chatId) || { at: 0, items: [] };
    row.items.push({ id: m.id || 'file-' + Date.now(), dir: 'customer', text: items.map((i) => i.part + ' ' + i.qty).join('\n').slice(0, 1500), at: Date.now() });
    if (row.items.length > 40) row.items.splice(0, row.items.length - 40);
    row.at = Date.now();
    q.set(m.chatId, row);
  } catch (_) {}
  const partish = require('./partish');
  const { name, place } = nameFrom(String(caption).replace(ANALYSIS_WORD, ' '));
  const customer = name && name.length >= 3 && !partish.isVehicle(name) ? name : null;
  const many = { customer, intent: 'analysis', items, many: true, place };
  store.log('sales', m.from + ' sent ' + items.length + ' part(s) in a file for analysis' + (customer ? ' for "' + customer + '"' : ''));
  if (await analyseMany(bot, m, many, reply, t)) return true;
  // The parts wait for the name. "lagan motors" on its own next is that name
  // (13 Sep, live: it was answered "part number bhej dijiye" instead, after the
  // bot had said the parts were kept).
  fileAnalysis.set(m.chatId, { items, at: Date.now() });
  return reply(
    many.searchFailed
      ? t(
          "I can't open the customer list right now - send the customer's name again in a minute (the " + items.length + ' parts are kept).',
          'Customer list abhi khul nahi rahi - ek minute mein customer ka naam dobara bhejiye (' + items.length + ' parts yaad hain).',
        )
      : customer
        ? t(
            'No customer called "' + customer + '" found. Send the name again (the ' + items.length + ' parts are kept).',
            '"' + customer + '" naam ka customer nahi mila. Naam dobara bhejiye (' + items.length + ' parts yaad hain).',
          )
        : t(
            'Which customer is the analysis of these ' + items.length + ' parts for?',
            'In ' + items.length + ' parts ka analysis kis customer ke liye hai?',
          ),
  );
}

// Parts from a file waiting for the customer's name, per chat.
const FILE_ANALYSIS_TTL_MS = 30 * 60 * 1000;
const fileAnalysis = chatState.slot('sales.fileAnalysis');

// The name, sent on its own after "kis customer ke liye?" / "nahi mila".
async function fileAnalysisName(bot, m, text, reply, t) {
  const waiting = fileAnalysis.get(m.chatId);
  if (!waiting) return false;
  if (Date.now() - waiting.at > FILE_ANALYSIS_TTL_MS) {
    fileAnalysis.delete(m.chatId);
    return false;
  }
  const partish = require('./partish');
  const line = String(text || '').trim();
  // A name: short, one line, no part number, not a yes/no or a question.
  if (!line || line.length > 60 || line.indexOf('\n') >= 0 || partish.partNumber(line) || /\?\s*$/.test(line)) return false;
  if (/^(ha+n?|hn|yes|ok+|nahi|nhi|no|cancel|rehne do)\b/i.test(line)) return false;
  const { name, place } = nameFrom(line.replace(ANALYSIS_WORD, ' '));
  if (!name || name.length < 3 || partish.isVehicle(name)) return false;
  const many = { customer: name, intent: 'analysis', items: waiting.items, many: true, place };
  store.log('sales', m.from + ' named "' + name + '" for the ' + waiting.items.length + ' parts from a file');
  if (await analyseMany(bot, m, many, reply, t)) {
    fileAnalysis.delete(m.chatId);
    return true;
  }
  waiting.at = Date.now();
  fileAnalysis.set(m.chatId, waiting);
  return reply(
    many.searchFailed
      ? t("I can't open the customer list right now - one more time in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein dobara bhejiye?')
      : t('No customer called "' + name + '" found - check the name?', '"' + name + '" naam ka customer nahi mila - naam check kar lijiye?'),
  );
}

// The part and quantity just analysed for a customer become that customer's
// order, and the check comes back in one message. `quiet` keeps
// processOrderLines from sending its own "x10 - available" first: the check
// says all of that and more (13 Sep, live, it arrived as two messages).
async function punchAnalysed(bot, m, d, reply, t) {
  const orders = require('./orders');
  const c = d.ctx;
  const old = orders.findDraft(m.chatId);
  if (old && old.lines.length && !(old.portalCustomer && old.portalCustomer.buyerId === c.buyerId)) orders.cancel(old, { switching: true });
  sessions.set(m.chatId, { stage: 'active', customer: c, at: Date.now() });
  // Every part of a several-part analysis, or the one part.
  const items = d.items && d.items.length ? d.items : [{ part: d.part, qty: d.qty }];
  store.log('sales', m.from + ' is ordering the analysed ' + items.map((i) => i.part + ' x' + i.qty).join(', ') + ' for ' + c.name + ' (buyer ' + c.buyerId + ')');
  await bot.processOrderLines(m, items.map((i) => ({ item: i.part, qty: i.qty })), reply, null, { quiet: true });
  const order = orders.findDraft(m.chatId);
  if (!order || !order.lines.length) return true; // processOrderLines already said why
  order.confirmAskedAt = new Date().toISOString();
  store.save();
  return reply(precheck(order, c, t));
}

// The check before a punch, in one message: who, from which warehouse, each
// line at its rate, the total with GST, whether it is all in stock, and the
// question. Built from what commercial-analyze already put on the lines.
function precheck(order, c, t) {
  // Only what will be punched: in stock, at the quantity in stock (founder, 14
  // Sep: "punch avl item ka hi hoga"). 15:05 live, it listed a part with no
  // stock and ended "1 item poora stock mein nahi" - neither is said now.
  const ls = (order.lines || [])
    .filter((l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0)
    .map((l) => ({ ...l, qty: Math.min(l.qty, Number(l.available) || 0) }));
  if (!ls.length) {
    return t('None of these is in stock right now - there is nothing to punch.', 'Inme se koi part abhi stock mein nahi hai - punch karne ko kuch nahi.');
  }
  const houses = [...new Set(ls.flatMap((l) => (l.vendors || []).map((v) => v.name)).filter(Boolean))];
  const interbranch = ls.some((l) => (l.vendors || []).some((v) => v.interbranch));
  let gross = 0;
  let taxable = 0;
  let gst = 0;
  let priced = true;
  const rows = ls.map((l, i) => {
    const head = i + 1 + '. ' + (l.partNo || l.item) + ' x' + l.qty;
    if (!l.rate) {
      priced = false;
      return head;
    }
    // The rate includes GST: the line total is what the bill says, and the
    // GST is inside it (see gstSplit).
    const n = Math.round(l.rate * l.qty * 100) / 100;
    gross += n;
    const s = gstSplit(n, l.taxPercent);
    if (s) {
      taxable += s.taxable;
      gst += s.gst;
    }
    return head + ' · ₹' + inr(l.rate) + '/pc' + (l.taxPercent ? ' incl. ' + l.taxPercent + '% GST' : ' incl. GST');
  });
  const r2 = (v) => Math.round(v * 100) / 100;
  const out = [
    t('Order for ' + c.name, c.name + ' ka order') + (houses.length ? t(' from ' + houses.join(', '), ' - ' + houses.join(', ') + ' se') : '') + ':',
    ...rows,
  ];
  if (priced && gross) out.push('Total ₹' + inr(r2(gross)) + (gst ? ' (taxable ₹' + inr(r2(taxable)) + ', GST ₹' + inr(r2(gst)) + ')' : ' incl. GST'));
  if (interbranch) out.push(t('Some from another branch.', 'Kuch doosri branch se.'));
  out.push(t('Shall I punch it?', 'Punch kar dun?'));
  return out.join('\n');
}

// Punching is switched off: say so plainly, and keep the draft.
function whenBlocked(chatId, order, t) {
  const c = activeCustomer(chatId);
  if (!c) return null;
  store.log('sales', 'SO for ' + c.name + ' not punched - ORDER_CONFIRM_ENABLED is off');
  return t(
    "Haven't punched the SO for " + c.name + " - we're still testing, nothing went to the portal.",
    c.name + ' ka SO punch nahi kiya - abhi testing chal rahi hai, portal pe kuch nahi gaya.',
  );
}

// Punched: the SO exists with do_status "pending", nothing allocated. The
// draft SO document goes out next (core/soReview) and the salesman's haan
// confirms it - the same check sir does on the portal, and the same one the
// customer now gets.
function afterPunch(chatId, result, t) {
  const s = session(chatId);
  if (!s || !s.customer || !result || !result.soNumber) return null;
  const c = s.customer;
  // He can keep ordering for this customer; the draft SO is the review's
  // business from here.
  sessions.set(chatId, { stage: 'active', customer: c, at: Date.now() });
  store.log('sales', 'SO ' + result.soNumber + ' punched for ' + c.name + ' - draft going out to be checked');
  // The WHOLE message for a salesman, not a tail on the customer's: that one
  // says "Order confirm ho gaya", which reads as a contradiction next to a
  // draft still waiting to be checked.
  const back = (result.backordered || []).map((l) => l.requested || l.item);
  const eta = ' (ETA = ' + config.onOrderEtaDays + ' days)';
  return t(
    'Punched SO *' + result.soNumber + '* for ' + c.name + '.' + (back.length ? '\n' + back.join(', ') + ' are on order' + eta + '.' : ''),
    c.name + ' ka SO *' + result.soNumber + '* punch ho gaya.' + (back.length ? '\n' + back.join(', ') + ' on order hain' + eta + '.' : ''),
  );
}

// Everything a salesman's message can mean here. true = answered; false = let
// the normal flow have it.
// A name: one account -> its card and "this one?"; several -> the list; none
// -> say so, and how else to find them.
async function searchByName(m, name, items, reply, t) {
  if (mobileOnly()) {
    sessions.set(m.chatId, { stage: 'askCustomer', items: items || null, at: Date.now() });
    return reply(askMobile(t));
  }
  let found;
  try {
    found = await findCustomers(name);
  } catch (e) {
    store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 140));
    return reply(t("I can't open the customer list right now - try again in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein phir bhejiye?'));
  }
  if (!found.total) {
    sessions.set(m.chatId, { stage: 'askCustomer', items: items || null, at: Date.now() });
    return reply(
      t(
        'No customer called "' + name + '". Send their phone number or GST number, or more of the name.',
        '"' + name + '" naam se koi customer nahi mila. Unka phone number ya GST number bhejiye, ya naam thoda aur.',
      ),
    );
  }
  start(m.chatId, found.top, items || null);
  store.log('sales', m.from + ' searched "' + name + '": ' + found.total + ' match(es)');
  if (found.top.length === 1) {
    return cardAndAsk(m, found.top[0], reply, t, { items });
  }
  const listed = found.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
  const more = found.total > found.top.length ? t('\n...and a few more - give me a bit more of the name.', '\n...aur bhi hain, thoda poora naam bata dijiye.') : '';
  return reply(t('Which one?\n' + listed + more, 'Kaunsa wala?\n' + listed + more));
}

async function handle(bot, m, text, reply, t) {
  const orders = require('./orders');
  const s = session(m.chatId);

  // 0. WHICH INVOICE, from the list just shown: "2", "1,3", "1 2", "sab".
  if (s && s.stage === 'pickInvoice') {
    const said = String(text || '').trim().toLowerCase();
    const all = /^(sab|saare|sare|all|sabhi|every)/.test(said);
    const nums = all ? s.invoices.map((_, i) => i + 1) : (said.match(/\d{1,2}/g) || []).map(Number).filter((n) => n >= 1 && n <= s.invoices.length);
    if (nums.length && (all || /^[\d\s,&and]+$/.test(said.replace(/aur/g, '')))) {
      clear(m.chatId);
      const row = s.customer;
      let sent = 0;
      for (const n of [...new Set(nums)]) if (await sendInvoicePdf(bot, m, row, s.invoices[n - 1], t)) sent++;
      if (!sent) return reply(t('Those PDFs are not available on the portal yet.', 'Inke PDF portal pe abhi nahi hain.'));
      if (sent < nums.length) return reply(t('The others are not available as PDF on the portal yet.', 'Baaki ke PDF portal pe abhi nahi hain.'));
      return true;
    }
  }

  // The second OK - "Sahi hai?" on the draft SO - is answered in
  // core/soReview, which confirms it and sends the confirmed document.

  // 1b. The customer's name for parts sent in a file, sent on its own.
  if (await fileAnalysisName(bot, m, text, reply, t)) return true;

  // 1b2. A LEDGER or an INVOICE, by phone / GST number, by name, or for the
  //      customer just shown: "9654078241 ka ledger", "Kalra Motors ka
  //      invoice", "invoice bhejo", "is customer ka khata". ("486 ka bill" —
  //      a portal order number — is answered further down, as before.)
  // "check balance", "due kitna hai": the ledger - its summary is the balance.
  const balanceOnly = /^\s*(?:check|show|batao|bata|dikhao|what(?:'s|\s+is)?)?\s*(?:the\s+)?(?:balance|bal|due|dues|outstanding|baaki|baki|bakaya)(?:\s+(?:check|batao|bata\s+do|dikhao|kitna\s+hai|kitna|hai|please|pls))*[\s?.!]*$/i.test(text);
  // A SIGNED bill is the receiving copy, not the invoice: "Kalra Motors ka
  // signed bill" is answered further down (lookup.parseDesk, kind pod).
  const wantsPod = (() => {
    const d = lookup.parseDesk(text);
    return Boolean(d && (d.kind === 'pod' || d.kind === 'podByName'));
  })();
  const want = wantsPod ? null : LEDGER_RE.test(text) || balanceOnly ? 'ledger' : INVOICE_RE.test(text) && !lookup.parseBill(text) ? 'invoice' : null;
  if (want && (findKeyIn(text) || want === 'invoice' || !lookup.parse(text))) {
    const k = findKeyIn(text);
    let rows = k ? await findByKey(k).catch(() => []) : [];
    // THE CUSTOMER NAMED IN IT wins over the one in hand - a ledger as much as
    // an invoice (30 Sep, live, Ujjwal: "Give me ledger of Arjun motors" sent
    // ujjwal test 1's ledger, the customer he had been working on).
    let named = null;
    if (!k) {
      const nm = docNameIn(text, want);
      if (nm && !mobileOnly() && !isGenericName(nm) && looksLikeName(nm.replace(/\b(is|us|mere|mera)\b/gi, '').trim() || 'x')) {
        named = nm;
        const found = await findCustomers(nm).catch(() => ({ top: [] }));
        rows = found.top || [];
      }
    }
    // A NAME THAT FINDS NOBODY IS NOT THE LAST CUSTOMER. Another customer's
    // ledger is their money and their bills: asked again, never guessed.
    if (!k && named && !rows.length) {
      store.log('sales', `${m.from}: ${want} for "${named}" - no such customer; asked, not the one in hand`);
      sessions.set(m.chatId, { stage: 'askCustomer', intent: want, items: null, at: Date.now() });
      return reply(
        t(
          `No customer called "${named}" found. Whose ${want}? Send their phone number or GST number (or the exact name).`,
          `"${named}" naam se koi customer nahi mila. Kiska ${want}? Phone number ya GST number bhejiye (ya poora naam).`,
        ),
      );
    }
    // A "WHICH ONE?" LIST STILL OPEN: the ledger is for one of those, so the
    // list is asked again (29 Sep, live: four Rakesh Motors on screen, "ledger"
    // sent Raju Motors' - the customer before them).
    if (!k && !rows.length && s && s.stage === 'choose' && s.candidates && s.candidates.length > 1) {
      start(m.chatId, s.candidates, null, want);
      return reply(t('Which one?' + String.fromCharCode(10), 'Kaunsa wala?' + String.fromCharCode(10)) + s.candidates.map((r, i) => i + 1 + '. ' + label(r)).join(String.fromCharCode(10)));
    }
    if (!k && !rows.length) {
      // Nobody named: the customer in front of the desk right now - a list
      // of one, the invoices just listed, the one being ordered for, or the
      // one last asked about.
      const shown = s && s.stage === 'choose' && s.candidates && s.candidates.length === 1 ? s.candidates[0] : null;
      const picking = !shown && s && s.stage === 'pickInvoice' && s.customer ? s.customer : null;
      const active = !shown && !picking && activeCustomer(m.chatId);
      const asked = !shown && !picking && !active && lastLookedUp(m.chatId);
      if (shown) rows = [shown];
      else if (picking) rows = [picking];
      else if (active) rows = [{ ...(active.raw || {}), id: active.buyerId, name: active.name }];
      else if (asked) rows = [asked];
    }
    if (rows.length === 1) {
      if (s && (s.stage === 'choose' || s.stage === 'pickInvoice')) clear(m.chatId);
      return deliverFor(bot, m, rows[0], want, reply, t);
    }
    if (rows.length > 1) {
      start(m.chatId, rows.slice(0, MAX_CANDIDATES), null, want);
      return reply(t('Which one?' + String.fromCharCode(10), 'Kaunsa wala?' + String.fromCharCode(10)) + rows.slice(0, MAX_CANDIDATES).map((r, i) => i + 1 + '. ' + label(r)).join(String.fromCharCode(10)));
    }
    if (k) return reply(t('No customer on the portal with that number.', 'Is number pe portal mein koi customer nahi mila.'));
    sessions.set(m.chatId, { stage: 'askCustomer', intent: want, items: null, at: Date.now() });
    if (mobileOnly()) {
      return reply(
        want === 'invoice'
          ? t("Whose invoice? Send the customer's 10-digit mobile number.", 'Kiska invoice? Customer ka 10 digit mobile number bhejiye.')
          : t("Whose ledger? Send the customer's 10-digit mobile number.", 'Kiska ledger? Customer ka 10 digit mobile number bhejiye.'),
      );
    }
    return reply(
      want === 'invoice'
        ? t("Whose invoice? Send the customer's phone number or GST number (or name).", 'Kiska invoice? Customer ka phone number ya GST number bhejiye (ya naam).')
        : t("Whose ledger? Send the customer's phone number or GST number (or name).", 'Kiska ledger? Customer ka phone number ya GST number bhejiye (ya naam).'),
    );
  }

  // 1b2b. A GSTIN on its own, searching by mobile only: not searched - the
  //       mobile number is asked for.
  if (mobileOnly() && isGstinOnly(text)) {
    store.log('sales', m.from + ' sent a GSTIN - customers are searched by mobile only');
    if (!(s && s.stage === 'askCustomer')) sessions.set(m.chatId, { stage: 'askCustomer', items: (s && s.items) || null, intent: s && s.intent, at: Date.now() });
    return reply(askMobile(t));
  }

  // 1b3. A CUSTOMER BY NAME / SHOP NAME: "search Vinod automobiles", "Kalra
  //      Motors ki detail", "customer Miya ji motors" — or just the name.
  //      Searching by mobile only, the name is not searched: the mobile
  //      number is asked for (showByName).
  if (!(s && s.stage === 'choose' && readChoice(text, s.candidates.length) !== null) && !parseOrderFor(text)) {
    const asked = nameAsked(text);
    if (asked) return showByName(m, asked, reply, t);
    if (!(s && s.stage === 'askCustomer') && !lookup.parse(text)) {
      const bare = await bareName(text);
      if (bare) return showByName(m, bare, reply, t, { quiet: true });
    }
  }

  // 1c0. ASKING ABOUT A CUSTOMER — "customer ki detail", "check customer
  // 9654078241", "mere number pe koi account hai". The phone or GSTIN in it is
  // looked up below; without one, whose is asked.
  let infoKey = null;
  if (INFO_RE.test(text) && !parseOrderFor(text)) {
    infoKey = findKeyIn(text) || (/\b(mere|mera|my)\s+(number|no\.?)\b/i.test(text) ? { phone: store.normPhone(m.from) } : null);
    if (!infoKey) {
      sessions.set(m.chatId, { stage: 'askCustomer', items: null, at: Date.now() });
      if (mobileOnly()) {
        return reply(
          t(
            "Send the customer's 10-digit mobile number — I'll show you their full details and due balance.",
            'Customer ka 10 digit mobile number bhejiye — poori detail aur due balance bata deta hoon.',
          ),
        );
      }
      return reply(
        t(
          "Send the customer's phone number or GST number (or their name) — I'll show you their full details and due balance.",
          'Customer ka phone number ya GST number bhejiye (ya naam) — poori detail aur due balance bata deta hoon.',
        ),
      );
    }
  }

  // 1c1. The customer's NAME, after "kis customer ke liye?".
  if (s && s.stage === 'askCustomer' && !readCustomerKey(text) && !findKeyIn(text) && looksLikeName(text)) {
    if (mobileOnly()) return reply(askMobile(t));
    if (s.intent === 'ledger' || s.intent === 'invoice') {
      const found = await findCustomers(text).catch(() => ({ top: [] }));
      if (found.top.length === 1) {
        clear(m.chatId);
        return deliverFor(bot, m, found.top[0], s.intent, reply, t);
      }
      if (found.top.length > 1) {
        start(m.chatId, found.top, null, s.intent);
        return reply(t('Which one?\n', 'Kaunsa wala?\n') + found.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n'));
      }
      return reply(t('No customer called "' + text + '". Send the phone number or GST number.', '"' + text + '" naam ka customer nahi mila. Phone number ya GST number bhejiye.'));
    }
    return searchByName(m, text, s.items || takeItems(m.chatId), reply, t);
  }

  // 1c-order. AN ORDER NAMING ITS CUSTOMER BY NUMBER: "order karna hai
  //   8800556388" - the order is theirs at once, no "send the number" and no
  //   "is it for this customer?" (the desk just said it is).
  const oKey = !infoKey && !(s && s.stage === 'choose') ? orderKeyIn(text) : null;
  if (oKey) {
    let rows = [];
    try {
      rows = await findByKey(oKey);
    } catch (e) {
      store.log('sales', 'order customer by number failed: ' + String((e && e.message) || e).slice(0, 120));
      return reply(t("I can't reach the customer list right now - try again in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein phir bhejiye?'));
    }
    const what = oKey.phone ? oKey.phone.slice(-10) : oKey.gst || "account " + oKey.accountId;
    const items = [takeItems(m.chatId), partsAfterKey(text, oKey)].filter(Boolean).join('\n') || null;
    if (!rows.length) {
      if (items) holdItems(m.chatId, require('./ai').parseLinesBlock(items) || []);
      return reply(askToOpen(m, what, oKey, t));
    }
    store.log('sales', m.from + ' asked for an order for ' + what + ': ' + rows.length + ' account(s)');
    if (rows.length === 1) {
      start(m.chatId, rows, items);
      const card = await customerCard(rows[0], t, { viewer: m.from, chatId: m.chatId });
      return orderFor(bot, m, await choose(m.chatId, 0), reply, t, card);
    }
    start(m.chatId, rows.slice(0, MAX_CANDIDATES), items);
    const listed = rows.slice(0, MAX_CANDIDATES).map((r, i) => i + 1 + '. ' + label(r)).join('\n');
    return reply(t(what + ' has ' + rows.length + ' accounts — which one is the order for?\n' + listed, what + ' pe ' + rows.length + ' account hain — order kiske liye?\n' + listed));
  }

  // 1c. THE CUSTOMER BY PHONE OR GSTIN. Not while a list is open: "2" there is
  // a pick, and a list answer never looks like a phone number anyway.
  const key = infoKey || (!(s && s.stage === 'choose' && readChoice(text, s.candidates.length) !== null) ? readCustomerKey(text) : null);
  if (key) {
    let rows = [];
    try {
      rows = await findByKey(key);
    } catch (e) {
      store.log('sales', 'customer by ' + (key.phone ? 'phone' : 'GST') + ' failed: ' + String((e && e.message) || e).slice(0, 120));
      return reply(t("I can't reach the customer list right now - try again in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein phir bhejiye?'));
    }
    const what = key.phone ? key.phone.slice(-10) : key.gst || "account " + key.accountId;
    if (!rows.length) {
      return reply(askToOpen(m, what, key, t));
    }
    if (s && s.stage === 'askCustomer' && (s.intent === 'ledger' || s.intent === 'invoice')) {
      if (rows.length === 1) {
        clear(m.chatId);
        return deliverFor(bot, m, rows[0], s.intent, reply, t);
      }
      start(m.chatId, rows.slice(0, MAX_CANDIDATES), null, s.intent);
      return reply(t('Which one?' + String.fromCharCode(10), 'Kaunsa wala?' + String.fromCharCode(10)) + rows.slice(0, MAX_CANDIDATES).map((r, i) => i + 1 + '. ' + label(r)).join(String.fromCharCode(10)));
    }
    const items = takeItems(m.chatId);
    start(m.chatId, rows.slice(0, MAX_CANDIDATES), items);
    store.log('sales', m.from + ' picked the customer by ' + (key.phone ? 'phone' : 'GST') + ' ' + what + ': ' + rows.length + ' account(s)' + (items ? ', with held parts' : ''));
    // One account: everything about it — its due balance included — and
    // what to do for them. The card answers "what does X owe?" too.
    if (rows.length === 1) {
      return cardAndAsk(m, rows[0], reply, t, { items });
    }
    const listed = rows.slice(0, MAX_CANDIDATES).map((r, i) => i + 1 + '. ' + label(r)).join('\n');
    return reply(t('Which one?\n' + listed, 'Kaunsa wala?\n' + listed));
  }

  // 2a. A DESK REQUEST while "Order isi customer ke liye hai?" waits (3 Oct,
  //     live, 7355374975: "Kalra motors", then "Signed copy" and "Signed bill
  //     chahiye" each got the order question back and no bill). A signed bill,
  //     a challan, a track or a bill-status ask is answered — for the customer
  //     on the card when it names none — and the order question is closed.
  const deskBypass =
    s &&
    s.stage === 'choose' &&
    (() => {
      const d = lookup.parseDesk(text);
      if (!d) return false;
      if (s.candidates.length === 1) rememberLookedUp(m.chatId, s.candidates[0]);
      else if (!(d.orderId || d.name)) return false; // several shown, none named: still "which one?"
      clear(m.chatId);
      store.log('sales', m.from + ' asked ' + d.kind + ' while the order question waited — answered, question closed');
      return true;
    })();

  // 2. Picking the customer.
  if (s && s.stage === 'choose' && !deskBypass) {
    // THE MENU ANSWERED (founder, 3 Oct): "inka kya kaam karna hai?" —
    // order, ledger, invoice, discount, signed bill, credit note.
    if (s.menu && s.candidates.length === 1) {
      const want = readMenu(text);
      const row = s.candidates[0];
      if (want === 'no') {
        clear(m.chatId);
        return reply(t('OK — whose work is it? Send the customer\'s name or number.', 'Theek hai — kis customer ka kaam karna hai? Naam ya number bhejiye.'));
      }
      if (want === 'order') return orderFor(bot, m, await choose(m.chatId, 0), reply, t);
      if (want) {
        clear(m.chatId);
        rememberLookedUp(m.chatId, row);
        store.log('sales', m.from + ' chose ' + want + ' for ' + row.name + ' from the menu');
        if (want === 'ledger' || want === 'invoice') return deliverFor(bot, m, row, want, reply, t);
        if (want === 'pod') return lookup.sendPodByName(bot, m, row.name, reply, t);
        // Discount and credit note are their own forms, started the way the
        // agent would start them — by the customer's number where there is one.
        const key = String(row.mobile || row.phone || '').replace(/\D/g, '').slice(-10) || row.name;
        const ask = want === 'discount' ? `${key} ka discount setup karna hai` : `credit note request ${key}`;
        return bot.handleMessage({ ...m, body: ask, id: (m.id || 'menu') + ':' + want, contextId: null, buttonId: null });
      }
    }
    const pick = readChoice(text, s.candidates.length);
    if (pick === 'no') {
      clear(m.chatId);
      return reply(t("OK - tell me the customer's name again.", 'Theek hai, customer ka naam phir se bata dijiye.'));
    }
    if (typeof pick === 'number') {
      // The desk asked ABOUT this customer (orders, ledger, credit notes)
      // rather than ordering for them: answer, and close the picker.
      // (A ledger is answered by the path below, which keeps the list for
      // "2", a swiped "3." or the list's own label next.)
      if (s.intent === 'invoice') {
        const row = s.candidates[pick];
        clear(m.chatId);
        return deliverFor(bot, m, row, 'invoice', reply, t);
      }
      if (s.intent === 'card') {
        const row = s.candidates[pick];
        start(m.chatId, [row], null);
        return cardAndAsk(m, row, reply, t);
      }
      if (s.intent && s.intent !== 'order') {
        const row = s.candidates[pick];
        const about = s.about || null;
        lastLists.set(m.chatId, { candidates: s.candidates, about, intent: s.intent, at: Date.now() });
        clear(m.chatId);
        if (about) return about.many ? answerAboutMany(bot, m, row, about, reply, t) : answerAbout(bot, m, row, about, reply, t);
        store.log('sales', m.from + ' asked about ' + row.name + ' (' + s.intent + ')');
        rememberLookedUp(m.chatId, row);
        await reply((await answerFor(row, s.intent, t)));
        if (s.intent === 'ledger') await sendLedgerPdf(bot, m, row, t);
        return true;
      }
      return orderFor(bot, m, await choose(m.chatId, pick), reply, t);
    }
    // Not an answer. A new "X ka SO" starts over; anything else gets the
    // question again. Never a fall-through: a stray "haan" here would reach
    // the order confirm and punch whatever cart was open.
    // A different name typed instead of a number: search that one.
    // With a real list open, a name-like reply is a new search; with one card
    // shown, only a customer's exact name is ("swift headlight" after a card
    // is not a customer).
    // A desk request ("signed copy") with several customers shown is not a
    // customer's name: it gets "which one first?" below, not a name search.
    if (!parseOrderFor(text) && !lookup.parse(text) && !lookup.parseDesk(text)) {
      const nm = nameAsked(text) || (s.candidates.length > 1 && looksLikeName(text) ? text : await bareName(text));
      if (nm) return searchByName(m, nm, s.items || null, reply, t);
    }
    if (!parseOrderFor(text) && !lookup.parse(text)) {
      const n = s.candidates.length;
      if (n === 1) {
        if (s.menu) return reply(menuText(s.candidates[0].name, t));
        return reply(t(s.candidates[0].name + ' — is the order for this customer? (yes / no)', s.candidates[0].name + ' — order isi customer ke liye hai? (haan / nahi)'));
      }
      return reply(t('Which customer first - ' + oneOf(n, 'or') + '?', 'Pehle ye bata dijiye kaunsa customer - ' + oneOf(n, 'ya') + '?'));
    }
  }

  // 2a0. A number swiped onto an OLDER customer list: the list it quotes, not
  //      whatever came after it.
  if (m.contextId && !(s && s.stage === 'choose')) {
    const quotedRows = (chatState.slot('quotable').get(m.chatId) || {}).items || [];
    const q = quotedRows.find((x) => x.id === m.contextId);
    if (q && /^(Which one\?|Kaunsa wala\?)/.test(String(q.text || '').trim())) {
      const h = listHistory.get(m.chatId);
      const entry =
        h &&
        [...h.lists]
          .reverse()
          .find((e) => Date.now() - e.at <= 60 * 60 * 1000 && e.candidates.length && e.candidates.every((r) => String(q.text).indexOf(r.name) >= 0));
      const pick = entry ? readChoice(text, entry.candidates.length) : null;
      if (entry && typeof pick === 'number') {
        const row = entry.candidates[pick];
        lastLists.set(m.chatId, { candidates: entry.candidates, about: entry.about, intent: entry.intent, at: Date.now() });
        store.log('sales', m.from + ' picked ' + row.name + ' from an older list (swiped)');
        if (entry.about) {
          return entry.about.many
            ? answerAboutMany(bot, m, row, { ...entry.about, customer: row.name }, reply, t)
            : answerAbout(bot, m, row, { ...entry.about, customer: row.name }, reply, t);
        }
        rememberLookedUp(m.chatId, row);
        return reply(await answerFor(row, entry.intent, t));
      }
    }
  }

  // 2a. Another pick from the list already shown for a question: "2", a
  //     swiped "3.", or the label itself. Checked before anything reads a
  //     bare number as a quantity.
  const ll = lastLists.get(m.chatId);
  if (ll && !(s && s.stage === 'choose')) {
    let row = null;
    if (Date.now() - ll.at <= CHOOSE_TTL_MS) {
      const pick = readChoice(text, ll.candidates.length);
      row = typeof pick === 'number' ? ll.candidates[pick] : byLabel(text, ll.candidates);
    }
    if (row) {
      lastLists.set(m.chatId, { ...ll, at: Date.now() });
      store.log('sales', m.from + ' picked ' + row.name + ' from the list again (' + ll.intent + ')');
      if (ll.about) {
        return ll.about.many
          ? answerAboutMany(bot, m, row, { ...ll.about, customer: row.name }, reply, t)
          : answerAbout(bot, m, row, { ...ll.about, customer: row.name }, reply, t);
      }
      rememberLookedUp(m.chatId, row);
      return reply(await answerFor(row, ll.intent, t));
    }
    lastLists.delete(m.chatId);
  }

  // 1c. Several questions, one per line: "pending of Libra Motors" and
  //     "pending of Bhagwati Motors" in one message. 13 Sep, live: only the
  //     first line was ever read as a question, the message fell through, and
  //     the founder got Kalra Motors' order list - the customer discussed
  //     earlier. Each line is answered on its own, in order; a line that needs
  //     a pick ("Which one?") stops there.
  {
    const qLines = String(text || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (qLines.length >= 2 && qLines.length <= 6 && !itemsAndRest(text).items.length) {
      const asks = qLines.every((x) => (parseAbout(x) && parseAbout(x).customer) || lookup.parse(x) || parseAnalysisAsk(x));
      if (asks) {
        store.log('sales', m.from + ' asked ' + qLines.length + ' questions in one message');
        for (const x of qLines) {
          await handle(bot, { ...m, body: x, contextId: null }, x, reply, t);
          const now = session(m.chatId);
          if (now && now.stage === 'choose') break;
        }
        return true;
      }
    }
  }

  // 1d. The part number asked for: "discount depends on the part - send me a
  //     part number", and then just "83401M82P11".
  {
    const d = discussingMap.get(m.chatId);
    const line = String(text || '').trim();
    const partishP = require('./partish');
    const lone = line.indexOf('\n') < 0 && line.split(/\s+/).length <= 3 ? partishP.partNumber(line) : null;
    if (d && d.awaitPart && lone && Date.now() - d.at <= CHOOSE_TTL_MS && d.ctx && d.ctx.raw) {
      const q = (line.match(/(?:^|\s)(\d{1,4})\s*(?:pcs?|pieces?|nos?|pise)?$/i) || [])[1];
      store.log('sales', m.from + ' sent ' + lone + ' for ' + d.ctx.name + "'s " + d.awaitPart);
      return answerAbout(bot, m, d.ctx.raw, { intent: d.awaitPart, part: lone, qty: q ? parseInt(q, 10) : 1, customer: d.ctx.name }, reply, t);
    }
  }

  // "486 ka bill" - the portal own invoice PDF for one order.
  // Desk lookups (founder, 14 Sep): where an order is, its challan, bill made
  // or not, the shortage list, one part's history, goods coming in. Before
  // "486 ka bill", which sends the bill PDF: "639 ka bill bana?" asks a question.
  // THE BOT'S ORDER NUMBER (ORD-1101) means its PORTAL order (core/orderMap,
  // founder 7 Oct): asked on its own, the desk answers with both numbers and
  // the order; with "bill", "challan", "signed", "track" the request goes on
  // with the portal number in its place. Approvals and "recall ORD-…" are
  // handled before the desk and never reach here.
  const botRef = require('./orderMap').botIdIn(text);
  // Only a QUESTION about the order: "ORD-1101", "ORD-1101 status / kahan /
  // portal number / bill / challan / signed bill". A command naming it
  // ("cancel ORD-1101", "recall ORD-…", "OK ORD-…") is never taken here.
  const restOfIt = botRef ? text.replace(new RegExp(botRef, 'i'), ' ').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim() : '';
  const asksAboutIt =
    botRef &&
    !/\b(cancel|cancle|hatao|hata\s*do|delete|remove|band|recall|ok|no|approve|reject|done|punch|confirm)\b/i.test(text) &&
    (!restOfIt || /\b(status|kahan|kaha|kidhar|number|portal|detail|details|id|kya|batao|bill|invoice|challan|signed|sign|pod|track|dispatch|deliver)\w*/i.test(restOfIt));
  if (asksAboutIt) {
    const mp = await require('./orderMap').portalIdFor(botRef);
    if (!mp.portalOrderId) {
      // Not on the portal yet: the bot's own copy of it — customer, every
      // line, what it waits on (founder, 7 Oct: "how agent see order detail
      // with this code ORD-1083").
      // Live, or — closed and older than a month — in the archive (core/orderArchive).
      const own = store.orders().find((o) => String(o.id).toUpperCase() === botRef) || (await require('./orderArchive').find(botRef).catch(() => null));
      const STAGE = {
        draft: ['a cart, not confirmed yet', 'cart hai, abhi confirm nahi hua'],
        awaitingPayment: ['held for payment', 'payment ke liye ruka hai'],
        approval: [own && own.approvalKind === 'self' ? 'waiting for the customer/agent to reply OK' : own && own.approvalKind === 'loss' ? 'waiting for the loss billing OK' : 'waiting for the Sales Head\'s OK', own && own.approvalKind === 'self' ? 'customer/agent ke OK ka intezaar' : own && own.approvalKind === 'loss' ? 'loss billing OK ka intezaar' : 'Sales Head ke OK ka intezaar'],
        cancelled: ['cancelled', 'cancel ho chuka'],
        rejected: ['rejected', 'reject ho chuka'],
        'eta-offered': ['parts on order, ETA offered', 'parts on order, ETA bheja hai'],
      };
      const stage = own ? STAGE[own.status] || [own.status, own.status] : null;
      const rs = (v) => '₹' + Math.round(Number(v) || 0).toLocaleString('en-IN');
      const lines = own
        ? (own.lines || []).map((l, i) => {
            const rate = Number(l.rate) || Number(l.price) || Number(l.mrp) || 0;
            const have = Number(l.available) || 0;
            const stock = l.source === 'unidentified' || l.source === 'unknown' ? t('not on the portal', 'portal pe nahi') : have >= l.qty ? t('in stock', 'stock mein') : have > 0 ? t(`only ${have} in stock`, `sirf ${have} stock mein`) : t('on order', 'on order');
            const nm = String(l.name || (l._raw && l._raw.part_name) || '').split('|').map((x) => x.trim()).filter(Boolean).slice(0, 2).join(', ');
            return `${i + 1}. ${l.partNo || l.item}${nm ? ' — ' + nm : ''} × ${l.qty}${rate ? ' @ ' + rs(rate) : ''} (${stock})`;
          })
        : [];
      const pc = (own && own.portalCustomer) || {};
      return reply(
        t(
          `*${botRef}* — not on the dealer portal yet${stage ? ' (' + stage[0] + ')' : ''}, so no portal order number.`,
          `*${botRef}* — abhi dealer portal pe punch nahi hua${stage ? ' (' + stage[1] + ')' : ''}, isliye portal order number abhi nahi hai.`,
        ) +
          (own
            ? `\n${pc.name ? 'Customer: ' + pc.name + '\n' : ''}${own.requestedBy ? t('Placed by: ', 'Lagaya: ') + own.requestedBy + '\n' : ''}${own.createdAt ? t('Made: ', 'Bana: ') + new Date(own.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + '\n' : ''}\n${lines.join('\n') || t('(no lines)', '(koi line nahi)')}`
            : ''),
      );
    }
    const swapped = text.replace(new RegExp(botRef, 'i'), mp.portalOrderId);
    if (!/\b(bill|invoice|challan|signed|sign|pod|track|kahan|kaha|status|dispatch|deliver)\w*/i.test(text)) {
      store.log('sales', m.from + ' asked about ' + botRef + ' = portal order ' + mp.portalOrderId);
      return reply(t(`${botRef} = portal order *${mp.portalOrderId}*\n`, `${botRef} = portal order *${mp.portalOrderId}*\n`) + (await lookup.orderDetail(mp.portalOrderId, t)));
    }
    text = swapped;
  }
  let desk = lookup.parseDesk(text);
  // Not one of the known phrasings, but it sounds like one: the model sorts it
  // (only when a desk word is in it, and only with a number that is really there).
  if (!desk && !parseOrderFor(text) && !lookup.parse(text)) desk = await lookup.classifyDesk(text);
  if (desk) {
    store.log('sales', m.from + ' desk lookup: ' + desk.kind + ' ' + (desk.orderId || desk.part || desk.name || ''));
    if (desk.kind === 'challan') {
      const portal = require('../integrations/dealerPortal');
      let pdf = null;
      try {
        pdf = await portal.challanPdf(desk.orderId);
      } catch (_) {}
      const tr = bot && bot.transport;
      if (pdf && tr && typeof tr.sendDocument === 'function') {
        await tr.sendDocument(m.chatId, pdf, 'Challan ' + desk.orderId + '.pdf', 'application/pdf', 'Challan ' + desk.orderId);
        return true;
      }
      return reply(t('No delivery challan for order ' + desk.orderId + ' yet.', 'Order ' + desk.orderId + ' ka challan abhi nahi bana.'));
    }
    // The signed bill — the receiving copy (founder, 3 Oct): by order number,
    // by customer name, or the customer in hand.
    if (desk.kind === 'pod') return lookup.sendPod(bot, m, desk.orderId, reply, t);
    if (desk.kind === 'podByName') {
      const inHand = activeCustomer(m.chatId);
      // ...or the customer just looked up ("check customer Kalra", then
      // "signed bill"), who has no order open.
      const seen = lastLookedUp(m.chatId);
      const name = desk.name || (inHand && inHand.name) || (seen && seen.name) || null;
      if (!name) return reply(t('Whose signed bill? Send the order number ("1689 ka signed bill") or the customer\'s name.', 'Kiska signed bill? Order number ("1689 ka signed bill") ya customer ka naam bhejiye.'));
      return lookup.sendPodByName(bot, m, name, reply, t);
    }
    if (desk.kind === 'track') return reply(await lookup.trackText(desk.orderId, t));
    if (desk.kind === 'billStatus') return reply(await lookup.invoiceStatusText(desk.orderId, t));
    if (desk.kind === 'shortage') return reply(await lookup.shortageText(desk.name, t));
    if (desk.kind === 'partStatus') return reply(await lookup.partStatusText(desk.part, t));
    if (desk.kind === 'incoming') return reply(await lookup.incomingText(t));
  }

  const bill = lookup.parseBill(text);
  if (bill) return lookup.sendBill(bot, m, bill.orderId, reply, t);

  // "detail of order 686" / "order 686" - that order, from the portal.
  const orderNo = lookup.parseOrderDetail(text);
  if (orderNo) {
    store.log('sales', m.from + ' asked about order ' + orderNo.orderId);
    return reply(await lookup.orderDetail(orderNo.orderId, t));
  }

  // 2b. The same questions as people actually type them, in English or with
  //     the name anywhere: "kalra motor give me pending", "16510M65L10 10 pcs
  //     for kalra motors". Only when the portal has an account by that name.
  // An order request ("Anuj ka SO: 13780M68P01 5") is not a question, even
  // though it names a customer and a part.
  // 2b0. "Detail analysis for kalra motors" - analysis asked for a named
  //      customer, with the parts in an earlier message (or the one swiped).
  const analysisAsk = lookup.parse(text) || parseOrderFor(text) ? null : parseAnalysisAsk(text);
  if (analysisAsk) {
    let hits = { total: 0, top: [] };
    try {
      hits = await customersFor(analysisAsk.customer);
      if (hits.needMobile) return reply(askMobile(t));
    } catch (e) {
      store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 120));
    }
    if (analysisAsk.place && hits.top.length > 1) {
      const pw = words(analysisAsk.place);
      const here = hits.top.filter((r) => pw.every((w) => words(label(r)).includes(w)));
      if (here.length) hits = { total: here.length, top: here };
    }
    if (hits.top.length) {
      const items = recentItems(m.chatId, m.contextId);
      if (!items.length) {
        return reply(
          t(
            "Which parts should I analyse? Send the part numbers, one per line, with the customer's name.",
            'Kin parts ki analysis chahiye? Part number bhej dijiye - har part nayi line mein - customer ke naam ke saath.',
          ),
        );
      }
      const about =
        items.length > 1
          ? { intent: 'analysis', items, many: true, full: true }
          : { intent: 'analysis', part: items[0].part, qty: items[0].qty, full: true };
      store.log('sales', m.from + ' asked for an analysis of ' + items.length + ' earlier part(s) for "' + analysisAsk.customer + '"');
      if (hits.top.length > 1) {
        start(m.chatId, hits.top, null, 'analysis', about);
        const rows = hits.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
        return reply(t('Which one?\n' + rows, 'Kaunsa wala?\n' + rows));
      }
      const row = hits.top[0];
      return about.many
        ? answerAboutMany(bot, m, row, { ...about, customer: row.name }, reply, t)
        : answerAbout(bot, m, row, { ...about, customer: row.name }, reply, t);
    }
    // No customer by that name: say so, rather than passing it to a person.
    return reply(
      t(
        'No customer called "' + analysisAsk.customer + '" - can you give me a bit more of the name?',
        '"' + analysisAsk.customer + '" naam se koi customer nahi mila - naam thoda aur bataiye?',
      ),
    );
  }

  // 2b1. "Analysis this" - the analysis word, no name, no part: the parts
  //      swiped onto (or just sent), for the customer being discussed; with
  //      nobody discussed, ask who it is for. 13 Sep, live: "Sorry, didn't get
  //      that".
  if (ANALYSIS_WORD.test(text) && text.length <= 60 && text.indexOf('\n') < 0 && !ABOUT_INTENT.some(([, re]) => re.test(text)) && !lookup.parse(text) && !parseOrderFor(text)) {
    const partishA = require('./partish');
    const { groupedPart } = require('./availability');
    const hasPart = text.split(/\s+/).some((w) => partishA.isPartNumber(w) || groupedPart(w) || /^\d{7,13}$/.test(w));
    if (!hasPart && !nameFrom(text).name) {
      const items = recentItems(m.chatId, m.contextId);
      if (items.length) {
        const d = discussingMap.get(m.chatId);
        if (d && Date.now() - d.at <= ACTIVE_TTL_MS && d.ctx && d.ctx.raw) {
          const about =
            items.length > 1
              ? { intent: 'analysis', items, many: true, full: true, customer: d.ctx.name }
              : { intent: 'analysis', part: items[0].part, qty: items[0].qty, full: true, customer: d.ctx.name };
          store.log('sales', m.from + ' asked for an analysis of ' + items.length + ' part(s) for ' + d.ctx.name + ' (being discussed)');
          return about.many ? answerAboutMany(bot, m, d.ctx.raw, about, reply, t) : answerAbout(bot, m, d.ctx.raw, about, reply, t);
        }
        return reply(
          t(
            'For which customer? Send it with the name - like "analysis for Kalra Motors".',
            'Kis customer ke liye? Naam ke saath bhej dijiye - jaise "analysis for Kalra Motors".',
          ),
        );
      }
    }
  }

  // 2b-many. Several parts for one customer, in one answer. Checked first: a
  //     one-line list would otherwise be read as a question about its first
  //     part only.
  const many = lookup.parse(text) || parseOrderFor(text) ? null : parseAboutMany(text);
  // No such customer: the parts are still a stock question, and the rest of
  // the bot answers that.
  if (many && (await analyseMany(bot, m, many, reply, t))) return true;

  const eng = lookup.parse(text) || parseOrderFor(text) ? null : parseAbout(text);
  // No name in it: about the customer just discussed, for the part and
  // quantity just priced unless this message names others. Nobody being
  // discussed - the rest of the bot answers it, as before.
  if (eng && !eng.customer) {
    const d = discussingMap.get(m.chatId);
    const fresh = d && Date.now() - d.at <= ACTIVE_TTL_MS && d.ctx && d.ctx.raw ? d : null;
    if (!fresh) return false;
    const part = eng.part || fresh.part || null;
    const qty = eng.part ? eng.qty : fresh.qty || eng.qty || 1;
    const intent = eng.intent === 'discount' && part && eng.full ? 'analysis' : eng.intent;
    store.log('sales', m.from + ' follow-up about ' + fresh.ctx.name + ' (' + intent + (part ? ' ' + part + ' x' + qty : '') + ')');
    return answerAbout(
      bot,
      m,
      fresh.ctx.raw,
      { ...eng, customer: fresh.ctx.name, intent, part, qty, lead: eng.intent === 'discount' ? 'discount' : null },
      reply,
      t,
    );
  }
  if (eng) {
    let found = { total: 0, top: [] };
    let failed = false;
    try {
      found = await customersFor(eng.customer);
    } catch (e) {
      failed = true;
      store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 120));
    }
    // Several by that name, and a place in brackets: the place decides.
    if (eng.place && found.top.length > 1) {
      const pw = words(eng.place);
      const here = found.top.filter((r) => pw.every((w) => words(label(r)).includes(w)));
      if (here.length) found = { total: here.length, top: here };
    }
    if (found.top.length === 1) return answerAbout(bot, m, found.top[0], eng, reply, t);
    if (found.top.length > 1) {
      start(m.chatId, found.top, null, eng.intent, eng);
      sessions.get(m.chatId).about = eng;
      sessions.save(); // changed in place
      const rows = found.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
      return reply(t('Which one?\n' + rows, 'Kaunsa wala?\n' + rows));
    }
    // No account by that name. With a part in it, it is still a stock
    // question and the rest of the bot answers it. Without one ("Kalara
    // mortor discount") it can only be about a customer - it must not be
    // looked up as a part.
    if (!eng.part) {
      if (found.needMobile) return reply(askMobile(t));
      if (failed) {
        return reply(t("I can't open the customer list right now - try again in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein phir poochhiye?'));
      }
      return reply(
        t(
          'No customer called "' + eng.customer + '" - can you give me a bit more of the name?',
          '"' + eng.customer + '" naam se koi customer nahi mila - naam thoda aur bataiye?',
        ),
      );
    }
  }

  // 3. "Kalra ka order kab aayega" / "... ka ledger" / "... ke credit note".
  // Asked BEFORE the order trigger: these are questions ABOUT a customer,
  // not an order for them. Until now the bot answered them with the
  // salesman's own draft, because it read the question as his order.
  const about = lookup.parse(text);
  if (about) {
    let match;
    try {
      match = mobileOnly() ? await customersFor(about.customer) : await findCustomers(about.customer);
    } catch (e) {
      store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 140));
      return reply(
        t(
          "I can't open the customer list right now - try again in a minute?",
          'Customer list abhi khul nahi rahi - ek minute mein phir poochhiye?',
        ),
      );
    }
    if (!match.total) {
      if (match.needMobile) return reply(askMobile(t));
      return reply(
        t(
          'No customer called "' + about.customer + '" - can you give me a bit more of the name?',
          '"' + about.customer + '" naam se koi customer nahi mila - naam thoda aur bataiye?',
        ),
      );
    }
    if (match.top.length === 1) {
      store.log('sales', m.from + ' asked about ' + match.top[0].name + ' (' + about.intent + ')');
      return reply(await answerFor(match.top[0], about.intent, t));
    }
    start(m.chatId, match.top, null, about.intent);
    const rows = match.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
    return reply(t('Which one?\n' + rows, 'Kaunsa wala?\n' + rows));
  }

  // 4a. "punch this order", "ye order punch kr do" - no name. The cart already
  // built for the customer being ordered for, or else the part just analysed
  // for the customer just discussed. Never left to the chat model: on 13 Sep,
  // live, it made up "We're still testing, so I haven't punched Lagan
  // Motors's SO" with nothing drafted at all.
  if (PUNCH_THIS.test(text)) {
    const active = activeCustomer(m.chatId);
    const cart = orders.findDraft(m.chatId);
    if (active && cart && cart.lines.length) {
      // Already asked, and this is worded as a yes ("order laga do"): the
      // normal confirm path punches it.
      if (cart.confirmAskedAt && require('./ai').CONFIRM_RE.test(text)) return false;
      cart.confirmAskedAt = new Date().toISOString();
      store.save();
      return reply(precheck(cart, active, t));
    }
    const d = discussingMap.get(m.chatId);
    if (d && d.part && d.ctx && Date.now() - d.at <= ACTIVE_TTL_MS) return punchAnalysed(bot, m, d, reply, t);
    return reply(
      t(
        'Which customer is the order for? Send it with the name - like "punch this order for Kalra Motors".',
        'Order kis customer ka hai? Naam ke saath bhej dijiye - jaise "Kalra Motors ka order punch kar do".',
      ),
    );
  }

  // 4-. "order karna hai", "order punch karna hai", "SO banana hai" - an
  //   order, nobody named (28 Sep, live: it went to small talk, "Haan sir,
  //   part number bhej dijiye", with no customer at all). The customer the
  //   desk already has in front of it is used - the one being ordered for, or
  //   the one just looked up - and not asked for again; with none, whose.
  if (ORDER_WANT.test(text)) {
    const active = activeCustomer(m.chatId);
    if (active) return reply(t('Order for ' + active.name + ' — send the parts. (For another customer, send their number.)', active.name + ' ka order — parts bataiye. (Kisi aur customer ka ho to uska number bhejiye.)'));
    const known = lastLookedUp(m.chatId);
    if (known && known.id) {
      store.log('sales', m.from + ' wants an order - for ' + known.name + ', the customer just looked up');
      start(m.chatId, [known], takeItems(m.chatId));
      return orderFor(bot, m, await choose(m.chatId, 0), reply, t, t(known.name + ' — the customer we were just on. (For another customer, send their number.)', known.name + ' — jo customer abhi dekha tha. (Kisi aur ka ho to uska number bhejiye.)'));
    }
    sessions.set(m.chatId, { stage: 'askCustomer', items: takeItems(m.chatId), at: Date.now() });
    store.log('sales', m.from + ' wants an order for a customer not yet named');
    return reply(
      t(
        mobileOnly() ? "Which customer is it for? Send the customer's 10-digit mobile number." : "Which customer is it for? Send the customer's phone number or GST number (or their full name).",
        mobileOnly() ? 'Kis customer ke liye? Customer ka 10 digit mobile number bhejiye.' : 'Kis customer ke liye? Customer ka phone number ya GST number bhejiye (ya poora naam).',
      ),
    );
  }

  // 4. "X ka SO bana do".
  const req = parseOrderFor(text);
  if (!req) return false;
  // "Customer ka order punch karna hai": nobody named — ask whose.
  if (isGenericName(req.customer)) {
    sessions.set(m.chatId, { stage: 'askCustomer', items: null, at: Date.now() });
    store.log('sales', m.from + ' wants to order for a customer not yet named');
    return reply(
      t(
        mobileOnly() ? "Which customer is it for? Send the customer's 10-digit mobile number." : "Which customer is it for? Send the customer's phone number or GST number (or their full name).",
        mobileOnly() ? 'Kis customer ke liye? Customer ka 10 digit mobile number bhejiye.' : 'Kis customer ke liye? Customer ka phone number ya GST number bhejiye (ya poora naam).',
      ),
    );
  }
  let found;
  try {
    found = mobileOnly() ? await customersFor(req.customer) : await findCustomers(req.customer);
  } catch (e) {
    store.log('sales', 'customer search failed: ' + String((e && e.message) || e).slice(0, 140));
    if (req.weak) return false;
    return reply(t("I can't open the customer list right now - try again in a minute?", 'Customer list abhi khul nahi rahi - ek minute mein phir bhejiye?'));
  }
  if (!found.total) {
    if (req.weak) return false;
    if (found.needMobile) {
      sessions.set(m.chatId, { stage: 'askCustomer', items: req.items || takeItems(m.chatId), at: Date.now() });
      store.log('sales', m.from + ' named "' + req.customer + '" - customers are searched by mobile only');
      return reply(askMobile(t));
    }
    return reply(
      t(
        "Couldn't find a customer called \"" + req.customer + '" - can you give me a bit more of the name?',
        '"' + req.customer + '" naam se koi customer nahi mila - naam thoda aur bataiye?',
      ),
    );
  }
  // "punch this order for Kalra Motors" right after an analysis for Kalra
  // Motors: the order IS that analysis - the part and quantity just priced,
  // for the customer already picked by it. One check comes back before
  // anything is punched, and the yes to it goes through the normal confirm.
  const d = discussingMap.get(m.chatId);
  if (!req.items && d && d.part && d.ctx && Date.now() - d.at <= ACTIVE_TTL_MS && /\b(this|that|ye|yeh|wahi|same|isko|iska)\b/i.test(text)) {
    const same = found.top.find((r) => r.id === d.ctx.buyerId);
    if (same) return punchAnalysed(bot, m, d, reply, t);
  }

  start(m.chatId, found.top, req.items || takeItems(m.chatId));
  store.log('sales', m.from + ' asked to order for "' + req.customer + '": ' + found.total + ' match(es)');
  if (found.top.length === 1) {
    const card = await customerCard(found.top[0], t, { viewer: m.from, chatId: m.chatId });
    return reply(card + '\n\n' + t('Is the order for this customer? (yes / no)', 'Order isi customer ke liye hai? (haan / nahi)'));
  }
  const listed = found.top.map((r, i) => i + 1 + '. ' + label(r)).join('\n');
  const more =
    found.total > found.top.length
      ? t('\n...and a few more - give me a bit more of the name.', '\n...aur bhi hain, thoda poora naam bata dijiye.')
      : '';
  return reply(t('Which one?\n' + listed + more, 'Kaunsa wala?\n' + listed + more));
}

// Tests only.
function _resetDirectory() {
  sessions.clear();
  discussingMap.clear();
  lastLists.clear();
  lookedUp.clear();
}

// NO SUCH CUSTOMER: ASKED, NOT TOLD WHAT TO TYPE (29 Sep, live: Nirmal answered
// 'Naya account kholna hai to "customer bana do" likhiye' with "Ha", and got
// small talk). The question is remembered with the number, so a yes in any
// words opens the account form for it (customerBot, createAsk).
function askToOpen(m, what, key, t) {
  const phone = key && key.phone ? '91' + String(key.phone).replace(/\D/g, '').slice(-10) : null;
  const question = t(`No customer on the portal with ${what}. Shall I open a new account for them? (yes / no)`, `${what} pe portal mein koi customer nahi mila. Iska naya account khol dun? (haan / nahi)`);
  require('./chatState').slot('createAsk').set(m.chatId, { at: Date.now(), phone, question });
  return question;
}

module.exports = {
  _enrich: enrich,
  _ctxFor: ctxFor,
  _words: words,
  _editDistance: editDistance,
  _isGenericWord: isGenericWord,
  activate,
  orderAsked,
  customerCard,
  customerBrief,
  collectionDaysOf,
  findKeyIn,
  lastLookedUp,
  rememberLookedUp,
  readCustomerKey,
  mobileOnly,
  askMobile,
  findByKey,
  holdItems,
  takeItems,
  heldCount,
  isSalesPerson,
  parseOrderFor,
  findCustomers,
  match,
  label,
  activeCustomer,
  start,
  choose,
  discussing,
  parseAbout,
  prettyPartName,
  precheck,
  analyseLines,
  session,
  clear,
  readChoice,
  draftAsk,
  whenBlocked,
  afterPunch,
  handle,
  // The staff assistant's own tools (agent/tools/staffOrders) send these.
  sendLedgerPdf,
  LEDGER_SHARED,
  sendInvoicePdf,
  withOdooPartner,
  _resetDirectory,
};
