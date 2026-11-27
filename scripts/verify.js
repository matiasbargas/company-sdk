#!/usr/bin/env node

/**
 * verify.js — sdk-verify: model-check every statechart in the spec, then replay it against the code.
 *
 *   node scripts/verify.js [--mermaid] [--only <name>] [--project <dir>]
 *
 * --project <dir>: a generated project; statecharts under <dir>/context/spec, adapters resolved
 * from <dir> (§37.9).
 *
 * For each *.statechart.json under project/context/spec: explore the model (invariants, deadlocks,
 * unreachable states, liveness), generate event traces, and replay them against the adapter. A
 * statechart without a working adapter fails: a model that is not replayed against the code is not
 * verification (design §5). Exit 1 on any finding or divergence.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const sc = require('./lib/statechart');

const argv = process.argv.slice(2);
const projectArg = argv.includes('--project') ? argv[argv.indexOf('--project') + 1] : null;
const root = projectArg ? path.resolve(projectArg) : path.resolve(__dirname, '..');
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
const mermaid = argv.includes('--mermaid');

function find(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) find(p, out);
    else if (e.name.endsWith('.statechart.json')) out.push(p);
  }
  return out;
}

const { readLimits } = require('./lib/limits');
const lim = readLimits(projectArg ? root : path.resolve(__dirname, '..'));
const opts = { maxStates: lim.verifyMaxStates, depth: lim.verifyTraceDepth, maxTraces: lim.verifyMaxTraces };

const files = find(projectArg ? path.join(root, 'context', 'spec') : path.join(root, 'project', 'context', 'spec'));
let failures = 0;
if (!files.length) console.log('  sdk-verify: no statecharts found');
for (const file of files) {
  const def = sc.loadStatechart(file);
  if (only && def.name !== only) continue;
  const rel = path.relative(root, file);
  let model;
  try { model = sc.compile(def); } catch (e) { console.log(`  ✗  ${def.name}: ${e.message}`); failures++; continue; }
  const ex = sc.explore(model, opts);
  const traces = sc.generateTraces(model, opts);
  let adapter = null;
  try { adapter = require(path.join(root, def.adapter)); } catch (e) { /* reported below */ }
  const divergences = adapter ? sc.replay(model, adapter, traces) : [{ trace: [], event: null, expected: 'an adapter', observed: `none at ${def.adapter}` }];
  const bad = ex.findings.length + divergences.length;
  failures += bad ? 1 : 0;
  const status = bad ? '✗' : '✓';
  console.log(`  ${status}  ${def.name} (${rel}): ${ex.configurations} configurations, ${traces.length} traces replayed, ${ex.findings.length} finding(s), ${divergences.length} divergence(s)${ex.truncated ? ' [state cap reached]' : ''}`);
  for (const f of ex.findings) console.log(`       ${f.kind}${f.id ? ` ${f.id}` : ''} at "${f.state}"${f.trace.length ? `: ${f.trace.join(' → ')}` : ''}`);
  for (const d of divergences.slice(0, 5)) console.log(`       divergence after [${d.trace.join(' → ')}]: model ${d.expected}, code ${d.observed}`);
  if (mermaid) console.log(sc.toMermaid(def).split('\n').map(l => `       ${l}`).join('\n'));
}
console.log(`  sdk-verify: ${failures === 0 ? 'all statecharts hold' : `${failures} statechart(s) failed`}`);
process.exit(failures ? 1 : 0);
