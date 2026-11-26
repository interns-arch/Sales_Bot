'use strict';
// WHO APPROVES WHAT, SET ON THE DASHBOARD (founder, 17 Nov: "i want to make a category of approval who get approval of
// which category ... i can add number of person who approved and also who get only notification when approval
// approved or rejected. i can create new category and sub category of that category and specfiy who approve that sub
// category").
//
// Categories, each with approvers (may say OK / NO) and notify (told of the request's decision, nothing to answer),
// and sub-categories with their own. A sub-category with no approvers uses its category's; the same for notify.
//
// Built in, and wired to the bot:
//   customer_creation — subs "agent" (an agent opened it) and "customer" (the customer opened their own)
//   discount          — discounts and collection-day changes
//   loss_billing      — subs "agent" (an agent's order) and "customer" (the customer's own order)
//   credit_control    — an order over the credit limit (CRX-)
// A sub-category the dashboard adds under a built-in category may name agents: their requests go to its approvers
// (the old APPROVERS_FOR_AGENT — Himanshu > Prateek Sir — is one of these). A new category is kept and shown, but
// nothing in the bot raises it until it is wired to a kind of request.
//
// Customer creation also keeps `tez`: the Tez ERP creation team (founder, 17 Nov: "in approval categories under customer
// creation also has tez creation message as bot send vivek, shubham rajput, alam sir about the create customer msg and on
// reply ok or reject and it update on dashboard"). They get the new-customer card once it is approved and answer
// "OK WA-…" (made on Tez ERP) or "NO WA-… reason" (customerBot.handleTezDone). Not approvers: they decide nothing here.
//
// Until the dashboard saves, everything comes from the .env lists as before, so nothing changes on deploy.
// Saved in DATA_DIR/approval-routes.json.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'approval-routes.json');
const ten = (p) => String(p || '').split('@')[0].replace(/\D/g, '').slice(-10);
const norm = (p) => (ten(p).length === 10 ? '91' + ten(p) : '');
const filled = (o) => (o && Object.keys(o).length ? o : null);
const clean = (o) => {
  const out = {};
  for (const [p, n] of Object.entries(o || {})) if (norm(p)) out[norm(p)] = String(n || '').trim() || '+' + norm(p);
  return out;
};

const BUILT_IN = {
  customer_creation: { name: 'Customer creation', subs: { agent: 'By sales agent', customer: 'By customer himself' } },
  discount: { name: 'Discount setup', subs: {} },
  loss_billing: { name: 'Loss billing', subs: { agent: 'Agent order (agent punched for the customer)', customer: 'Customer direct order' } },
  credit_control: { name: 'Credit control', subs: {} },
  // A part's discount for every customer, from the dashboard's Bulk discount (founder, 19 Nov: "first approval goes to
  // approver which is select ... after that ... when he approve on whatsapp then only goes on super admin").
  universal_discount: { name: 'Universal discount (all customers)', subs: {} },
  // NOTIFICATION ONLY, NOTHING TO APPROVE (founder, 23 Nov: "if it written as return on bill bot send this to informer
  // ... i select who get which return part notification under approval categroy tab"). The category's list hears of
  // every return marked on a signed bill (core/billReturns); a sub-category names brands and/or agents, and its list
  // hears of the returns of those brands' parts / those agents' customers.
  return_parts: { name: 'Returns marked on signed bill', subs: {}, notifyOnly: true },
  // WHO HANDLES A CUSTOMER'S ENQUIRY (founder, 26 Nov: "in approval category tile on dashboard add option of customer
  // enquiry escaltion flow, so i can set from frontend who handle customer enquiry"). One person each — the bot reads
  // the answers from that one number:
  //   no_agent  an enquiry (ENQ-…) of a customer with no agent mapped (else Ronak, customerAgent.fallback)
  //   parts     a part question the bot cannot answer (else ESCALATION_NUMBER, Prateek Sir)
  //   voice     a voice note the bot cannot read (else VOICE_ESCALATION_NUMBER)
  // A customer with an agent mapped still goes to that agent. Until saved, everything stays as the .env has it.
  customer_enquiry: { name: 'Customer enquiry (who handles it)', subs: { no_agent: 'Enquiry of a customer with no agent mapped', parts: 'Part questions the bot cannot answer', voice: 'Voice notes the bot cannot read' }, handlerOnly: true },
};
// The .env helpers, as they were when the bot started — what a cleared Customer enquiry goes back to.
const ENV_HELPER = { parts: config.escalationNumber, voice: config.voiceEscalationNumber };

