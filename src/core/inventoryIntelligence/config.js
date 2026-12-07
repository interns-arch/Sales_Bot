'use strict';
// Inventory Intelligence switches (docs/inventory-intelligence). Every one is
// off unless the environment says exactly "on" (or "true"/"1"), so a missing
// or mistyped value can never switch anything on.
//
//   INVENTORY_INTELLIGENCE_ENABLED     master switch; nothing below runs without it
//   INVENTORY_DEMAND_CAPTURE_ENABLED   hooks write demand events (M2)
//   INVENTORY_DASHBOARD_ENABLED        the Replenishment view and /api/inventory (M21)
//   INVENTORY_WHATSAPP_ENABLED         admins ask for the plan on WhatsApp (M23)
//   INVENTORY_COST_CAPTURE_ENABLED     keep the portal's purchase cost from priced checks (M18)

const ON = new Set(['on', 'true', '1', 'yes']);
const flag = (name) => ON.has(String(process.env[name] || '').trim().toLowerCase());

const enabled = () => flag('INVENTORY_INTELLIGENCE_ENABLED');
const demandCapture = () => enabled() && flag('INVENTORY_DEMAND_CAPTURE_ENABLED');
const dashboard = () => enabled() && flag('INVENTORY_DASHBOARD_ENABLED');
const whatsapp = () => enabled() && flag('INVENTORY_WHATSAPP_ENABLED');
const costCapture = () => enabled() && flag('INVENTORY_COST_CAPTURE_ENABLED');

module.exports = { enabled, demandCapture, dashboard, whatsapp, costCapture, _flag: flag };
