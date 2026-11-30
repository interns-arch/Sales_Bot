'use strict';
// change_customer_agent — a customer's agent changed from WhatsApp by Prateek Sir, done on the Dealer Portal with his
// Super Admin login (founder, 30 Nov: "i want using prateek sir number and super admin login can he mapped agent by
// its own through bot" -> "Yes, build it").
//
//   1. He names the customer and the new agent (and the reason). Several fit -> he is shown them and picks; never a
//      guess. A preview comes back with its own id: "OK MAP-12" makes it, "NO MAP-12" drops it.
//   2. His OK: the mapping is written directly on the Super Admin login — the Agent and its group label, no approval
//      request (founder, 30 Nov) — and read back; only if the portal will not take that, the portal's data change
//      request approved at once on the same login (agentChange.send / approveNow). He is told it changed only when
//      the portal shows the new agent; it is kept on the dashboard's Agent mapping requests. The agents are told.
// Only the numbers in AGENT_MAPPERS (default Prateek Sir) may do it, and only with the Super Admin login set.
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');

const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const pending = require('../../core/chatState').slot('agentMapping.pending', { maxAgeMs: 2 * 60 * 60 * 1000 }); // chatId -> preview
const mappers = () => String(process.env.AGENT_MAPPERS || '919999492550').split(',').map(ten).filter((p) => p.length === 10);
const pretty = (p) => (ten(p).length === 10 ? '+91 ' + ten(p).slice(0, 5) + ' ' + ten(p).slice(5) : '');

// WHO HE NAMED, among the WHOLE sales team — those with a portal login and those without (founder, 30 Nov; live,
// MAP-1: "shubham maurya" became "shubham singh rajput", the only Shubham with a login, and Customer Testing went to
// the wrong agent). Every word he wrote must be in the name; one fits but has no portal login -> said so, never
// another person instead. -> { all, hits, noLogin }
function agentMatches(name, said = '') {
  const all = require('../../core/agentChange').agents();
  const team = require('../../core/salesAgents').list().filter((a) => a.salesTeam).map((a) => ({ phone: a.phone, name: a.name || a.username, login: a.username || null }));
  const q = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!q) return { all, hits: [] };
  const d = q.replace(/\D/g, '');
  // The words of HIS message that name someone on the team, too: the model may pass only "shubham".
  const fromHim = String(said || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 4 && team.some((a) => String(a.name || '').toLowerCase().split(/\s+/).includes(w)));
  const words = [...new Set([...q.split(' ').filter((w) => w.length >= 3), ...fromHim])];
  const fits = (a) => String(a.name || '').toLowerCase() === q || String(a.login || '').toLowerCase() === q || (d.length >= 10 && ten(a.phone) === d.slice(-10)) || (words.length && words.every((w) => `${a.name} ${a.login || ''}`.toLowerCase().includes(w)));
  const teamHits = team.filter(fits);
  const noLogin = teamHits.filter((a) => !a.login);
  const hits = all.filter((a) => teamHits.some((x) => ten(x.phone) === ten(a.phone)));
  return { all, hits: noLogin.length ? [] : hits, noLogin, teamHits };
}