let base = null; // the .env lists, read once
function staffName(p) {
  try { return require('./staffDirectory').whoIsSync(norm(p)).name || null; } catch (_) { return null; }
}
// "919999492550:Prateek Sir,91…" -> { phone: name }
function listOf(v) {
  const out = {};
  for (const x of String(v || '').split(',')) {
    const [num, ...rest] = x.split(':');
    if (norm(num)) out[norm(num)] = rest.join(':').trim() || '+' + norm(num);
  }
  return out;
}
function defaults() {
  if (base) return base;
  const c = config.creation || {};
  const credit = {};
  for (const x of String(process.env.CREDIT_EXCEPTION_TO || '919999492550:Prateek Sir').split(',')) {
    const [num, ...rest] = x.split(':');
    if (norm(num)) credit[norm(num)] = rest.join(':').trim() || 'Prateek Sir';
  }
  const heads = clean(c.approvers);
  const agentSubs = () => {
    const out = {};
    for (const [agent, who] of Object.entries(c.approversForAgent || {})) {
      let name = null;
      try { name = require('./salesAgents').nameOf(agent); } catch (_) {}
      name = name || (c.team || {})[agent] || '+' + agent;
      out['agent-' + ten(agent)] = { name: `${name}'s requests`, agents: [norm(agent)], approvers: clean(who), notify: {} };
    }
    return out;
  };
  base = {
    customer_creation: {
      name: BUILT_IN.customer_creation.name,
      builtIn: true,
      approvers: {},
      notify: clean(c.accountDecisionNotify),
      tez: clean(c.accountCreatedTeam),
      subs: {
        agent: { name: BUILT_IN.customer_creation.subs.agent, builtIn: true, approvers: clean(filled(c.accountApprovers) || heads), notify: {} },
        customer: { name: BUILT_IN.customer_creation.subs.customer, builtIn: true, approvers: clean(filled(c.selfAccountApprovers) || filled(c.accountApprovers) || heads), notify: {} },
        ...agentSubs(),
      },
    },
    discount: { name: BUILT_IN.discount.name, builtIn: true, approvers: clean(filled(c.discountApprovers) || heads), notify: clean(c.discountSetupNotify), subs: agentSubs() },
    // Until set on the dashboard: the discount approvers.
    universal_discount: { name: BUILT_IN.universal_discount.name, builtIn: true, approvers: clean(filled(c.discountApprovers) || heads), notify: clean(c.discountSetupNotify), subs: {} },
    loss_billing: {
      name: BUILT_IN.loss_billing.name,
      builtIn: true,
      approvers: clean((config.lossBilling || {}).approvers),
      notify: {},
      subs: {
        agent: { name: BUILT_IN.loss_billing.subs.agent, builtIn: true, approvers: {}, notify: {} },
        customer: { name: BUILT_IN.loss_billing.subs.customer, builtIn: true, approvers: {}, notify: {} },
      },
    },
    credit_control: { name: BUILT_IN.credit_control.name, builtIn: true, approvers: credit, notify: {}, subs: {} },
    return_parts: { name: BUILT_IN.return_parts.name, builtIn: true, approvers: {}, notify: clean(listOf(process.env.RETURN_NOTIFY_NUMBERS)), subs: {} },
    customer_enquiry: (() => {
      const one = (p, fallbackName) => (norm(p) ? { [norm(p)]: staffName(p) || fallbackName } : {});
      let fb = {};
      try { const f = require('./customerAgent').fallback(); fb = one(f.phone, f.name); } catch (_) {}
      const parts = one(ENV_HELPER.parts, 'Prateek Sir');
      return {
        name: BUILT_IN.customer_enquiry.name,
        builtIn: true,
        approvers: parts,
        notify: {},
        subs: {
          no_agent: { name: BUILT_IN.customer_enquiry.subs.no_agent, builtIn: true, approvers: fb, notify: {} },
          parts: { name: BUILT_IN.customer_enquiry.subs.parts, builtIn: true, approvers: parts, notify: {} },
          voice: { name: BUILT_IN.customer_enquiry.subs.voice, builtIn: true, approvers: one(ENV_HELPER.voice, 'Prateek Sir'), notify: {} },
        },
      };
    })(),
  };
  return base;
}

