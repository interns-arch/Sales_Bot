'use strict';
// A NEW CUSTOMER MADE ON THE DEALER PORTAL (founder, 17 Dec: "create a post api for dealer portal where portal send new
// customer created on dealer portal and customer information"). Chosen the same day: the bot
//   1. knows them at once — a cached "not on the portal" for their number is dropped and the portal asked again, and
//      the account goes into the customer list the name / GST search and the dashboard read (core/agentMap);
//   2. makes their WhatsApp group the way new bills do (core/autoGroup.consider: a dealer with a sales agent, no group
//      yet, within the day's count, else queued for 9 am; AUTO_GROUPS=off stops it);
//   3. tells their sales agent — or, with no agent mapped, the person set for that (core/customerAgent.fallback).
// No message to the customer. Credit terms are never in the agent's message (admins only).
// Each account once: the same account sent again is answered "already" and nothing is done twice.
//
// POST /api/portal/new-customer (console/server mountNotify), the order-status key. docs/api/portal-new-customer-api.md.
// PORTAL_NEW_CUSTOMER=off: accepted and kept, nothing else done.
const store = require('../store');
const chatState = require('./chatState');

const seen = chatState.slot('portal.newCustomers', { maxAgeMs: 400 * 24 * 60 * 60 * 1000 });
const on = () => String(process.env.PORTAL_NEW_CUSTOMER || 'on').trim().toLowerCase() !== 'off';

const ten = (p) => String(p == null ? '' : p).replace(/\D/g, '').slice(-10);
const text = (v, n = 120) => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim().slice(0, n));
const first = (o, keys) => {
  for (const k of keys) if (o[k] != null && String(o[k]).trim() !== '') return o[k];
  return null;
};

// The portal's body -> { c } | { error }. Field names as the portal's own customer records have them, with the usual
// other spellings.
function check(body) {
  const b = body && typeof body === 'object' ? body : {};
  const id = Number(first(b, ['buyer_id', 'customer_id', 'dealer_portal_customer_id', 'account_id', 'id']));
  if (!Number.isInteger(id) || id <= 0) return { error: 'buyer_id (the customer account id) is required' };
  const name = text(first(b, ['name', 'customer_name', 'business_name', 'company_name']), 120);
  if (!name) return { error: 'name is required' };
  const raw = first(b, ['mobile', 'mobileno', 'phone', 'mobile_no', 'contact_number']);
  const phone = ten(raw);
  if (phone.length !== 10 || !/^[6-9]/.test(phone)) return { error: 'mobile must be a 10-digit Indian mobile number' };
  const c = {
    id,
    name,
    phone,
    gst: text(first(b, ['gst_no', 'gstin', 'gst']), 20).toUpperCase() || null,
    contact: text(first(b, ['contact_person', 'contact_name', 'owner_name']), 80) || null,
    email: text(first(b, ['email']), 120) || null,
    address: text(first(b, ['address', 'billing_address']), 300) || null,
    city: text(first(b, ['city']), 60) || null,
    state: text(first(b, ['state', 'state_name']), 60) || null,
    pin: (String(first(b, ['pincode', 'pin', 'pin_code']) || '').match(/\b[1-9]\d{5}\b/) || [])[0] || null,
    branchId: Number(first(b, ['home_branch_dealer_id', 'branch_id', 'home_branch_id'])) || null,
    agentLogin: text(first(b, ['agent', 'agent_login', 'achead2name', 'sales_agent']), 60) || null,
    agentPhone: ten(first(b, ['agent_mobile', 'agent_phone'])) || null,
    groupName: text(first(b, ['group_name']), 80) || null,
    createdBy: text(first(b, ['created_by', 'created_by_name']), 60) || null,
    createdAt: text(first(b, ['created_at']), 40) || null,
  };
  if (c.gst && !/^\d{2}[A-Z0-9]{13}$/.test(c.gst)) c.gst = null;
  return { c };
}

const already = (id) => seen.has(String(id));

// The customer list the name / GST search and the dashboard read, with this account in it now (not at the next read).
function intoList(c) {
  try {
    require('./agentMap').addAccount({
      id: c.id,
      name: c.name,
      mobile: c.phone,
      gst_no: c.gst,
      address: c.address,
      city: c.city,
      state_name: c.state,
      group_name: c.groupName,
      achead2name: c.agentLogin,
    });
  } catch (e) {
    store.log('new-customer', `${c.name} (${c.id}): not added to the customer list — ` + String((e && e.message) || e).slice(0, 80));
  }
}

