'use strict';
// How the router did (agent/orchestrator): turns routed, turns where it left out a tool the agent then used, and the
// share of tool text it sends. Reads DATA_DIR/metrics only. Usage: node scripts/orchestration-report.js [hours=168]
const orch = require('../src/agent/orchestrator');
const s = orch.summary(Number(process.argv[2]) || 168);
console.log(`turns routed: ${s.turns}`);
console.log(`turns missing a tool: ${s.missedTurns} (${(s.missRate * 100).toFixed(1)}%)`);
console.log(`router gave up (every tool): ${s.fallbacks}; open_more_tools used: ${s.opened}`);
console.log(`tools sent vs all: ${(s.toolsSentShare * 100).toFixed(0)}%`);
console.log('missed tools: ' + (Object.entries(s.missCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'));
process.exit(0);
