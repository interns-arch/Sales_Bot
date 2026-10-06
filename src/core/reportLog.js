'use strict';
// EVERY SCHEDULED REPORT, WHO IT WENT TO, AND WHETHER IT ARRIVED — for the
// dashboard (founder, 5 Oct: "make sure all feature tracking are on
// dashboard"; the same morning Arun Sir's 9 am outstanding never reached him,
// and nothing anywhere said so).
//
// One approval-log line per recipient per report: sent, kept for when they
// next write (queued), handed over late (delivered late), or failed. The
// WhatsApp ids sent are watched (core/deliveryWatch) under a "notice:" ref, so
// a failure reported later by the webhook (131047, 131042) shows as "not
// delivered" with the reason — and nobody is sent a warning about it.
const store = require('../store');

const refOf = (report, ymd) => `notice:report:${report}:${ymd}`;

function record(report, ymd, phone, name, event, { ids = [], detail = null } = {}) {
  const to = store.normPhone(phone);
  try {
    const dw = require('./deliveryWatch');
    for (const id of ids) if (id) dw.track(id, { ref: refOf(report, ymd), to });
  } catch (_) {
    /* tracking never stops a report */
  }
  try {
    require('./approvalLog').record({ kind: 'report', id: `${report} ${ymd}`, event, report, ymd, to, by: name || null, detail });
  } catch (_) {
    /* the report has gone; only the record is missing */
  }
}

module.exports = { record, refOf };