const groupWords = {
  made: 'WhatsApp group made',
  queued: 'WhatsApp group queued (made in working hours, at most 15 a day)',
  linked: 'already has a WhatsApp group',
  'linked now': 'linked to the WhatsApp group their number is in',
  dummy: 'no group — the number looks like a placeholder',
  'no agent': 'no group — no sales agent mapped',
  off: 'no group — automatic groups are off',
};

function agentText(c, { group, fallback }) {
  return [
    `🆕 *New customer on the Dealer Portal*${fallback ? ' — no sales agent mapped' : ''}`,
    `*${c.name}* (account ${c.id})`,
    `Phone: +91 ${c.phone}`,
    c.contact ? `Contact: ${c.contact}` : null,
    c.gst ? `GST: ${c.gst}` : null,
    [c.city, c.state].filter(Boolean).length ? `Place: ${[c.city, c.state].filter(Boolean).join(', ')}` : null,
    c.createdBy ? `Created by: ${c.createdBy}` : null,
    groupWords[group] ? groupWords[group] + '.' : null,
    fallback ? 'Please get an agent mapped on the portal.' : null,
  ]
    .filter(Boolean)
    .join('\n');
}

// deps (tests): { resolve, agentFor, fallback, consider, send }
async function onNew(bot, c, deps = {}) {
  const key = String(c.id);
  if (already(c.id)) return 'already';
  seen.set(key, { at: new Date().toISOString(), name: c.name, phone: c.phone, gst: c.gst, state: 'received' });
  store.log('new-customer', `${c.name} (${c.id}, +91 ${c.phone}) created on the Dealer Portal${c.createdBy ? ' by ' + c.createdBy : ''}`);
  if (!on()) {
    seen.set(key, { ...seen.get(key), state: 'kept (PORTAL_NEW_CUSTOMER=off)' });
    return 'kept';
  }

  // 1. Known at once.
  const customers = require('./customers');
  customers.forget(c.phone);
  try {
    require('./customerAgent')._forget(c.id);
  } catch (_) {
    /* a cache only */
  }
  intoList(c);
  const who = await (deps.resolve || customers.resolve)(c.phone).catch(() => null);
  if (who && who.found && Number(who.buyerId) !== c.id) store.log('new-customer', `${c.name} (${c.id}): their number resolves to account ${who.buyerId} on the portal`);
  if (!(who && who.found)) store.upsertCustomer('91' + c.phone, c.name);

  // 2. Their group.
  const group = await (deps.consider || require('./autoGroup').consider)({ accountId: c.id, name: c.name, phone: c.phone, branchId: c.branchId || (who && who.branchId) || null }, 'Dealer Portal new customer').catch(() => 'error');

  // 3. Their agent, or the no-agent person.
  let agent = await (deps.agentFor || require('./customerAgent').agentFor)(c.id, c.name).catch(() => null);
  if (!agent && c.agentPhone) agent = { name: c.agentLogin || 'Agent', phone: '91' + c.agentPhone };
  const fallback = !agent;
  const to = agent || (deps.fallback || require('./customerAgent').fallback)();
  let told = false;
  if (to && to.phone) {
    const msg = agentText(c, { group, fallback });
    try {
      if (deps.send) await deps.send(to.phone, msg);
      else {
        await require('./escalation').ensureWindow(bot.transport, to.phone, `New customer ${c.name} — details follow`, 'New customer').catch(() => {});
        await bot.transport.sendText(to.phone, msg);
      }
      told = true;
    } catch (e) {
      store.log('new-customer', `${c.name} (${c.id}): ${to.name || to.phone} not told — ` + String((e && e.message) || e).slice(0, 80));
    }
  }
  seen.set(key, { ...seen.get(key), state: 'done', group, agent: to ? to.name || to.phone : null, agentTold: told, noAgent: fallback });
  store.log('new-customer', `${c.name} (${c.id}): group ${group}; ${fallback ? 'no agent — ' : 'agent '}${to ? to.name || to.phone : 'nobody'} ${told ? 'told' : 'NOT told'}`);
  return 'done';
}

module.exports = { check, onNew, already, agentText, _seen: seen };
