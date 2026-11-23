'use strict';
// THE CUSTOMER'S NAME ON EVERY SIGNED BILL THE BOT SENDS (founder, 23 Nov: "on signed bill bot also write customer
// name"): the file is "Signed bill <bill> - <customer>.pdf", and the caption names the customer too.
const safe = (s) => String(s || '').replace(/[\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();

// -> "Signed bill CT-DL-26-27-4694 - Noida Body Parts.pdf"
function file(bill, customer, ext = '.pdf') {
  const head = 'Signed bill ' + safe(bill);
  const who = safe(customer);
  return ((who ? head + ' - ' + who : head).slice(0, 90)) + ext;
}
// -> " · Noida Body Parts" (or "")
const tag = (customer) => (safe(customer) ? ' · ' + safe(customer) : '');

module.exports = { file, tag };
