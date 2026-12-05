'use strict';
// WHO MAY HEAR A CUSTOMER'S DUE BALANCE (founder, 28 Nov: "only stop sharing due balnce to customer and agent from
// everywhere" — and "i don't want this to remove from code": every text that names the due stays, behind this).
//
//   an admin (ADMIN_NUMBERS): only with DUE_TO_ADMINS=on.
//   the accountants (ACCOUNTANT_NUMBERS) and a collection group: only with DUE_TO_COLLECTION=on.
//   a customer (their number or group): only with DUE_TO_CUSTOMERS=on.
//   a sales agent / staff chat, or any other group: only with DUE_TO_AGENTS=on.
// All four are off unless set (founder, 30 Nov: "switch off for admin and collection group also to see due balance")
// — no amount due, balance, total or cheque sum reaches anyone on WhatsApp.
const config = require('../config');

const ten = (v) => String(v || '').split('@')[0].replace(/\D/g, '').slice(-10);
const on = (name) => String(process.env[name] || 'off').trim().toLowerCase() === 'on';
const toCustomers = () => on('DUE_TO_CUSTOMERS');
const toAgents = () => on('DUE_TO_AGENTS');
const toAdmins = () => on('DUE_TO_ADMINS');
const toCollection = () => on('DUE_TO_COLLECTION');

function isAdmin(chatOrPhone) {
  const t = ten(chatOrPhone);
  return t.length === 10 && (config.adminNumbers || []).map(ten).includes(t);
}
function isAccountant(chatOrPhone) {
  const t = ten(chatOrPhone);
  return t.length === 10 && Object.keys((config.payments && config.payments.accountants) || {}).map(ten).includes(t);
}
const isAdminOrAccountant = (c) => isAdmin(c) || isAccountant(c);

// A collection group: the configured one, or any group named "… Collection …" (Delhi, Jaipur).
function isCollectionGroup(chatId, groupName = '') {
  const g = String(chatId || '');
  if (!/^wag-|@g\.us$/.test(g)) return false;
  const id = g.replace(/^wag-/, '').replace(/@.*$/, '').replace(/\D/g, '');
  const cg = String((config.payments && config.payments.collectionGroup) || '');
  if (cg && id === cg) return true;
  return /collection/i.test(String(groupName || ''));
}

function isStaff(chatOrPhone) {
  const t = ten(chatOrPhone);
  try {
    if (require('./salesOrder').isSalesPerson(t)) return true;
    if (require('./staffDirectory').whoIsSync(t).staff) return true;
  } catch (_) {}
  return false;
}

// May this chat be told an amount due? `groupName` helps with a group the config does not list.
function mayShow(chatId, { groupName = '' } = {}) {
  if (isAdmin(chatId)) return toAdmins();
  if (isAccountant(chatId) || isCollectionGroup(chatId, groupName)) return toCollection();
  const g = /^wag-|@g\.us$/.test(String(chatId || ''));
  // A customer's own group, or a customer's number.
  let customerGroup = false;
  if (g) {
    try {
      customerGroup = Boolean(require('./groupCustomer').get(chatId));
    } catch (_) {}
  }
  if (customerGroup || (!g && !isStaff(chatId))) return toCustomers();
  return toAgents();
}

module.exports = { mayShow, toCustomers, toAgents, toAdmins, toCollection, isAdmin, isAccountant, isAdminOrAccountant, isCollectionGroup };