let saved; // undefined = not read; null = no file
function read() {
  if (saved !== undefined) return saved;
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8')).categories || null;
  } catch (_) {
    saved = null;
  }
  return saved;
}

// Every category, as the bot uses it now: the saved one, else the .env default. Built-in names and subs are kept.
function all() {
  const d = defaults();
  const s = read() || {};
  const out = {};
  for (const key of [...Object.keys(d), ...Object.keys(s).filter((k) => !d[k])]) {
    const c = s[key] || d[key];
    const subs = { ...(c.subs || {}) };
    if (BUILT_IN[key]) for (const [sk, sn] of Object.entries(BUILT_IN[key].subs)) if (!subs[sk]) subs[sk] = { name: sn, builtIn: true, approvers: {}, notify: {} };
    for (const [sk, sub] of Object.entries(subs)) subs[sk] = { ...sub, builtIn: Boolean(BUILT_IN[key] && BUILT_IN[key].subs[sk]), name: (BUILT_IN[key] && BUILT_IN[key].subs[sk]) || sub.name || sk, approvers: sub.approvers || {}, notify: sub.notify || {}, agents: sub.agents || [], brands: sub.brands || [] };
    out[key] = { ...c, key, builtIn: Boolean(BUILT_IN[key]), wired: Boolean(BUILT_IN[key]), notifyOnly: Boolean(BUILT_IN[key] && BUILT_IN[key].notifyOnly), handlerOnly: Boolean(BUILT_IN[key] && BUILT_IN[key].handlerOnly), name: (BUILT_IN[key] && BUILT_IN[key].name) || c.name || key, approvers: c.approvers || {}, notify: c.notify || {}, subs };
    // The Tez ERP list: saved, else the .env team (a file saved before it existed has none).
    if (key === 'customer_creation') out[key].tez = { ...((c.tez !== undefined ? c.tez : d.customer_creation.tez) || {}) };
  }
  return out;
}

// The Tez ERP creation team: { phone: name }.
function tezTeam() {
  return { ...((all().customer_creation || {}).tez || {}) };
}

// Does this requester match one of the sub-category's agents — any number the agent has had (portal sync).
function isOf(sub, who) {
  const t = ten(who);
  if (t.length !== 10 || !(sub.agents || []).length) return false;
  let mine = [t];
  try { mine = require('./salesAgents').numbersOf(t); } catch (_) {}
  return (sub.agents || []).some((a) => mine.includes(ten(a)));
}

// Who approves and who is told, for one request.
//   sub: 'agent' | 'customer' | a sub key; agent: the agent's number or chat id when an agent raised it.
// -> { approvers: { phone: name }, notify: { phone: name }, category, sub } — empty maps when nothing is set.
function route(category, { sub = null, agent = null } = {}) {
  const c = all()[category];
  if (!c) return { approvers: {}, notify: {}, category, sub: null };
  const own = agent ? Object.entries(c.subs).find(([, s]) => isOf(s, agent)) : null;
  const [sk, s] = own || (sub && c.subs[sub] ? [sub, c.subs[sub]] : [null, null]);
  const subFallback = own && sub && c.subs[sub] ? c.subs[sub] : null; // an agent's own sub with no people of its own
  return {
    approvers: { ...(filled(s && s.approvers) || filled(subFallback && subFallback.approvers) || c.approvers || {}) },
    notify: { ...(filled(s && s.notify) || filled(subFallback && subFallback.notify) || c.notify || {}) },
    category,
    sub: sk,
  };
}
// Everyone who approves anything in a category (for "may this number answer at all").
function approversOf(category) {
  const c = all()[category];
  if (!c) return {};
  return Object.assign({}, c.approvers, ...Object.values(c.subs).map((s) => s.approvers || {}));
}
// RETURNS ON A SIGNED BILL (core/billReturns): is anyone set to be told at all?
function returnAnyone() {
  const c = all().return_parts;
  return Boolean(c && (Object.keys(c.notify).length || Object.values(c.subs).some((s) => Object.keys(s.notify || {}).length)));
}
// Who hears of one bill's returns: the category's list, and every sub-category that covers it — one of its brands among
// the returned parts' brands, and/or the customer's agent among its agents (both, when it names both). A sub-category
// naming neither covers nothing. -> { phone: name }
function returnRecipients({ agent = null, brands = [] } = {}) {
  const c = all().return_parts;
  if (!c) return {};
  const up = (b) => String(b || '').trim().toUpperCase();
  const mine = new Set((brands || []).map(up).filter(Boolean));
  const out = { ...c.notify };
  for (const s of Object.values(c.subs)) {
    const byBrand = (s.brands || []).length ? (s.brands || []).some((b) => mine.has(up(b))) : null;
    const byAgent = (s.agents || []).length ? Boolean(agent) && isOf(s, agent) : null;
    if (byBrand === null && byAgent === null) continue;
    if (byBrand === false || byAgent === false) continue;
    Object.assign(out, s.notify || {});
  }
  return out;
}
function notifyOf(category) {
  const c = all()[category];
  if (!c) return {};
  return Object.assign({}, c.notify, ...Object.values(c.subs).map((s) => s.notify || {}));
}
// Every number in every list, with its name: the team-name list hides these from customers.
function people() {
  const out = {};
  for (const c of Object.values(all())) {
    Object.assign(out, c.notify, c.approvers);
    // The enquiry person for customers with no agent is a sales agent, not management: left to the agents' own names.
    for (const [sk, s] of Object.entries(c.subs)) if (!(c.key === 'customer_enquiry' && sk === 'no_agent')) Object.assign(out, s.notify, s.approvers);
  }
  return out;
}
const nameOf = (phone) => people()[norm(phone)] || null;

