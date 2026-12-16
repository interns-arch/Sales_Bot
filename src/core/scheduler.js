'use strict';
// Recurring jobs.
//
// Sales scope: only the daily admin report runs. The vendor stock broadcast,
// IVR follow-up and invoice chase belong to the PARKED purchase bot and are
// scheduled only when ENABLE_EXTRA_BOTS=true. The old ProcureHub stock sync
// is gone entirely — stock now lives in the Dealer Portal.
const cron = require('node-cron');
const config = require('../config');
const store = require('../store');

function cronFromTime(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return `${m} ${h} * * *`;
}

function schedule(hhmm, fn, name) {
  cron.schedule(cronFromTime(hhmm), () => run(fn, name), { timezone: config.tz });
  store.log('sched', `${name} scheduled daily at ${hhmm} (${config.tz})`);
}

async function run(fn, name) {
  try {
    await fn();
  } catch (e) {
    store.log('sched', `${name} failed: ${e.message}`);
  }
}

function start({ bots, admin }) {
  // CLOSED ORDERS LEAVE state.json (core/orderArchive; QA review Phase 4):
  // nightly, and once a few minutes after a start.
  schedule('03:15', () => require('./orderArchive').run(), 'order archive');
  setTimeout(() => run(() => require('./orderArchive').run(), 'order archive (after start)'), 5 * 60 * 1000).unref();
  // Part trend: the portal's order list is read in full only at night (core/monthTrend; founder, 7 Dec).
  schedule(/^\d{1,2}:\d{2}$/.test(process.env.MONTHLY_TREND_NIGHT || '') ? process.env.MONTHLY_TREND_NIGHT : '00:30', () => require('./monthTrend').nightRead(), 'part trend night read');
  // Inventory Intelligence daily chain (core/inventoryIntelligence/orchestrator):
  // only with INVENTORY_INTELLIGENCE_ENABLED on. After the 10:30 stock mail. Advice only.
  if (require('./inventoryIntelligence/config').enabled()) {
    const t = /^\d{1,2}:\d{2}$/.test(process.env.INVENTORY_DAILY_TIME || '') ? process.env.INVENTORY_DAILY_TIME : '11:30';
    schedule(t, async () => {
      const r = await require('./inventoryIntelligence/orchestrator').dailyLive();
      store.log('inv', 'daily chain: ' + (r.skipped ? 'skipped, ' + r.skipped : r.status + ' ' + Object.entries(r.steps).map(([k, v]) => k + '=' + v.status).join(' ')));
    }, 'inventory daily chain');
  }
  if (admin && bots && config.adminNumbers.length && /^\d{1,2}:\d{2}$/.test(config.dailyReportTime)) {
    schedule(config.dailyReportTime, () => admin.sendDailyReport(bots), 'daily admin report');
  }

  // 6 pm: the CSV of the day to the Sales Heads (core/dailyApprovalReport).
  if (bots && bots.customer && Object.keys(config.creation.approvers || {}).length && /^\d{1,2}:\d{2}$/.test(config.approvalReportTime)) {
    schedule(config.approvalReportTime, () => require('./dailyApprovalReport').send(bots.customer), 'Sales Head CSV report');
  }

  // 7 pm: the day-end pendency — orders held today for payment, and every
  // held enquiry agent by agent — to Arun Sir and Prateek Sir (core/pendency).
  if (bots && bots.customer && Object.keys(config.pendencyReportTo || {}).length && /^\d{1,2}:\d{2}$/.test(config.pendencyReportTime)) {
    schedule(config.pendencyReportTime, () => require('./pendency').send(bots.customer), 'day-end pendency');
  }
  // ...and each agent their own customers' pendency, at the same time.
  if (bots && bots.customer && config.agentPendency && /^\d{1,2}:\d{2}$/.test(config.pendencyReportTime)) {
    schedule(config.pendencyReportTime, () => require('./pendency').sendAgents(bots.customer), 'agent day-end pendency');
  }

  // 9 am: every customer's outstanding, agent by agent, to Prateek Sir and
  // Arun Sir (core/outstandingReport).
  if (bots && bots.customer && Object.keys(config.outstandingReportTo || {}).length && /^\d{1,2}:\d{2}$/.test(config.outstandingReportTime)) {
    schedule(config.outstandingReportTime, () => require('./outstandingReport').send(bots.customer), 'morning outstanding');
  }

  // 9 am: each field agent's customers for the day, with their dues (core/beatRoute).
  // The time is set on the dashboard's Beat routes tab (core/beatStore), read every half minute (19 Nov).
  if (bots && bots.customer) {
    setInterval(() => {
      let go = false;
      try {
        go = require('./beatStore').due();
      } catch (e) {
        store.log('sched', 'beat route time not read: ' + String((e && e.message) || e).slice(0, 80));
      }
      if (go) run(() => require('./beatRoute').run(bots.customer), 'beat route');
    }, 30 * 1000).unref();
    try {
      store.log('sched', `beat route daily at ${require('./beatStore').timeOf()} (${config.tz}) — set on the dashboard`);
    } catch (_) {
      /* the log line only */
    }
  }

  // 9 pm: the day in one PDF to Prateek Sir and Arun Sir (core/dayReport); Monday 9 am: parts in demand, out of stock.
  // The times are set on the dashboard (core/reportRecipients) and read every half minute, so a change needs no restart.
  if (bots && bots.customer) {
    const jobs = { daySales: () => require('./dayReport').send(bots.customer), weeklyDemand: () => require('./dayReport').sendWeekly(bots.customer), monthlyTrend: () => require('./monthTrend').send(bots.customer), brandFulfilment: () => require('./brandFulfilment').send(bots.customer) };
    const tick = () => {
      let keys = [];
      try {
        keys = require('./reportRecipients').due();
      } catch (e) {
        store.log('sched', 'report times not read: ' + String((e && e.message) || e).slice(0, 80));
      }
      for (const d of keys) {
        if (!jobs[d.key]) continue;
        const name = d.key === 'brandFulfilment' ? 'brand fulfilment report' : d.key === 'daySales' ? 'daily sales report' : d.key === 'monthlyTrend' ? 'monthly part trend' : 'weekly parts in demand';
        const t0 = Date.now();
        store.log('report', `${name} ${d.ymd}: started${d.late > 1 ? ` (${d.late} min after its time — caught up after a restart)` : ''}`);
        run(jobs[d.key], name).then(() => {
          require('./reportRecipients').done(d.key, d.ymd);
          store.log('report', `${name} ${d.ymd}: finished in ${Math.round((Date.now() - t0) / 1000)} s`);
        });
      }
    };
    setInterval(tick, 30 * 1000).unref();
    try {
      const rr = require('./reportRecipients');
      store.log('sched', `daily sales report at ${rr.timeOf('daySales')}, weekly parts in demand Mondays at ${rr.timeOf('weeklyDemand')}, monthly part trend on the last day at ${rr.timeOf('monthlyTrend')} (${config.tz}) — set on the dashboard`);
    } catch (_) {
      /* the log line only */
    }
  }

  // 6 pm: each agent's dispatched / delivered orders of the day (core/orderUpdates).
  if (bots && bots.customer && /^\d{1,2}:\d{2}$/.test(config.orderSummaryTime)) {
    schedule(config.orderSummaryTime, () => require('./orderUpdates').agentSummaries(bots.customer), 'order update summary');
  }

  // 10 am: warm payment reminders, two days before each collection date.
  if (bots && bots.customer && /^\d{1,2}:\d{2}$/.test(config.reminderTime)) {
    schedule(config.reminderTime, () => require('./collectionReminders').run(bots.customer), 'payment reminders');
  }

  // 11 am and 5 pm: a part that was short or not in stock when someone asked,
  // and has come in since — they are told (core/restockWatch).
  if (bots && bots.customer) {
    for (const hhmm of config.restockTimes || []) {
      // Groups hear it at nine instead, below.
      if (/^\d{1,2}:\d{2}$/.test(hhmm)) schedule(hhmm, () => require('./restockWatch').run(bots.customer, { only: (q) => !require('./restockWatch').isGroup(q.chatId) }), 'back-in-stock alerts');
    }
  }

  // 9 am: each customer group's morning (core/morningFollowup; founder, 7 Nov).
  if (bots && bots.customer && /^\d{1,2}:\d{2}$/.test(config.morningFollowupTime)) {
    schedule(config.morningFollowupTime, () => require('./morningFollowup').run(bots.customer), 'group morning follow-up');
  }

  if (!config.enableExtraBots) return;

  // ---- parked roles ----
  if (bots.purchase) {
    for (const t of config.stockBroadcastTimes) {
      schedule(t, () => bots.purchase.broadcastStockRequest(), 'vendor stock broadcast');
    }
    for (const t of config.ivrFollowupTimes) {
      schedule(t, () => bots.purchase.ivrFollowupNonResponders(), 'IVR stock follow-up');
    }
    cron.schedule(config.invoiceChaseCron, () => run(() => bots.purchase.chasePendingInvoices(), 'invoice chase'), {
      timezone: config.tz,
    });
    store.log('sched', `invoice chase scheduled: "${config.invoiceChaseCron}" (${config.tz})`);
  }
  if (bots.finance && config.isLive('finance')) {
    schedule('10:00', () => bots.finance.sendPaymentReminders(), 'payment reminders');
  }
}

module.exports = { start };
