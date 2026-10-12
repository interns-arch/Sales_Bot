'use strict';
// Customer behaviour: objective events (./events) and what they add up to
// (./profile). See docs/customer-behavior-plan.md.
const events = require('./events');
const profile = require('./profile');

module.exports = { ...events, profile };