const changeCustomerAgent = tool(
  async ({ customer, accountId, agent, reason, requestId, decision }, config) => {
    const c = (config && config.configurable) || {};
    const bot = c.bot || null;
    const chatId = c.chatId || (c.message && c.message.chatId) || null;
    const me = ten(c.phone || (c.message && c.message.from) || chatId);
    const portal = require('../../integrations/dealerPortal');
    if (!mappers().includes(me)) return JSON.stringify({ done: false, say: 'Customer ka agent sirf Prateek Sir badal sakte hain.' });
    if (!portal.hasApprover()) return JSON.stringify({ done: false, say: 'Abhi Super Admin login set nahi hai — agent Dealer Portal pe hi badliye.' });
    const ac = require('../../core/agentChange');

    // HIS ANSWER TO THE PREVIEW (OK / NO MAP-…), in this message.
    const p = pending.get(chatId);
    if (decision) {
      const said = String((c.message && c.message.body) || '');
      const id = String(requestId || (said.match(/\bMAP-\d+\b/i) || [])[0] || '').toUpperCase();
      if (!p || p.id !== id || !new RegExp(`\\b${id}\\b`, 'i').test(said)) return JSON.stringify({ done: false, nextStep: p ? `Nothing changed. Show the preview again and ask him to reply OK ${p.id}.` : 'Nothing is waiting: ask him which customer and which agent.' });
      if (decision === 'no') {
        pending.delete(chatId);
        store.log('agents', `${id}: dropped by ${me}`);
        return JSON.stringify({ done: true, say: `${id} chhod diya — agent nahi badla.` });
      }
      pending.delete(chatId);
      // DIRECTLY ON THE MAPPING, no approval request (founder, 30 Nov: "using super admin so no approval needed to map
      // agent"): the Agent and its group label written on the Super Admin login, then read back. Only if the portal
      // will not take that is the old way tried — a change request approved at once on the same login.
      const isNow = async () => {
        const row = await portal.agentMappingOf(p.accountId, p.customer).catch(() => null);
        return Boolean(row && String(row.Agent || '').toLowerCase() === String(p.login).toLowerCase());
      };
      let ref = null;
      let direct = false;
      try {
        await portal.setAgentGroup(p.accountId, p.agentName, p.agentPhone, { login: p.login });
        direct = await isNow();
      } catch (e) {
        store.log('agents', `${p.id}: direct mapping refused — ${String((e && e.message) || e).slice(0, 160)}; trying a change request`);
      }
      if (direct) {
        ref = ac.recordDirect({ accountId: p.accountId, customer: p.customer, from: p.from, agent: p.agentName, agentPhone: p.agentPhone, login: p.login, reason: p.reason, by: 'Prateek Sir' }).id;
        try {
          require('../../core/agentMap').note(p.accountId, p.agentName, p.agentPhone);
          require('../../core/customerAgent')._forget(p.accountId);
        } catch (_) {
          /* read from the portal next time */
        }
      } else {
        const sent = await ac.send({ accountId: p.accountId, agentPhone: p.agentPhone, reason: p.reason, by: 'Prateek Sir (WhatsApp)' });
        if (!sent.ok) return JSON.stringify({ done: false, say: `Agent nahi badla — ${require('../../core/portalWhy').plainWhy(sent.why).hi || 'Dealer Portal ne nahi liya'}.` });
        const r = await ac.approveNow(sent.request, { by: 'Prateek Sir' });
        if (!r.ok) return JSON.stringify({ done: false, say: `Request ${sent.request.id} Dealer Portal pe ban gayi, par abhi approve confirm nahi hua — portal pe Agent mapping requests mein approve kar dijiye.` });
        ref = sent.request.id;
      }
      const sent = { request: { id: ref } };
      // Told: the new agent, and the one it was with.
      const tell = async (phone, text) => {
        if (!bot || !bot.transport || ten(phone).length !== 10) return;
        try {
          await require('../../core/escalation').ensureWindow(bot.transport, '91' + ten(phone), 'Customer mapping — details follow', p.id).catch(() => {});
          await bot.transport.sendText('91' + ten(phone), text);
        } catch (e) {
          store.log('agents', `${p.id}: could not tell ${phone}: ` + String((e && e.message) || e).slice(0, 80));
        }
      };
      await tell(p.agentPhone, `📌 *${p.customer}* ab aapke customer hain — Dealer Portal pe agent aapka ho gaya.${p.custPhone ? '\nPhone: ' + pretty(p.custPhone) : ''}${p.city ? ' · ' + p.city : ''}`);
      if (p.fromPhone && ten(p.fromPhone) !== ten(p.agentPhone)) await tell(p.fromPhone, `📌 *${p.customer}* ab ${p.agentName} ke customer hain — Dealer Portal pe agent badal gaya.`);
      return JSON.stringify({ done: true, say: `✅ *${p.customer}* ka agent ab *${p.agentName}* hai — Dealer Portal pe badal gaya (${sent.request.id})${p.from ? `, pehle ${p.from} the` : ''}. ${p.agentName} ko bata diya.` });
    }

    // THE PREVIEW. THE REASON IS HIS OWN WORDS OR NONE (founder, 30 Nov; live, MAP-1: "Staff request" was made up):
    // a reason not in what he wrote is not used; the portal keeps a plain note instead.
    const said = String((c.message && c.message.body) || '');
    const own = (r) => {
      const w = String(r || '').toLowerCase().split(/[^a-z0-9]+/).filter((x) => x.length >= 4);
      return w.length && w.some((x) => said.toLowerCase().includes(x)) ? String(r).trim() : null;
    };
    reason = own(reason) || 'Changed by Prateek Sir on WhatsApp';
    await require('../../core/agentMap').ensure().catch(() => null);
    let rows = accountId ? ac.customers(String(accountId), 5).filter((x) => String(x.id) === String(accountId)) : ac.customers(customer, 8);
    if (!rows.length) return JSON.stringify({ done: false, say: `"${customer || accountId}" naam ya number ka koi customer nahi mila — poora naam ya mobile number bhejiye.` });
    if (rows.length > 1) return JSON.stringify({ done: false, several: rows.map((x, i) => ({ n: i + 1, accountId: x.id, name: x.name, phone: x.phone, city: x.city, agentNow: x.agent })), nextStep: 'Several customers fit: show them numbered (name, phone, city, agent now) and ask which; then call again with its accountId.' });
    const cust = rows[0];
    const { all, hits, noLogin, teamHits } = agentMatches(agent, said);
    if ((teamHits || []).length > 1) return JSON.stringify({ done: false, several: teamHits.map((a) => a.name), nextStep: 'Several of our agents fit that name: show him these names and ask which. Never pick one yourself.' });
    if (noLogin && noLogin.length) return JSON.stringify({ done: false, say: `${noLogin.map((a) => a.name).join(', ')} ka Dealer Portal login bot ke paas nahi hai — dashboard pe Sales agents mein unka portal login daal dijiye, phir dobara bhejiye. Kisi aur ko nahi lagaya.` });
    if (!hits.length) return JSON.stringify({ done: false, agents: all.map((a) => a.name), nextStep: 'No sales agent with a portal login matches that name: show him these names and ask which. Never pick someone else.' });
    if (hits.length > 1) return JSON.stringify({ done: false, several: hits.map((a) => a.name), nextStep: 'Several agents fit: ask which one.' });
    const a = hits[0];
    if (cust.agent && [a.name, a.login].map((x) => String(x || '').toLowerCase()).includes(String(cust.agent).toLowerCase())) return JSON.stringify({ done: false, say: `${cust.name} pehle se ${a.name} ke customer hain.` });
    const fromAgent = all.find((x) => [x.name, x.login].map((y) => String(y || '').toLowerCase()).includes(String(cust.agent || '').toLowerCase()));
    const id = 'MAP-' + store.nextSeq('agentMapping');
    pending.set(chatId, { id, accountId: cust.id, customer: cust.name, custPhone: cust.phone, city: cust.city, from: cust.agent || null, fromPhone: fromAgent ? fromAgent.phone : null, agentPhone: a.phone, agentName: a.name, login: a.login, reason: String(reason).trim().slice(0, 300), at: Date.now() });
    store.log('agents', `${id}: ${cust.name} (account ${cust.id}) ${cust.agent || 'no agent'} -> ${a.name} (${a.login}) shown to ${me}, waiting for his OK`);
    const show = [
      `🔁 *Agent change* — ${id}`,
      `Customer: *${cust.name}*${cust.phone ? ' · ' + pretty(cust.phone) : ''}${cust.city ? ' · ' + cust.city : ''}`,
      `Agent now: ${cust.agent || '—'}`,
      `New agent: *${a.name}* (${a.login})`,
      `Reason: ${String(reason).trim().slice(0, 200)}`,
      '',
      `*OK ${id}* — bot aapke Super Admin login se Dealer Portal pe agent seedha badal dega (koi approval request nahi). *NO ${id}* — kuch nahi badlega.`,
    ].join('\n');
    return JSON.stringify({ done: false, show, showRule: `Paste "show" exactly as it is and nothing else. Only after HIS reply says OK ${id} (or NO ${id}), call change_customer_agent with decision "yes" (or "no") and requestId "${id}".` });
  },
  {
    name: 'change_customer_agent',
    description: 'PRATEEK SIR ONLY. Change which sales agent a customer belongs to on the Dealer Portal ("Lakshmi Motor ka agent Shubham kar do", "is customer ko Ronak pe map karo"). First call with the customer (name, number or GST — or accountId once he has picked one), the new agent and the reason: a preview comes back to paste. After his own reply "OK MAP-…" (or "NO MAP-…"), call again with decision and requestId: the change is requested and approved on the portal with the Super Admin login, and read back.',
    schema: z.object({
      customer: z.string().optional().describe("the customer as he named it: name, mobile or GST"),
      accountId: z.number().optional().describe('the portal account id, once he picked one of several'),
      agent: z.string().optional().describe('the new agent, EXACTLY as he wrote it (full name, e.g. "shubham maurya") — never shortened'),
      reason: z.string().optional().describe('why it is changed, ONLY in his own words if he gave one — never make one up'),
      requestId: z.string().optional().describe('the MAP-… id of the preview he answered'),
      decision: z.enum(['yes', 'no']).optional().describe('his answer to the preview: yes for OK MAP-…, no for NO MAP-…'),
    }),
  },
);

module.exports = { changeCustomerAgent, TOOLS: [changeCustomerAgent], _pending: pending, _mappers: mappers };