const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);

// The dashboard's whole tree. Checked: every number a 10-digit Indian mobile; every built-in category kept with its
// built-in subs; a built-in category or sub with no approver anywhere refused (a request would reach no one).
// -> { ok, categories } | { error }
function save(input, { by = 'dashboard' } = {}) {
  const src = input && typeof input === 'object' ? input.categories || input : null;
  if (!src || typeof src !== 'object') return { error: 'Nothing to save.' };
  const people = (o, where) => {
    const out = {};
    const list = Array.isArray(o) ? o : Object.entries(o || {}).map(([phone, name]) => ({ phone, name }));
    for (const x of list) {
      const p = norm(x && x.phone);
      if (!/^91[6-9]\d{9}$/.test(p)) throw new Error(`${where}: "${(x && x.phone) || ''}" is not a 10-digit mobile number.`);
      out[p] = String((x && x.name) || '').trim().slice(0, 60) || '+' + p;
    }
    return out;
  };
  const out = {};
  try {
    for (const [rawKey, c] of Object.entries(src)) {
      if (!c || typeof c !== 'object') continue;
      const key = BUILT_IN[rawKey] ? rawKey : slug(rawKey || c.name);
      if (!key) continue;
      const name = (BUILT_IN[key] && BUILT_IN[key].name) || String(c.name || '').trim().slice(0, 60);
      if (!name) return { error: 'A category needs a name.' };
      const subs = {};
      for (const [rawSk, s] of Object.entries(c.subs || {})) {
        if (!s || typeof s !== 'object') continue;
        const isBuilt = Boolean(BUILT_IN[key] && BUILT_IN[key].subs[rawSk]);
        const sk = isBuilt ? rawSk : slug(rawSk || s.name);
        const sname = isBuilt ? BUILT_IN[key].subs[sk] : String(s.name || '').trim().slice(0, 60);
        if (!sk || !sname) return { error: `${name}: a sub-category needs a name.` };
        const where = `${name} › ${sname}`;
        const agents = [...new Set((s.agents || []).map((a) => norm(a)).filter(Boolean))];
        for (const a of agents) if (!/^91[6-9]\d{9}$/.test(a)) return { error: `${where}: agent "${a}" is not a 10-digit mobile number.` };
        const brands = [...new Set((Array.isArray(s.brands) ? s.brands : []).map((b) => String(b || '').trim().toUpperCase().slice(0, 40)).filter(Boolean))].slice(0, 50);
        subs[sk] = { name: sname, approvers: people(s.approvers, where + ' approvers'), notify: people(s.notify, where + ' notify'), agents, ...(brands.length ? { brands } : {}) };
      }
      const cat = { name, approvers: people(c.approvers, name + ' approvers'), notify: people(c.notify, name + ' notify'), subs };
      if (key === 'customer_creation') cat.tez = people(c.tez, name + ' Tez ERP creation');
      if (BUILT_IN[key] && BUILT_IN[key].handlerOnly) {
        // One person per list: the answers are read from that one number. Nobody is told of anything here.
        cat.notify = {};
        for (const sub of Object.values(subs)) sub.notify = {};
        for (const [where, list] of [[name, cat.approvers], ...Object.values(subs).map((s) => [`${name} › ${s.name}`, s.approvers])]) if (Object.keys(list).length > 1) return { error: `${where}: one person only — the bot reads the answers from that one number.` };
      }
      if (BUILT_IN[key] && BUILT_IN[key].notifyOnly) {
        // Nothing to approve: no approvers kept, and no one set is allowed (the bot then tells nobody).
        cat.approvers = {};
        for (const sub of Object.values(subs)) sub.approvers = {};
      } else if (BUILT_IN[key]) {
        for (const sk of Object.keys(BUILT_IN[key].subs)) if (!subs[sk]) subs[sk] = { name: BUILT_IN[key].subs[sk], approvers: {}, notify: {}, agents: [] };
        const none = Object.entries(subs).filter(([, s]) => !Object.keys(s.approvers).length && !Object.keys(cat.approvers).length);
        if (none.length) return { error: `${name} › ${none[0][1].name}: no approver — add one here or on the category, or the request reaches no one.` };
        if (!Object.keys(subs).length && !Object.keys(cat.approvers).length) return { error: `${name}: no approver — the request would reach no one.` };
      }
      out[key] = cat;
    }
  } catch (e) {
    return { error: e.message };
  }
  for (const key of Object.keys(BUILT_IN)) if (!out[key]) return { error: `${BUILT_IN[key].name} cannot be removed.` };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify({ categories: out, at: new Date().toISOString(), by }, null, 1));
  fs.renameSync(file() + '.tmp', file());
  saved = out;
  applyEnquiry();
  store.log('approvals', `approval routing saved from the ${by}: ` + Object.values(out).map((c) => `${c.name} (${Object.keys(c.subs).length} sub)`).join(', '));
  return { ok: true, categories: all() };
}

