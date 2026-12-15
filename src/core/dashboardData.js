'use strict';
// THE DASHBOARD'S DATA (founder, 26 Sep): customers created, orders placed,
// discounts and payments — who asked, who approved, where each one stands.
//
// Two sources: the approval log (every request to a Sales Head / the
// accountant and every decision, core/approvalLog, backfilled from the chat
// log by scripts/backfill-approvals.js) and the orders the bot keeps.
const store = require('../store');
const approvalLog = require('./approvalLog');

const phoneOf = (chatId) => String(chatId || '').split('@')[0];

// Who someone is, by number: a Sales Head, a sales-team agent, or a customer.
function whoIs(phone) {
  const config = require('../config');
  const p = store.normPhone(phone);
  if (!p) return null;
  const approver = (config.creation.approvers || {})[p];
  if (approver) return approver;
  const agent = (config.creation.team || {})[p];
  if (agent) return agent;
  if ((config.salesTeamNumbers || []).includes(p)) return 'Sales team ' + p;
  if ((config.adminNumbers || []).includes(p)) return 'Admin ' + p;
  return null;
}

// Events grouped by request, in time order.
function grouped(events) {
  const by = new Map();
  for (const e of events) {
    const k = e.kind + ':' + e.id;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(e);
  }
  return by;
}

function customers(events) {
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'account'))) {
    const req = list.find((e) => e.event === 'requested') || {};
    const last = list[list.length - 1];
    const done = list.find((e) => e.event === 'approved');
    const rej = list.find((e) => e.event === 'rejected');
    // Made on Tez ERP too, by the Tez Expert who said "done" (founder, 6 Oct).
    const tez = list.find((e) => e.event === 'tez created');
    // NOT MADE ON TEZ ERP (17 Nov): the Tez person's NO and reason, unless an OK came after.
    const tezNo = tez ? null : [...list].reverse().find((e) => e.event === 'tez rejected') || null;
    // Every event's facts, the later ones winning — a request that never got
    // past "no GST, OK given" has its number only on that event (dashboard
    // showed three such rows with no name, 16 Oct).
    const facts = {};
    for (const e of [...list.filter((x) => x !== req && x !== rej && x !== done), req, rej || {}, done || {}]) for (const [k, v] of Object.entries(e)) if (v !== null && v !== undefined && v !== '') facts[k] = v;
    // OK given to go on without GST, but the form was never finished.
    const waivedOnly = !done && !rej && !list.some((e) => e.event === 'requested') && list.some((e) => e.event === 'gst waived');
    out.push({
      id: last.id,
      requestedAt: req.at || (done && done.at) || list[0].at,
      decidedAt: (done || rej || {}).at || null,
      status: done ? 'created' : rej ? 'rejected' : waivedOnly ? 'no GST OK — form not finished' : 'waiting for approval',
      customer: facts.customer || (facts.phone ? facts.phone + (rej && rej.note === 'GST review' ? ' (GST not verified)' : waivedOnly ? ' (no GST)' : '') : null),
      phone: facts.phone || null,
      gst: facts.gst || null,
      businessType: facts.businessType || null,
      contactPerson: facts.contactPerson || null,
      contactPhone: facts.contactPhone || null,
      email: facts.email || null,
      address: facts.address || null,
      dob: facts.dob || null,
      bank: facts.bank || null,
      location: facts.location || null,
      agentPhone: facts.agentPhone || null,
      homeBranch:
        facts.homeBranch ||
        (facts.address ? require('./dataEntryRequests').branchName(require('./dataEntryRequests').branchFor({ address: facts.address })) : null),
      openedBy: facts.openedBy || req.by || null,
      approvedBy: done ? done.by : null,
      rejectedBy: rej ? rej.by : null,
      portalLogin: facts.username || null,
      odooPartner: facts.odooPartner || null,
      note: rej && rej.note ? rej.note : null,
      tezCreatedBy: tez ? tez.by : null,
      tezCreatedAt: tez ? tez.at : null,
      tezRejectedBy: tezNo ? tezNo.by : null,
      tezRejectedAt: tezNo ? tezNo.at : null,
      tezNote: tezNo ? tezNo.note || null : null,
      tezStatus: tez ? 'on Tez ERP' : tezNo ? 'not made on Tez ERP' : done ? 'not on Tez ERP yet' : null,
    });
    // THE SHOP PHOTO, if kept (core/shopPhotos) — the dashboard offers it.
    out[out.length - 1].hasPhoto = require('./shopPhotos').has(out[out.length - 1]);
    // WAITING, AND THE APPROVER NEVER GOT IT (founder, 29 Sep): Arun Sir had
    // not written to the bot for 24 hours, so WhatsApp refused the request.
    // It goes to him again the moment he writes (customerBot.resendUndelivered).
    const row = out[out.length - 1];
    if (row.status === 'waiting for approval') {
      const dw = require('./deliveryWatch');
      const cfg = require('../config');
      const names = { ...(cfg.creation.approvers || {}), ...(cfg.creation.selfAccountApprovers || {}), ...(cfg.creation.accountApprovers || {}) };
      const missed = dw.undeliveredFor(row.id);
      if (missed.length) {
        const who = missed.map((p) => names[p] || '+' + p).join(', ');
        row.approvalNotDelivered = who;
        row.note = `Approval not delivered to ${who} — WhatsApp needs them to message the bot first (24-hour window). It is sent again as soon as they do.`;
      }
    }
  }
  return out.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

function discounts(events) {
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'discount'))) {
    const req = list.find((e) => e.event === 'requested') || {};
    const done = list.find((e) => e.event === 'approved');
    const rej = list.find((e) => e.event === 'rejected');
    // Since 28 Sep a request goes straight to the portal ("sent to portal",
    // with the rule number); the portal's Super Admin decides it there.
    const sent = [...list].reverse().find((e) => e.event === 'sent to portal');
    out.push({
      id: list[0].id,
      requestedAt: req.at || list[0].at,
      decidedAt: (done || rej || {}).at || null,
      status: done ? 'approved' : rej ? 'rejected' : sent ? 'waiting for Super Admin' : 'waiting for approval',
      portalDetail: sent ? sent.detail : null,
      customer: req.customer || (done && done.customer) || (rej && rej.customer) || null,
      asked: req.detail || null,
      result: (done && done.detail) || (rej && rej.detail) || null,
      createdBy: req.by || null,
      approvedBy: done ? done.by : null,
      rejectedBy: rej ? rej.by : null,
    });
  }
  return out.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

// WHO SENT IT, FROM WHERE, AND WHAT THE PHOTO SAYS (founder, 14 Nov: "dashboard already has payment tab update all
// the info about the payment"). From the payment register (core/paymentRegister: every payment since 14 Nov, with
// its photos), else the request still held (core/payments, 30 days), else nothing.
function paymentFacts(id, regById) {
  const lines = regById.get(id) || [];
  const last = lines[lines.length - 1] || null;
  let req = null;
  try {
    req = require('./payments').find(id);
  } catch (_) {
    req = null;
  }
  const o = (last && last.number != null ? last : null) || (req && req.ocr) || (last || {});
  const chat = (last && last.where && last.where.chatId) || (req && req.chatId) || '';
  const inGroup = last ? last.where && last.where.type === 'group' : /@whapi|@g\.us|@sensibot/.test(chat);
  return {
    sentBy: last && last.sentBy ? last.sentBy.name || nameFor(last.sentBy.phone) : req && req.phone ? nameFor(req.phone) : null,
    sentByPhone: last && last.sentBy ? last.sentBy.phone || null : (req && req.phone) || null,
    sentByRole: last && last.sentBy ? last.sentBy.role || null : req ? (req.byAgent ? 'staff' : 'customer') : null,
    from: last && last.where ? last.where.name || null : chat ? (inGroup ? 'a WhatsApp group' : 'direct chat with the bot') : null,
    fromType: chat || last ? (inGroup ? 'group' : 'direct') : null,
    fromChat: chat || null,
    payKind: o.kind || (req && req.cash ? 'cash' : null),
    paidAmount: o.amount != null ? Number(o.amount) : null,
    txnNo: o.number || null,
    bank: o.bank || null,
    photoDate: o.date || null,
    wrote: (last && last.wrote) || (req && req.claim) || null,
    photos: lines.flatMap((l) => l.photos || []),
  };
}

