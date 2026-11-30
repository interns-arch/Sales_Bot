'use strict';
// WHO MAY HEAR A CUSTOMER'S DUE BALANCE (founder, 28 Nov: "only stop sharing due balnce to customer and agent from
// everywhere" — and "i don't want this to remove from code": every text that names the due stays, behind this).
//
//   admins (ADMIN_NUMBERS), the accountants (ACCOUNTANT_NUMBERS) and a collection group: always the figures.
//   a customer (their number or group): only with DUE_TO_CUSTOMERS=on.
//   a sales agent / staff chat, or any other group: only with DUE_TO_AGENTS=on.
// Both are off unless set — no amount due, balance, total or cheque sum reaches a customer or an agent.
const config = require('../config');

const ten = (v) => String(v || '').split('@')[0].replace(/\D/g, '').slice(-10);
const on = (name) => String(process.env[name] || 'off').trim().toLowerCase() === 'on';
const toCustomers = () => on('DUE_TO_CUSTOMERS');
const toAgents = () => on('DUE_TO_AGENTS');

function isAdminOrAccountant(chatOrPhone) {
  const t = ten(chatOrPhone);
  if (t.length !== 10) return false;
  const admins = (config.adminNumbers || []).map(ten);
  const accts = Object.keys((config.payments && config.payments.accountants) || {}).map(ten);
  return admins.includes(t) || accts.includes(t);
}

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
  if (isAdminOrAccountant(chatId)) return true;
  if (isCollectionGroup(chatId, groupName)) return true;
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

module.exports = { mayShow, toCustomers, toAgents, isAdminOrAccountant, isCollectionGroup };