// Back to the .env lists.
function reset({ by = 'dashboard' } = {}) {
  try { fs.unlinkSync(file()); } catch (_) {}
  saved = null;
  applyEnquiry();
  store.log('approvals', `approval routing reset to the server settings — ${by}`);
  return { ok: true, categories: all() };
}

// A notice to the notify list of a request's decision: nothing to answer. Inside the 24 hours as it is; outside it the
// words in the order_update template (fyi). Never the one who decided, never an approver of it. Never throws.
async function tellDecision(sender, r, label, text, { except = [] } = {}) {
  const skip = new Set([...except, ...Object.keys(r.approvers || {})].map((p) => norm(p)));
  let told = 0;
  for (const p of Object.keys(r.notify || {})) {
    if (skip.has(norm(p))) continue;
    try {
      await require('./fyi').toOne(sender, p, label, text);
      told++;
    } catch (e) {
      store.log('approvals', `${label}: notice to ${p} failed: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  return told;
}

// WHO HANDLES ONE KIND OF CUSTOMER ENQUIRY, as saved on the dashboard: { phone, name } — or null when nothing is saved
// (the caller keeps its .env person). The sub-category's person, else the category's.
function enquiryHandler(sub) {
  const s = read();
  if (!s || !s.customer_enquiry) return null;
  const r = route('customer_enquiry', { sub });
  const [phone, name] = Object.entries(r.approvers)[0] || [];
  return phone ? { phone, name: name || '+' + phone } : null;
}
// The parts / voice helper numbers the whole bot reads (config.escalationNumber, config.voiceEscalationNumber): the
// dashboard's, else the .env's. Run at load, on save and on reset.
function applyEnquiry() {
  try {
    const parts = enquiryHandler('parts');
    const voice = enquiryHandler('voice');
    config.escalationNumber = parts ? parts.phone : ENV_HELPER.parts;
    config.voiceEscalationNumber = voice ? voice.phone : ENV_HELPER.voice;
  } catch (e) {
    store.log('approvals', 'enquiry handlers not applied: ' + String((e && e.message) || e).slice(0, 100));
  }
}
applyEnquiry();

module.exports = { enquiryHandler, applyEnquiry, all, route, approversOf, notifyOf, returnAnyone, returnRecipients, people, nameOf, tezTeam, save, reset, tellDecision, BUILT_IN, _reset: () => { base = null; saved = undefined; } };
