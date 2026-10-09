'use strict';
// WHO THE MODEL DECIDES FOR (founder, 9 Oct: "make the agent fully agentic no
// regex or deterministic code used").
//
// CUSTOMER_AGENT_DECIDES=true, or a list of customer numbers to try it on
// first: their answers that a pattern used to read before the agent saw them
// — the OK on an order sent to them to check, a wrong-MRP report — go to the
// customer agent, which has a tool for each (agent/tools/customerChecks).
// Kept as fixed code by the founder's choice (9 Oct): a photo or pin while an
// account form waits, the credit-days answer, and payment screenshots.
const store = require('../store');

function listed(envName, phone) {
  const v = String(process.env[envName] || '').trim();
  if (!v || v.toLowerCase() === 'false') return false;
  if (v.toLowerCase() === 'true') return true;
  const p = store.normPhone(phone).slice(-10);
  return v.split(',').some((x) => store.normPhone(x).slice(-10) === p);
}

const customerDecides = (phone) => listed('CUSTOMER_AGENT_DECIDES', phone);

module.exports = { customerDecides, _listed: listed };
