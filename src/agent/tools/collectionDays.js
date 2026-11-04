'use strict';
// AN AGENT ASKS TO CHANGE A CUSTOMER'S COLLECTION DAYS (founder, 13 Oct).
// send:false shows what would change; send:true files CLD-xxxx and sends it
// to Arun Sir. Nothing changes on the portal until his OK
// (customerBot.decideCollectionDays).
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');
const config = require('../../config');
const collectionDays = require('../../core/collectionDays');

const changeCollectionDays = tool(
  async ({ customer, accountId, days, send }, cfg) => {
    const c = (cfg && cfg.configurable) || {};
    const bot = c.bot;
    if (!bot) return JSON.stringify({ sent: false, error: 'not available here' });
    const n = Math.round(Number(days));
    if (!(n >= collectionDays.MIN_DAYS && n <= collectionDays.MAX_DAYS)) {
      return JSON.stringify({ sent: false, error: `collection days must be ${collectionDays.MIN_DAYS} to ${collectionDays.MAX_DAYS}` });
    }
    const portal = require('../../integrations/dealerPortal');
    const salesOrder = require('../../core/salesOrder');

    // WHICH CUSTOMER: an account id from an earlier answer, or their phone,
    // GST number or name — one match only; several are listed back.
    let acc = null;
    if (accountId) {
      acc = await portal.account(accountId).catch(() => null);
      if (!acc) return JSON.stringify({ sent: false, error: 'no account ' + accountId + ' on the portal' });
    } else {
      const q = String(customer || '').trim();
      if (!q) return JSON.stringify({ sent: false, error: 'which customer? give their name, phone or GST number' });
      let rows = [];
      let guessed = false;
      try {
        const digits = q.replace(/\D/g, '');
        if (digits.length >= 10 && digits.length <= 12) rows = await salesOrder.findByKey({ phone: '91' + digits.slice(-10) });
        else if (/^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/i.test(q)) rows = await salesOrder.findByKey({ gst: q.toUpperCase() });
        else {
          // A misspelt name is never acted on: the agent says which one (core/customerMatch).
          const r = await require('../../core/customerMatch').find(q, { phone: cfg && cfg.configurable && cfg.configurable.phone });
          rows = r.top || [];
          guessed = !r.exact;
        }
      } catch (e) {
        return JSON.stringify({ sent: false, error: 'the customer list could not be read just now — try again in a minute' });
      }
      rows = (rows || []).slice(0, 8);
      if (!rows.length) return JSON.stringify({ sent: false, error: 'no account matches "' + q + '" — ask for another spelling, the phone or the GST number' });
      if (rows.length > 1 || guessed) {
        return JSON.stringify({ sent: false, choose: rows.map((r) => ({ accountId: r.id, name: r.name, phone: r.mobile || r.phone || null })), note: 'several accounts match: show them numbered, ask which one, then call again with its accountId' });
      }
      acc = rows[0];
    }
    const name = acc.name || 'account ' + acc.id;
    const cc = await portal.creditControl(acc.id).catch(() => null);
    const now = cc && cc.collection_days != null ? Number(cc.collection_days) : null;
    if (now === n) return JSON.stringify({ sent: false, already: true, note: `${name} already has ${n} collection days — nothing to change` });

    if (!send) {
      return JSON.stringify({
        preview: true,
        customer: name,
        accountId: acc.id,
        collectionDaysNow: now,
        asked: n,
        note: 'Show them this (customer, now → asked) and ask "Arun Sir ko approval ke liye bhej dun?". On their yes, call again with send:true and this accountId. Nothing has changed yet.',
      });
    }

    const who = await require('../../core/staffDirectory').whoIs(c.phone).catch(() => null);
    const by = (who && who.name) || (config.creation.team || {})[store.normPhone(c.phone)] || 'Sales team ' + store.normPhone(c.phone);
    const req = collectionDays.file({ accountId: acc.id, customer: name, oldDays: now, newDays: n, by, byPhone: store.normPhone(c.phone), chatId: c.chatId });
    const sent = bot.collectionDaysToApprover ? await bot.collectionDaysToApprover(req).catch(() => null) : null;
    require('../../core/approvalLog').record({ kind: 'collectionDays', id: req.id, event: 'requested', by, customer: name, detail: `${now != null ? now : '—'} → ${n} days` });
    store.log('staff-tools', `${c.chatId}: change_collection_days ${name} ${now} -> ${n} = ${req.id}${sent && sent.reached ? '' : ' (not delivered yet)'}`);
    return JSON.stringify({
      sent: true,
      requestId: req.id,
      approver: (sent && sent.approvers) || 'Arun Sir',
      delivered: Boolean(sent && sent.reached),
      note: 'It is REQUESTED, not changed: tell them it went to Arun Sir as ' + req.id + ' and the portal changes only when he says OK — they will be told here.' + (sent && sent.reached ? '' : ' It could not reach him just now; it goes the moment he next writes to the bot.'),
    });
  },
  {
    name: 'change_collection_days',
    description:
      'Change a customer\'s COLLECTION DAYS (how many days they get to pay each bill) after their account is open. Arun Sir approves every change; nothing changes on the portal before his OK. First call with send:false to see the current and new value and show it; on their yes call again with send:true. Credit days are always 1 and are not this.',
    schema: z.object({
      customer: z.string().optional().describe('the customer: their name, phone number or GST number, as written'),
      accountId: z.number().int().optional().describe('the account id, when an earlier answer listed several and they picked one'),
      days: z.number().describe(`the new collection days, ${collectionDays.MIN_DAYS} to ${collectionDays.MAX_DAYS}`),
      send: z.boolean().optional().describe('false (default): only show what would change; true: send it to Arun Sir for approval'),
    }),
  },
);

module.exports = { changeCollectionDays, TOOLS: [changeCollectionDays] };