function payments(events) {
  const out = [];
  const regById = new Map();
  for (const l of require('./paymentRegister').all()) {
    if (!regById.has(l.id)) regById.set(l.id, []);
    regById.get(l.id).push(l);
  }
  for (const [, list] of grouped(events.filter((e) => e.kind === 'payment'))) {
    const req = list.find((e) => e.event === 'requested') || {};
    const claim = list.find((e) => e.event === 'claimed');
    const settled = list.find((e) => e.event === 'settled');
    const last = list[list.length - 1];
    // Who decided it in the collection group, what the photo read, and what is
    // still due after it (founder, 31 Oct).
    const decided = [...list].reverse().find((e) => e.event === 'approved' || e.event === 'rejected');
    const read = [...list].reverse().find((e) => e.ocrAmount != null);
    out.push({
      ...paymentFacts(list[0].id, regById),
      photoAmount: read ? read.ocrAmount : null,
      decision: decided ? decided.event : null,
      decidedBy: decided ? decided.by || null : null,
      decidedAt: decided ? decided.at : null,
      dueAfter: decided && decided.dueAfter != null ? decided.dueAfter : null,
      id: list[0].id,
      at: req.at || list[0].at,
      customer: req.customer || last.customer || null,
      due: req.amount || null,
      detail: req.detail || null,
      status: settled ? 'settled' : last.event === 'rejected' ? 'not received' : claim ? 'checking' : 'waiting for payment',
      checkedBy: list.filter((e) => e.event === 'approved' || e.event === 'rejected').map((e) => e.by).filter(Boolean).join(', ') || null,
      received: list.filter((e) => e.event === 'approved').map((e) => e.detail).filter(Boolean).join('; ') || null,
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// THE REST OF WHAT THE BOT DOES, TRACKED (founder, 5 Oct: "make sure all
// feature tracking are on dashboard"): credit note requests, wrong-MRP
// reports, advance orders, questions put to a person, and every scheduled
// report with whether it reached each recipient.
const nameFor = (phone) => whoIs(phone) || (phone ? '+' + phone : null);

// Every step of a credit note, in order, with who did it (founder, 5 Oct:
// "who reply done every step status shown on dashboard"): asked by the agent
// (by voice note, one message or the short form), each person's copy — sent,
// waiting for them to write, handed over late, refused by WhatsApp — any
// approval, and who marked it done with which CN number.
function creditNotes(events) {
  const dw = require('./deliveryWatch');
  const needsOk = Object.keys(require('../config').creditNoteApprovers || {}).length > 0;
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'creditNote'))) {
    const id = list[0].id;
    const req = list.find((e) => e.event === 'requested') || {};
    const ok = list.find((e) => e.event === 'approved');
    const no = list.find((e) => e.event === 'rejected');
    const issued = list.find((e) => e.event === 'issued');
    const parts = String(req.detail || '').split('; ');
    const via = req.voice ? 'voice note' : req.detail ? 'form' : req.request ? 'message' : null;
    // Each person's copy: its latest state.
    const failedTo = dw.undeliveredFor('notice:cn:' + id);
    const copies = new Map();
    for (const e of list.filter((x) => x.to && ['sent', 'queued', 'delivered late'].includes(x.event))) {
      const prev = copies.get(e.to);
      if (prev && prev.status === 'delivered late') continue;
      copies.set(e.to, { phone: e.to, name: e.toName || nameFor(e.to), role: e.role || null, status: e.event === 'queued' ? 'waiting for them to write' : e.event, at: e.at });
    }
    for (const c of copies.values()) if (c.status !== 'waiting for them to write' && failedTo.includes(c.phone)) c.status = 'not delivered';
    const sentTo = [...copies.values()];
    const steps = [];
    if (req.at) steps.push({ at: req.at, step: 'requested', who: req.by || null, note: via ? 'by ' + via : null });
    for (const c of sentTo) steps.push({ at: c.at, step: c.status === 'delivered late' ? 'delivered late' : c.status === 'waiting for them to write' ? 'waiting for them to write' : 'sent', who: c.name + (c.role ? ' (' + c.role + ')' : ''), note: c.status === 'not delivered' ? 'WhatsApp refused it — no message from them in 24 hours' : null });
    if (ok) steps.push({ at: ok.at, step: 'approved', who: ok.by || null, note: null });
    if (no) steps.push({ at: no.at, step: 'rejected', who: no.by || null, note: no.detail || null });
    if (issued) steps.push({ at: issued.at, step: 'done', who: issued.by || null, note: issued.detail ? 'CN number ' + issued.detail : null });
    steps.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    out.push({
      id,
      requestedAt: req.at || list[0].at,
      decidedAt: (ok || no || {}).at || null,
      issuedAt: issued ? issued.at : null,
      status: issued ? 'issued' : no ? 'rejected' : ok ? 'approved, waiting for accounts' : needsOk ? 'waiting for approval' : 'waiting for accounts',
      customer: req.customer || (list.find((e) => e.customer) || {}).customer || null,
      via,
      reason: parts[0] || (req.voice ? 'voice note' : req.request ? 'see request' : null),
      amount: parts[1] || null,
      request: req.request || null,
      voice: Boolean(req.voice),
      bill: (parts.find((x) => /^bill /.test(x)) || '').replace(/^bill /, '') || null,
      requestedBy: req.by || null,
      sentTo,
      reached: sentTo.filter((c) => c.status === 'sent' || c.status === 'delivered late').length,
      decidedBy: (ok || no || {}).by || null,
      why: no ? no.detail : null,
      issuedBy: issued ? issued.by : null,
      cnNumber: issued ? issued.detail : null,
      steps,
    });
  }
  return out.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

// A CHEQUE FROM THE FIELD (core/chequeSubmissions): sent by the agent to
// accounts, entered as a PDC, and the order that waited on it — every step,
// with who and when.
function cheques(events) {
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'cheque'))) {
    const sent = list.find((e) => e.event === 'sent to accounts') || {};
    const entered = list.find((e) => e.event === 'PDC entered');
    const punched = list.filter((e) => e.event === 'order punched');
    const kept = list.find((e) => e.event === 'order not punched');
    const decided = [...list].reverse().find((e) => e.event === 'approved' || e.event === 'rejected');
    let status = 'with accounts';
    if (decided && decided.event === 'rejected') status = 'rejected';
    else if (punched.length) status = 'order punched';
    else if (kept) status = 'order kept';
    else if (entered) status = entered.dueAfter != null && entered.dueAfter >= 1 ? 'entered, still due' : (entered.held || []).length ? 'entered, waiting for confirm' : 'entered';
    else if (decided) status = 'approved, PDC to enter';
    const steps = list.map((e) => ({ at: e.at, step: e.event, who: e.by || null, note: e.event === 'PDC entered' ? [e.amount ? 'Rs.' + Number(e.amount).toLocaleString('en-IN') : null, e.detail, e.dueAfter != null ? 'due after: Rs.' + Number(e.dueAfter).toLocaleString('en-IN') : null].filter(Boolean).join(' · ') : e.detail || null }));
    out.push({
      id: list[0].id,
      at: sent.at || list[0].at,
      status,
      customer: sent.customer || (entered && entered.customer) || null,
      phone: sent.phone || null,
      agent: sent.by || null,
      dueAtSend: sent.due != null ? sent.due : null,
      photoAmount: sent.ocrAmount != null ? sent.ocrAmount : null,
      photoNumber: sent.ocrNumber || null,
      decision: decided ? decided.event : null,
      decidedBy: decided ? decided.by || null : null,
      decidedAt: decided ? decided.at : null,
      amount: entered ? entered.amount || null : null,
      cheque: entered ? entered.detail || null : null,
      enteredBy: entered ? entered.by || null : null,
      enteredAt: entered ? entered.at : null,
      dueAfter: entered && entered.dueAfter != null ? entered.dueAfter : null,
      orders: entered ? (entered.held || []).join(', ') || null : null,
      punchedBy: punched.length ? punched[0].by : null,
      punchedAt: punched.length ? punched[0].at : null,
      result: punched.map((e) => e.detail).filter(Boolean).join('; ') || null,
      steps,
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function mrpReports(events) {
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'mrp'))) {
    const rep = list.find((e) => e.event === 'reported') || {};
    const close = [...list].reverse().find((e) => e.event === 'fixed' || e.event === 'checked');
    out.push({
      id: list[0].id,
      requestedAt: rep.at || list[0].at,
      decidedAt: close ? close.at : null,
      status: close ? (close.event === 'fixed' ? 'fixed' : 'already correct') : 'open',
      part: rep.part || (close && close.part) || null,
      reportedBy: rep.by || null,
      said: rep.detail || null,
      oldMrp: rep.portalMrp || (close && close.oldMrp) || null,
      newMrp: close ? close.newMrp || close.mrpAfter || null : null,
      mrpReadAt: close ? close.mrpReadAt || null : null,
      // same / increased / decreased against the MRP when it was reported.
      // Recorded at the close since 5 Oct; worked out here for older ones.
      change: close ? close.change || (require('./mrpIssues').change(rep.portalMrp, close.newMrp || close.mrpAfter) || {}).kind || null : null,
      remark: close
        ? close.remark ||
          (require('./mrpIssues').change(rep.portalMrp, close.newMrp || close.mrpAfter) || {}).text ||
          (!(close.newMrp || close.mrpAfter) ? 'new MRP not read' : !rep.portalMrp ? 'MRP at report not read' : null)
        : null,
      closedBy: close ? close.by : null,
    });
  }
  return out.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

// CUSTOMER ENQUIRIES (core/enquiries; founder, 16 Oct): who it went to, the
// WhatsApp ticks, the agent's answer, and what the customer did after — wrote
// again, or an account / order on that number.
function enquiries(events, customers = [], orderRows = []) {
  const out = [];
  const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
  for (const [, list] of grouped(events.filter((e) => e.kind === 'enquiry'))) {
    const sends = list.filter((e) => e.event === 'sent');
    const first = sends[0] || list[0];
    const last = sends[sends.length - 1] || first;
    const delivered = list.find((e) => e.event === 'delivered');
    const read = list.find((e) => e.event === 'read');
    const accepted = list.find((e) => e.event === 'accepted');
    const outcome = [...list].reverse().find((e) => e.event === 'outcome');
    const asked = list.filter((e) => e.event === 'asked' || e.event === 'reminded');
    const wrote = list.filter((e) => e.event === 'customer wrote');
    const closed = list.find((e) => e.event === 'closed');
    const sentAt = first.at;
    // AFTER: an account opened on that number, or an order on that account.
    const acct = customers.find((c) => c.status === 'created' && ten(c.phone) && ten(c.phone) === ten(first.phone) && String(c.decidedAt || '') > String(sentAt));
    const order = orderRows.find((o) => o.status === 'placed' && String(o.at || '') > String(sentAt) && ((first.accountId && Number(o.customerId) === Number(first.accountId)) || (acct && o.customer === acct.customer)));
    const status = order || acct ? 'closed — converted' : outcome ? outcome.status || outcome.outcome : closed ? closed.result : accepted ? 'accepted' : 'sent';
    out.push({
      id: first.id,
      requestedAt: sentAt,
      decidedAt: (outcome || closed || {}).at || null,
      status,
      customer: first.customer || 'New number',
      phone: first.phone || null,
      account: first.accountId || null,
      about: first.about || null,
      words: first.words || null,
      agent: first.agent || null,
      agentMapped: Boolean(first.agent),
      sentTo: last.sentTo || null,
      sentToPhone: last.sentToPhone || null,
      passedBy: last.passedBy || null,
      deliveredAt: delivered ? delivered.whatsappAt || delivered.at : null,
      readAt: read ? read.whatsappAt || read.at : null,
      acceptedBy: accepted ? accepted.by : null,
      acceptedAt: accepted ? accepted.at : null,
      askedAt: asked.length ? asked[asked.length - 1].at : null,
      response: outcome ? outcome.status || outcome.outcome : null,
      responseBy: outcome ? outcome.by : null,
      note: outcome ? outcome.note || null : null,
      customerWroteAt: wrote.length ? wrote[wrote.length - 1].at : null,
      customerWrote: wrote.length ? wrote[wrote.length - 1].text : null,
      after: order ? `ordered (SO ${order.portalOrder || order.id})` : acct ? `account opened (${acct.customer})` : wrote.length ? 'wrote again' : null,
      message: first.text || null,
      steps: list.map((e) => ({ at: e.at, step: e.event, who: e.by || e.sentTo || e.to || (e.event === 'delivered' || e.event === 'read' ? 'WhatsApp' : null), note: e.event === 'customer wrote' ? e.text || null : e.note || e.outcome || e.result || (e.passedBy ? 'passed on by ' + e.passedBy : e.event === 'passed' ? 'to ' + e.to : null) })),
    });
  }
  return out.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

// CASH AGENTS COLLECTED (founder, 2 Nov: "section in dashboard about cash collected by agent:
// under agent name, cash amount, customer name, date they received"). One row per note; its
// state is the PAY- request's.
function cashCollected(events) {
  const payments = require('./payments');
  // A note marked as the same cash as another (event "duplicate") is not counted.
  const twice = new Set(events.filter((e) => e.kind === 'cash' && e.event === 'duplicate').map((e) => e.id));
  return events
    .filter((e) => e.kind === 'cash' && e.event === 'collected' && !twice.has(e.id))
    .map((e) => {
      const req = payments.find(e.id) || {};
      const d = req.decided || null;
      return {
        id: e.id,
        at: e.date ? e.date + 'T12:00:00.000Z' : e.at,
        notedAt: e.at,
        agent: e.by || null,
        agentPhone: e.agentPhone || null,
        customer: e.customer || null,
        accountId: e.accountId || null,
        amount: Number(e.amount) || 0,
        note: e.detail || null,
        status: d ? (d.yes ? 'approved' : 'rejected') : 'waiting for accounts',
        decidedBy: d ? d.by : null,
        decidedAt: d && d.at ? new Date(d.at).toISOString() : null,
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// WHO PUNCHED IT (founder, 16 Nov: "in advance order dashboard tab offered by it show customer name but i want
// sales agent who punch the advance order"): the order's own placed-by, as on the Orders tab — the agent whose chat
// or portal login it came from, or "customer" for their own chat. "Offered by" was the first step's name, and with no
// "offered" step logged that was the customer's "booked".
function advanceOrders(events, archived = []) {
  const logByOrder = grouped(events.filter((e) => e.kind === 'order'));
  const live = store.orders() || [];
  const ids = new Set(live.map((o) => o.id));
  const byId = new Map([...live, ...(archived || []).filter((a) => !ids.has(a.id))].map((o) => [o.id, o]));
  const punchedBy = (id) => {
    const o = byId.get(id);
    const log = logByOrder.get('order:' + id);
    if (o) return placedByOf(o, log);
    // An order gone from memory and the archive: who asked for it, as its log says.
    const req = (log || []).find((e) => e.event === 'requested');
    return req && req.by ? placedByOf({}, log) : null;
  };
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'advance'))) {
    const offered = list.find((e) => e.event === 'offered') || {};
    const last = list[list.length - 1];
    const booked = list.find((e) => e.event === 'booked');
    const declined = list.find((e) => e.event === 'declined');
    // THE PURCHASE BOT'S STEPS (core/etaAsk) and the portal's refusal (16 Oct:
    // 19 of 20 showed "waiting for customer" though purchase had answered
    // "no vendor", and refused bookings were missing).
    const askedPurchase = list.find((e) => e.event === 'asked purchase');
    const noVendor = list.find((e) => e.event === 'no vendor');
    const answered = list.find((e) => e.event === 'purchase answered');
    const cancelled = list.find((e) => e.event === 'purchase cancelled');
    const failed = [...list].reverse().find((e) => e.event === 'booking failed');
    // BELOW COST: sent for loss billing approval as its own order "<ORD>-ADV"
    // (founder, 29 Oct: ORD-1497 showed "waiting for customer" beside "below
    // cost — ORD-1497-ADV sent for loss billing approval"). Its state is that
    // order's: waiting for the approval, booked once placed, or rejected.
    const lossEv = [...list].reverse().find((e) => e.event === 'loss billing');
    const advId = lossEv ? (String(lossEv.detail || '').match(/ORD-[A-Z0-9]+-ADV/) || [])[0] : null;
    const advOrder = advId ? (store.orders() || []).find((o) => o.id === advId) : null;
    const lossState = !lossEv
      ? null
      : advOrder && (advOrder.soNumber || advOrder.status === 'confirmed')
        ? 'booked'
        : advOrder && advOrder.status === 'rejected'
          ? 'loss rejected'
          : 'waiting for loss approval';
    const end = booked || declined || noVendor || cancelled || (lossState && lossState !== 'waiting for loss approval' ? lossEv : null) || failed || null;
    const status = booked
      ? 'booked'
      : declined
        ? 'declined'
        : lossState
          ? lossState
          : failed
          ? 'refused by portal'
          : noVendor
            ? 'no vendor'
            : cancelled
              ? 'cancelled at purchase'
              : answered
                ? 'waiting for agent'
                : askedPurchase
                  ? 'waiting for purchase'
                  : 'waiting for customer';
    const first = list.find((e) => e.event === 'offered' || e.event === 'asked purchase') || list[0];
    // THE PORTAL ORDER, for its SO PDF (founder, 30 Oct: "advance order SO pdf also
    // downloadable like normal order"): read from "advance order 3080, ETA …", or
    // the -ADV order placed after its loss approval.
    const portalOrder =
      (booked && (String(booked.detail || '').match(/advance order\s+(\d+)/i) || [])[1]) ||
      (lossState === 'booked' && advOrder ? String(advOrder.soNumber || (advOrder.lossPortal && advOrder.lossPortal.lossOrder) || '').split(/[,\s]+/).filter((x) => /^\d+$/.test(x)).join(' / ') : '') ||
      null;
    out.push({
      id: list[0].id,
      portalOrder,
      at: first.at || list[0].at,
      decidedAt: end ? end.at : null,
      status,
      customer: last.customer || offered.customer || null,
      // Else the agent the first step names (an offer, or asking purchase), never the customer's own name.
      offeredBy: punchedBy(list[0].id) || (['offered', 'asked purchase'].includes(first.event) && first.by && first.by !== (last.customer || first.customer) ? first.by + ' (agent)' : null),
      offer: first.detail || null,
      result: lossState === 'booked' && advOrder ? `booked as order ${advOrder.soNumber || (advOrder.lossPortal && advOrder.lossPortal.lossOrder) || ''} after loss approval`.replace(/\s+/g, ' ') : end ? end.detail || null : answered ? answered.detail || null : null,
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

function expertQuestions(events) {
  const out = [];
  for (const [, list] of grouped(events.filter((e) => e.kind === 'expert'))) {
    const asked = list.find((e) => e.event === 'asked') || {};
    const ans = list.find((e) => e.event === 'answered');
    const expired = list.find((e) => e.event === 'expired');
    const timedOut = list.find((e) => e.event === 'timed out');
    const closed = list.find((e) => e.event === 'closed');
    const first = list[0];
    const ms = ans && asked.at ? new Date(ans.at) - new Date(asked.at) : null;
    // A DAY WITH NO ANSWER IS NEVER ANSWERED — the bot's own rule
    // (escalation: "a day is far longer than any helper takes"), which it only
    // records when the next question comes in (16 Oct: 101 showed "waiting",
    // the oldest from 6 Oct). A late answer still wins.
    const stale = !ans && !expired && !closed && asked.at && Date.now() - new Date(asked.at).getTime() > 24 * 60 * 60 * 1000;
    out.push({
      id: first.id,
      requestedAt: asked.at || first.at,
      decidedAt: ans ? ans.at : null,
      status: ans ? 'answered' : closed ? 'closed' : expired || stale ? 'never answered' : timedOut ? 'waiting (customer told)' : 'waiting',
      customer: first.customer || (first.phone ? '+' + first.phone : null),
      question: asked.part || first.part || null,
      reason: asked.reason || first.reason || null,
      askedTo: nameFor(asked.to),
      answeredBy: ans ? nameFor(ans.by) : null,
      answer: ans ? ans.detail : null,
      minutes: ms != null ? Math.max(0, Math.round(ms / 60000)) : null,
      detail: asked.detail || null,
    });
  }
  return out.sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)));
}

function reports(events) {
  const dw = require('./deliveryWatch');
  const refOf = require('./reportLog').refOf;
  const by = new Map(); // report|day|recipient -> events
  for (const e of events.filter((x) => x.kind === 'report')) {
    const k = e.report + '|' + e.ymd + '|' + e.to;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(e);
  }
  const out = [];
  for (const [, list] of by) {
    const first = list[0];
    const last = list[list.length - 1];
    const sent = list.find((e) => e.event === 'sent');
    const late = list.find((e) => e.event === 'delivered late');
    const failedNow = dw.undeliveredFor(refOf(first.report, first.ymd)).includes(first.to);
    let status = 'sent';
    if (late) status = 'delivered late';
    else if (last.event === 'failed') status = 'failed';
    else if (last.event === 'queued') status = 'waiting for them to write';
    else if (failedNow) status = 'not delivered';
    let note = null;
    if (status === 'not delivered') note = 'WhatsApp refused it: they had not written to the bot in 24 hours, and template messages are blocked until billing is set up in Meta Business Manager.';
    else if (status === 'waiting for them to write') note = 'Sent the moment they next message the bot (same day).';
    else if (late) note = 'Handed over when they wrote.';
    out.push({
      id: first.report + ' ' + first.ymd + ' ' + first.to,
      at: (sent || first).at,
      report: first.report,
      day: first.ymd,
      to: first.by || nameFor(first.to),
      phone: first.to,
      status,
      detail: (sent || first).detail || null,
      deliveredLateAt: late ? late.at : null,
      note,
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// Who placed an order, as recorded when it was asked for; the number's role
// today only when nothing was recorded (7355374975 was a customer's number on
// 25 Sep and is an agent's now).
//
// A LOSS ORDER WROTE ONLY A NAME, OR "bot" (founder, 5 Nov: Seema's Klik Autotech order, and 28 of 184 orders in
// 30 days, showed "customer"). So: what was recorded as the sales team or the customer stands; else the agent
// the order itself names; else the staff number it was punched from or came from; only then the customer.
function placedByOf(o, log) {
  const req = (log || []).find((e) => e.event === 'requested');
  const by = String((req && req.by) || '').trim();
  const label = (agent) => (/^Admin /.test(agent) ? agent : agent + ' (agent)');
  if (/sales team/i.test(by)) return label(by.replace(/\s*\(sales team\)\s*$/, ''));
  if (/^customer\b/i.test(by)) return 'customer';
  const named = o.requestedBy || (by && !/^bot\b/i.test(by) ? by : null);
  if (named) return label(named);
  // The name kept when it was punched (salesAgents.stampOrder): a number swapped since does not move it (18 Nov).
  if (o.punchedByName) return label(o.punchedByName);
  const staff = staffNameOf(o.punchedBy) || staffNameOf(phoneOf(o.chatId));
  return staff ? label(staff) : 'customer';
}
// The name of one of our people by number, as whoIs says, or from the staff list. Null for anyone else.
function staffNameOf(phone) {
  const known = whoIs(phone);
  if (known) return known;
  const who = phone ? require('./staffDirectory').whoIsSync(phone) : null;
  if (who && who.staff) return who.name || 'Sales team ' + who.phone;
  // An agent whose number moved (portal sync) or who was removed: his old orders still name him.
  return phone ? require('./salesAgents').nameOf(phone) : null;
}

// LOSS BILLING (founder, 24 Oct: "which customer order goes for loss billing
// request and by agent and part no. with price and how much loss it get").
// Every order the loss check stopped, with the parts that sell below cost.
// The cost is shown: the dashboard is behind the management key, never the
// sales chat (lossBilling.agentRows keeps it from agents).
function lossBillingRows(events, archived = []) {
  const logByOrder = grouped(events.filter((e) => e.kind === 'order'));
  const live = store.orders();
  const ids = new Set(live.map((o) => o.id));
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const out = [];
  for (const o of [...live, ...(archived || []).filter((a) => !ids.has(a.id))]) {
    const d = o.lossDetail;
    if (!d || !Array.isArray(d.lines) || !d.lines.length) continue;
    const lp = o.lossPortal || null;
    const pc = o.portalCustomer || (typeof o.customer === 'object' ? o.customer : null) || {};
    const placedOrder = (lp && lp.lossOrder) || (o.placed || []).map((p) => p.soNumber).filter(Boolean).join(' / ') || o.soNumber || null;
    const status = o.lossPortalPlaced
      ? 'placed — portal saw no loss'
      : o.portalCancelled
        ? 'cancelled on portal'
        : o.status === 'rejected'
          ? 'rejected'
          : o.status === 'confirmed' || placedOrder
            ? 'approved — order placed'
            : ['lossPortal', 'lossQueued', 'approval'].includes(o.status)
              ? 'waiting for approval'
              : 'not placed';
    const parts = d.lines.map((x) => ({
      partNo: x.partNo,
      qty: Number(x.qty) || 1,
      discount: Number(x.discount) || 0,
      sell: r2(x.sell),
      sellEx: r2(x.sellEx),
      cost: r2(x.cost),
      lossUnit: r2(x.lossUnit),
      loss: r2(x.loss),
      underMarginOnly: !(Number(x.loss) > 0),
    }));
    out.push({
      id: o.id,
      at: (lp && lp.at ? new Date(lp.at).toISOString() : null) || o.approvalAskedAt || o.confirmedAt || o.createdAt || null,
      decidedAt: lp && lp.approvedAt ? new Date(lp.approvedAt).toISOString() : o.approvedAt || o.rejectedAt || null,
      status,
      customer: pc.name || (typeof o.customer === 'string' && !/@/.test(o.customer) ? o.customer : null),
      customerId: pc.buyerId || null,
      placedBy: placedByOf(o, logByOrder.get('order:' + o.id)),
      via: lp ? 'Dealer Portal' : 'WhatsApp approval',
      request: (lp && lp.requestNumber) || null,
      approvedBy: o.approvedBy || null,
      rejectedBy: o.rejectedBy || null,
      portalOrder: placedOrder,
      partRows: parts,
      lines: parts.map((x) => `${x.partNo} x${x.qty} @ Rs ${x.sell} (cost ${x.cost}) loss ${x.loss}`).join('; '),
      sellValue: r2(parts.reduce((s, x) => s + x.sell * x.qty, 0)),
      costValue: r2(parts.reduce((s, x) => s + x.cost * x.qty, 0)),
      lossTotal: r2(d.total),
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// "Loss billing — approved by Prateek Sir (REQ-…)" / "— waiting for approval (REQ-…)" for the Orders tab; null when
// the order had no loss billing, or the portal saw no loss at the punch (o.approvedBy says so).
function lossLabel(o, st) {
  const lp = o.lossPortal || null;
  if (!lp && !o.lossDetail && o.approvalKind !== 'loss') return null;
  if (o.approvedBy === 'portal loss check') return null;
  const req = lp && lp.requestNumber ? ` (${lp.requestNumber})` : '';
  if (st === 'placed') {
    const by = (lp && lp.decidedBy) || o.lossApprovedBy || (o.approvedBy && o.approvedBy !== 'portal loss check' ? o.approvedBy : null);
    return `Loss billing — approved${by ? ' by ' + by : lp ? ' on the Dealer Portal' : ''}${req}`;
  }
  if (st === 'waiting for approval') return `Loss billing — waiting for approval${req}`;
  if (st === 'rejected') return `Loss billing — rejected${o.rejectedBy ? ' by ' + o.rejectedBy : ''}${req}`;
  return `Loss billing${req}`;
}

function orders(events, archived = []) {
  const logByOrder = grouped(events.filter((e) => e.kind === 'order'));
  const status = (o) =>
    ({ confirmed: 'placed', approval: 'waiting for approval', lossPortal: 'waiting for approval', lossQueued: 'waiting for approval', vendorShort: 'waiting for the agent — supplier has fewer', lossFailed: 'not placed — request could not go', awaitingPayment: 'waiting for payment', queued: 'waiting for portal', rejected: 'rejected' })[o.status] || null;
  const out = [];
  // Live orders and the closed ones moved to the archive (core/orderArchive).
  const live = store.orders();
  const ids = new Set(live.map((o) => o.id));
  for (const o of [...live, ...(archived || []).filter((a) => !ids.has(a.id))]) {
    // A punch the portal refused is shown whatever state the order was left
    // in - a cart confirmed straight from the chat stays a draft when the
    // portal says no, and used to vanish from here.
    const refusedHere = o.punchRefused && o.status !== 'confirmed';
    const st = status(o) || (refusedHere ? 'refused by portal' : null);
    if (!st) continue; // drafts and carts nobody confirmed
    const log = logByOrder.get('order:' + o.id) || [];
    const failed = [...log].reverse().find((e) => e.event === 'failed') || (refusedHere ? { detail: o.punchRefused.why, at: o.punchRefused.at } : null);
    const pc = o.portalCustomer || (typeof o.customer === 'object' ? o.customer : null) || {};
    const punched = (o.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && (Number(l.available) || 0) > 0);
    const amount = punched.reduce((s, l) => s + (Number(l.rate) || Number(l.mrp) || 0) * Math.min(Number(l.qty) || 0, Number(l.available) || 0), 0);
    out.push({
      id: o.id,
      at: o.confirmedAt || o.approvalAskedAt || (refusedHere && o.punchRefused.at) || o.createdAt || null,
      // Punched, then cancelled on the portal (core/cancelWatch): not placed.
      status: o.portalCancelled ? 'cancelled on portal' : failed && st !== 'placed' ? 'refused by portal' : st,
      cancelledAt: o.portalCancelled ? o.portalCancelled.at : null,
      customer: pc.name || (typeof o.customer === 'string' && !/@/.test(o.customer) ? o.customer : null),
      customerId: pc.buyerId || null,
      placedBy: placedByOf(o, log),
      // LOSS BILLING SAID SO (founder, 3 Dec: "i want loss billing order also show in order tab" — ORD-2249, approved
      // by Prateek Sir on WhatsApp, read "placed directly (no approval step)").
      approvedBy: lossLabel(o, st) || o.approvedBy || (st === 'placed' ? 'placed directly (no approval step)' : null),
      lossBilling: Boolean(o.lossPortal || o.lossDetail || o.approvalKind === 'loss'),
      lossTotal: o.lossDetail && Number(o.lossDetail.total) > 0 ? Math.round(Number(o.lossDetail.total) * 100) / 100 : null,
      rejectedBy: o.rejectedBy || null,
      portalOrder: (o.placed || []).map((p) => p.soNumber).filter(Boolean).join(' / ') || o.soNumber || null,
      lines: (o.lines || []).map((l) => `${l.partNo || l.item} x${l.qty}`).join(', '),
      amount: Math.round(amount * 100) / 100,
      paymentHold: o.paymentId || null,
      note: o.portalCancelled ? 'cancelled on the portal after the punch (portal order ' + o.portalCancelled.so + ')' + (o.portalCancelled.told ? ' — customer told' : '') : failed ? failed.detail : null,
    });
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

// Accounts opened before the approval log kept their details (24 Sep) are
// filled in from the portal: phone, GSTIN, address, home branch.
let portalCache = { at: 0, rows: new Map() };
async function enrich(list) {
  const portal = require('../integrations/dealerPortal');
  const de = require('./dataEntryRequests');
  if (Date.now() - portalCache.at > 10 * 60 * 1000) portalCache = { at: Date.now(), rows: new Map() };
  for (const c of list) {
    if (c.status !== 'created' || !c.customer || (c.gst && c.phone && c.address && c.homeBranch)) continue;
    let row = portalCache.rows.get(c.customer);
    if (row === undefined) {
      const rows = await portal.searchAccounts(c.customer).catch(() => []);
      row = rows.find((r) => String(r.name || '').trim() === c.customer) || null;
      portalCache.rows.set(c.customer, row);
    }
    if (!row) continue;
    c.phone = c.phone || row.phone || row.mobile || null;
    c.gst = c.gst || row.gst_no || null;
    c.address = c.address || [row.address, row.state_name].filter(Boolean).join(', ') || null;
    c.contactPerson = c.contactPerson || row.person || null;
    c.homeBranch = c.homeBranch || (row.address || row.state_name ? de.branchName(de.branchFor({ state: row.state_name, address: row.address })) : null);
  }
  return list;
}

// ---------------------------------------------------------------- the portal
//
// THE BOT'S RECORD AND THE PORTAL'S, SIDE BY SIDE (founder, 28 Sep: "status
// of order, customer creation, discount and all data take from dealer portal
// and bot data"). The approval log says what was asked and decided here; the
// portal says where each thing stands there - allocated, invoiced,
// dispatched; the account open or not; the rule approved by the Super Admin,
// still pending, or gone. Every read is cached for five minutes and capped in
// number, so opening the dashboard can never flood the portal; if the portal
// does not answer, the bot's own record still shows and `sources` says so.
const TTL_MS = 5 * 60 * 1000;
const cacheOf = new Map(); // key -> { at, value }
async function cached(key, fn) {
  const hit = cacheOf.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const value = await fn();
  cacheOf.set(key, { at: Date.now(), value });
  if (cacheOf.size > 2000) cacheOf.delete(cacheOf.keys().next().value);
  return value;
}
// A few at a time, in order.
async function eachLimited(items, n, fn) {
  let i = 0;
  const run = async () => {
    while (i < items.length) {
      const it = items[i++];
      await fn(it).catch(() => {});
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, run));
}

// ORDERS: the portal order behind each one - its allocation, invoice and
// dispatch - for the 60 most recent that reached the portal.
async function portalOrders(list) {
  const portal = require('../integrations/dealerPortal');
  const withSo = list.filter((o) => o.portalOrder).slice(0, 60);
  await eachLimited(withSo, 4, async (o) => {
    const id = String(o.portalOrder).split(/\s*\/\s*/)[0].trim();
    if (!/^\d+$/.test(id)) return;
    // The shared reading (core/portalOrderCache): a delivered or cancelled order once a day, an open one every 15 minutes.
    const raw = await require('./portalOrderCache').read(id, { order: o.order || null }).catch(() => null);
    const p = (raw && raw.data) || raw || {};
    const lines = p.lines || p.order_lines || [];
    const disc = lines.map((l) => Number(l.item_discount_per) || 0);
    o.portal = {
      order: id,
      status: p.status || null,
      doStatus: p.do_status || null,
      invoice: p.invoice_status || null,
      invoiceNo: p.invoice_no || null,
      dispatch: p.tracker_status || null,
      dispatchedAt: p.dispatched_at || null,
      odooSo: p.odoo_so_name || null,
      closed: Boolean(p.is_closed),
      total: p.total_amount != null ? Number(p.total_amount) : null,
      discount: disc.length ? (disc.some((x) => x > 0) ? Math.max(...disc) + '%' : '0%') : null,
    };
    // Cancelled there before the watcher's next look: shown as such at once.
    if (/cancel/i.test(String(p.status || '') + ' ' + String(p.do_status || '')) && o.status === 'placed') {
      o.status = 'cancelled on portal';
      o.note = o.note || 'cancelled on the portal after the punch (portal order ' + id + ')';
    }
    // Where it stands, from the portal's live tracker (founder, 20 Oct: the
    // dashboard showed "dispatched" for delivered orders — the dispatch date
    // alone was read; core/customerLookup.liveStage, the same as the bot says).
    const live = require('./customerLookup')._liveStage(p);
    o.portalStage = { delivered: 'delivered', dispatched: 'dispatched', assigned: 'out for delivery', packed: 'packed', picking: 'picking', cancelled: 'cancelled', returned: 'returned', waiting: p.status ? String(p.status).toLowerCase() : 'waiting' }[live.stage] || live.stage;
  });
}

// DISCOUNTS: every request's rule as the portal has it now, and the rules
// kept on the portal for a customer that the bot never asked for.
function ruleIdOf(d) {
  const m = String([d.result, d.asked, d.portalDetail].filter(Boolean).join(' ')).match(/rule\s*#?\s*(\d{3,})/i);
  return m ? Number(m[1]) : null;
}
async function portalDiscounts(list) {
  const portal = require('../integrations/dealerPortal');
  const rules = await cached('discount-rules', () => portal.listDiscountRules());
  const byId = new Map(rules.map((r) => [Number(r.rule_id || r.id), r]));
  const seen = new Set();
  const status = (r) => {
    const s = String((r && r.approval_status) || '').toUpperCase();
    if (!r) return 'not on portal';
    if (r.is_active === false) return 'inactive on portal';
    // Past its end date it prices nothing, approved or not.
    if (r.valid_to && new Date(r.valid_to).getTime() < Date.now()) return 'expired';
    return s === 'APPROVED' ? 'approved' : s === 'REJECTED' ? 'rejected' : 'waiting for Super Admin';
  };
  const facts = (r) => ({
    rule: Number(r.rule_id || r.id),
    name: r.rule_name || null,
    on: r.rule_type === 'ITEM' ? 'part ' + r.part_no : r.brand ? 'brand ' + r.brand : 'all parts',
    value: r.discount_value != null ? r.discount_value + (String(r.discount_mode || '').toUpperCase() === 'PERCENT' ? '%' : '') : null,
    approval: r.approval_status || null,
    validFrom: r.valid_from || null,
    validTo: r.valid_to || null,
    dealer: r.dealer_id || null,
  });
  for (const d of list) {
    const id = d.ruleId || ruleIdOf(d);
    if (!id) continue;
    d.ruleId = id;
    seen.add(id);
    const r = byId.get(id);
    d.portal = r ? facts(r) : { rule: id, approval: null };
    // The portal decides now: a Sales Head's "OK" on WhatsApp was never
    // approval there.
    d.status = status(r);
    // ...and the result says so (8 Oct: DSC-N22W read "approved on WhatsApp;
    // rule #3855 on the portal" while the Super Admin had rejected it). The
    // WhatsApp step is kept beside it.
    const said = {
      approved: 'Approved by the Super Admin on the portal — the discount applies',
      rejected: 'Rejected by the Super Admin on the portal — no discount',
      'waiting for Super Admin': 'Waiting for the Super Admin on the portal — no discount yet',
      'inactive on portal': 'Switched off on the portal — no discount',
      expired: 'Expired on the portal — no discount',
      'not on portal': 'Not on the portal — no discount',
    }[d.status];
    if (said) d.result = said + (d.result ? ` (WhatsApp: ${d.result})` : '');
    // Decided on the portal: its last update is when the Super Admin said
    // yes or no - the date a "discounts approved on 28 Sep" count reads.
    if (r && !d.decidedAt && /approved|rejected|expired/.test(d.status)) d.decidedAt = r.updated_at || null;
  }
  // Rules the BOT wrote on the portal that its log does not have (written
  // before the log kept them). Only the bot's (founder, 28 Sep: "take data
  // from portal only bot report, not all report") - a rule typed on the
  // portal by someone is the portal's business, not this dashboard's.
  for (const r of rules) {
    const id = Number(r.rule_id || r.id);
    if (seen.has(id) || !r.dealer_id) continue;
    let meta = r.rule_metadata;
    if (typeof meta === 'string') {
      try {
        meta = JSON.parse(meta);
      } catch (_) {
        meta = null;
      }
    }
    if (!(meta && meta.source === 'whatsapp-bot')) continue;
    list.push({
      id: 'RULE-' + id,
      ruleId: id,
      requestedAt: r.created_at || null,
      decidedAt: /^(APPROVED|REJECTED)$/i.test(String(r.approval_status || '')) ? r.updated_at || null : null,
      status: status(r),
      customer: String(r.rule_name || '').replace(/\s*\(by [^)]*\)\s*$/i, '').replace(/\s+\S+\s+-?[\d.]+%?$/, '').trim() || null,
      asked: facts(r).on + ' ' + (facts(r).value || ''),
      result: null,
      // The agent who asked: the bot's rules are sent on its own login when
      // the agent's is not held, and the portal then says "admin bot".
      createdBy: meta.setBy || r.requested_by_name || r.requested_by || 'portal',
      source: 'bot',
      portal: facts(r),
    });
  }
  list.sort((a, b) => String(b.requestedAt || '').localeCompare(String(a.requestedAt || '')));
}

const accounts = new Map(); // ten digits -> { at, rows }
// since: a "not found" from before this time is not kept — the account may have been made since (approvedAt).
async function accountOf(ten, find, since = null) {
  const hit = accounts.get(ten);
  const age = hit && hit.rows && hit.rows.length ? 24 * 60 * 60 * 1000 : 30 * 60 * 1000;
  const staleMiss = hit && !(hit.rows && hit.rows.length) && since && hit.at < new Date(since).getTime();
  if (hit && Date.now() - hit.at < age && !staleMiss) return hit.rows;
  const rows = await find();
  accounts.set(ten, { at: Date.now(), rows: rows || [] });
  if (accounts.size > 3000) accounts.delete(accounts.keys().next().value);
  return rows;
}

// CUSTOMERS: is the account on the portal - found by its mobile number - and
// under which account id and dealer. For the 80 most recent requests.
async function portalCustomers(list) {
  const so = require('./salesOrder');
  const recent = list.filter((c) => c.phone).slice(0, 80);
  await eachLimited(recent, 4, async (c) => {
    const ten = String(c.phone).replace(/\D/g, '').slice(-10);
    if (ten.length !== 10) return;
    // FOUND ONCE, KNOWN FOR A DAY (founder, 14 Nov; 2 portal calls per customer every 5 minutes while the dashboard was
    // open): an account on the portal does not move; one not found yet is looked for again every 30 minutes.
    // LOOKED UP BEFORE IT WAS MADE (founder, 11 Dec: DECORA CAR ACCESSORIES and SAAJAN CAR DECORATOR, both "NOT found
    // on portal" — the miss cached while they waited for approval; the accounts were made at 16:03, ids 8986, 8985).
    // An approved request's number is looked for again if the last miss was before the approval.
    const rows = await accountOf(ten, () => so.findByKey({ phone: '91' + ten }), c.status === 'created' ? c.decidedAt : null);
    const r = (rows || [])[0] || null;
    c.portal = r ? { account: r.id, name: r.name || null, gst: r.gst_no || null, dealer: r.home_branch_dealer_id || null, accounts: rows.length } : { account: null };
    c.portalStatus = r ? 'on portal' : c.status === 'created' ? 'NOT found on portal' : 'not on portal yet';
    if (r && !c.gst && r.gst_no) c.gst = r.gst_no;
  });
}

// THE EMAIL AS ODOO HAS IT NOW (founder, 7 Oct: "in dashboard pintu's email
// address still show same update this"). The form's email is what was typed
// when the account was asked for; an email changed later in Odoo is the one
// shown — one read for every customer, cached five minutes. The form's stays
// in emailOnForm when they differ.
async function odooEmails(list) {
  const odoo = require('../integrations/odoo');
  if (!odoo.enabled()) return;
  const ids = [...new Set(list.map((c) => Number(c.odooPartner)).filter((n) => n > 0))].slice(0, 400);
  if (!ids.length) return;
  const rows = await cached('odooEmails:' + ids.join(','), () => odoo._call('res.partner', 'read', [ids], { fields: ['id', 'email'] }));
  const byId = new Map((rows || []).map((r) => [Number(r.id), r.email || null]));
  for (const c of list) {
    const now = byId.get(Number(c.odooPartner));
    if (now === undefined || !now) continue;
    if (c.email && String(c.email).trim().toLowerCase() !== String(now).trim().toLowerCase()) c.emailOnForm = c.email;
    c.email = now;
  }
}

async function buildLive() {
  const archived = await require('./orderArchive').list().catch(() => []);
  const out = build(archived);
  out.sources = { bot: 'ok' };
  // A STEP THAT NEVER ENDS ENDS THE DASHBOARD'S REFRESHES (founder, 14 Nov: "tez expert(vivek) done the customer account
  // but in dashboard it not show it done? why"; live: the data stayed at 08:51 UTC for over 90 minutes, through a restart
  // — a build that never finished held the one-build-at-a-time slot, so nothing newer was ever built). Each step has two
  // minutes; one that has not finished is named in the log and its part shows as not answered, the rest goes on.
  const STEP_MS = 120 * 1000;
  const step = async (name, fn) => {
    const t0 = Date.now();
    let timer = null;
    try {
      await Promise.race([fn(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('did not finish in ' + STEP_MS / 1000 + ' s')), STEP_MS); })]);
      out.sources[name] = 'ok';
    } catch (e) {
      if (/did not finish/.test(String(e && e.message))) store.log('dashboard', `refresh: the ${name} step did not finish in ${STEP_MS / 1000} s — shown without it`);
      out.sources[name] = 'portal did not answer: ' + String((e && e.message) || e).slice(0, 80);
    } finally {
      clearTimeout(timer);
      if (Date.now() - t0 > 30000) store.log('dashboard', `refresh: ${name} took ${Math.round((Date.now() - t0) / 1000)} s`);
    }
  };
  await Promise.all([
    // An older payment's group, by its name (the register has it from 14 Nov; before that only the chat id).
    step('payment groups', async () => {
      const whapi = require('../integrations/whapi');
      for (const p of out.payments) {
        if (p.fromType !== 'group' || p.from !== 'a WhatsApp group' || !/^wag-/.test(String(p.fromChat || ''))) continue;
        const name = await whapi.groupName(whapi.groupOf(p.fromChat)).catch(() => '');
        if (name) p.from = name;
      }
    }),
    step('customers', async () => {
      await enrich(out.customers);
      await portalCustomers(out.customers);
      await odooEmails(out.customers).catch(() => null);
    }),
    step('orders', () => portalOrders(out.orders)),
    step('discounts', () => portalDiscounts(out.discounts)),
  ]);
  return out;
}

// THE DASHBOARD OPENS AT ONCE (founder, 2 Nov: "make dashboard and console open
// fast"; 30 Oct: the first read after a restart took over five minutes). The last
// result is answered straight away, also after a restart (kept on disk), and a
// fresh one is built behind it when it is over 30 seconds old. Only one build runs.
const FRESH_MS = 30 * 1000;
const cacheFile = () => require('path').join(require('../config').dataDir, 'dashboard-cache.json');
let kept = null; // { text, at }
let building = null;
function rebuild() {
  if (building) return building;
  // The whole build, three minutes at most: a build that never ends must not block every one after it.
  let timer = null;
  const limit = new Promise((_, no) => { timer = setTimeout(() => no(new Error('the dashboard build did not finish in 180 s')), 180 * 1000); });
  building = Promise.race([buildLive(), limit])
    .finally(() => clearTimeout(timer))
    .then((out) => {
      kept = { text: JSON.stringify(out), at: Date.now() };
      const fs = require('fs');
      const tmp = cacheFile() + '.tmp';
      fs.promises.writeFile(tmp, kept.text).then(() => fs.promises.rename(tmp, cacheFile())).catch(() => null);
      return kept;
    })
    .finally(() => {
      building = null;
    });
  return building;
}
async function liveCached() {
  if (!kept) {
    const fs = require('fs');
    try {
      const st = await fs.promises.stat(cacheFile());
      kept = { text: await fs.promises.readFile(cacheFile(), 'utf8'), at: st.mtimeMs };
      JSON.parse(kept.text);
    } catch (_) {
      kept = null;
    }
  }
  if (!kept) return rebuild();
  if (Date.now() - kept.at > FRESH_MS) rebuild().catch((e) => store.log('dashboard', 'refresh failed: ' + String((e && e.message) || e).slice(0, 120)));
  return kept;
}

function build(archived = []) {
  const events = approvalLog.between('2000-01-01', '2100-01-01');
  const c = customers(events);
  const o = orders(events, archived);
  const d = discounts(events);
  const p = payments(events);
  const cn = creditNotes(events);
  const mrp = mrpReports(events);
  const adv = advanceOrders(events, archived);
  const ex = expertQuestions(events);
  const rp = reports(events);
  const cq = cheques(events);
  const enq = enquiries(events, c, o);
  const loss = lossBillingRows(events, archived);
  const count = (list, s) => list.filter((x) => x.status === s).length;
  return {
    at: new Date().toISOString(),
    summary: {
      customers: { total: c.length, created: count(c, 'created'), waiting: count(c, 'waiting for approval'), rejected: count(c, 'rejected') },
      orders: {
        total: o.length,
        placed: count(o, 'placed'),
        waiting: count(o, 'waiting for approval') + count(o, 'waiting for payment') + count(o, 'waiting for portal'),
        rejected: count(o, 'rejected'),
        refused: count(o, 'refused by portal'),
        cancelled: count(o, 'cancelled on portal'),
        value: Math.round(o.filter((x) => x.status === 'placed').reduce((s, x) => s + x.amount, 0)),
      },
      discounts: { total: d.length, approved: count(d, 'approved'), waiting: count(d, 'waiting for approval'), rejected: count(d, 'rejected') },
      payments: { total: p.length, settled: count(p, 'settled'), open: p.length - count(p, 'settled') },
      creditNotes: { total: cn.length, issued: count(cn, 'issued'), waiting: count(cn, 'waiting for approval') + count(cn, 'approved, waiting for accounts') + count(cn, 'waiting for accounts'), rejected: count(cn, 'rejected') },
      mrp: { total: mrp.length, fixed: count(mrp, 'fixed'), correct: count(mrp, 'already correct'), open: count(mrp, 'open') },
      advance: { total: adv.length, booked: count(adv, 'booked'), waiting: count(adv, 'waiting for customer') + count(adv, 'waiting for purchase') + count(adv, 'waiting for agent') + count(adv, 'waiting for loss approval'), declined: count(adv, 'declined'), noVendor: count(adv, 'no vendor'), refused: count(adv, 'refused by portal') },
      experts: { total: ex.length, answered: count(ex, 'answered'), waiting: ex.length - count(ex, 'answered') - count(ex, 'never answered'), unanswered: count(ex, 'never answered') },
      cheques: { total: cq.length, punched: count(cq, 'order punched'), entered: cq.filter((x) => /^entered/.test(x.status) || x.status === 'order kept').length, withAccounts: count(cq, 'with accounts') },
      enquiries: { total: enq.length, noAgent: enq.filter((x) => !x.agentMapped).length, responded: enq.filter((x) => x.response).length, noResponse: enq.filter((x) => !x.response && x.status !== 'closed — converted').length, converted: count(enq, 'closed — converted') },
      reports: { total: rp.length, sent: count(rp, 'sent') + count(rp, 'delivered late'), missed: count(rp, 'not delivered') + count(rp, 'failed'), waiting: count(rp, 'waiting for them to write') },
    },
    customers: c,
    orders: o,
    discounts: d,
    payments: p,
    cash: cashCollected(events),
    creditNotes: cn,
    mrp,
    advance: adv,
    experts: ex,
    reports: rp,
    cheques: cq,
    enquiries: enq,
    loss,
  };
}

module.exports = { liveCached, build, buildLive, _placedByOf: placedByOf, _lossLabel: lossLabel, _portalCustomers: portalCustomers };
