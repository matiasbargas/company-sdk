#!/usr/bin/env node

/**
 * factory-triggers.js — the outer loop, report-only (design §7, P4.3). Dispatches nothing.
 *
 *   node scripts/factory-triggers.js [--run-tests] [--mutate] [--no-gates]
 *
 * Gate mutants (npm run gates) run by default: a gate that no longer catches its planted
 * violation is a trigger (ratchet class check-does-not-bite).
 *
 * Evaluates the v1 triggers (red suite, coverage gate, surviving mutants, repeated ratchet classes)
 * and the §37.8 preconditions for dispatch. Dispatch stays BLOCKED until every precondition is
 * verifiably met. Each fired trigger is a ticket for the Owner or the next engineer run.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { ratchetCheck } = require('./lib/health-checks/ratchet');
const { readLimits } = require('./lib/limits');
const { measure } = require('./lib/revert-baseline');

const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const sh = (cmd, args) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', timeout: 900000, env: { ...process.env, CI: '1' } });

const triggers = [];
if (argv.includes('--run-tests')) {
  const r = sh('npm', ['test', '--silent']);
  if (r.status !== 0) triggers.push({ trigger: 'red suite', ticket: 'npm test is red at HEAD; fix before any dispatch' });
}
const cov = sh(process.execPath, [path.join(root, 'scripts/lib/test-capability-coverage.js')]);
if (cov.status !== 0) triggers.push({ trigger: 'coverage gate', ticket: 'capability coverage gate failing; restore the pinned behaviour' });
if (!argv.includes('--no-gates')) {
  const g = sh(process.execPath, [path.join(root, 'scripts/lib/mutate.js'), '--gates']);
  for (const l of g.stdout.split('\n').filter(l => /SURVIVED|NOT_APPLIED/.test(l))) triggers.push({ trigger: 'gate does not bite', ticket: l.trim() });
}
if (argv.includes('--mutate')) {
  const m = sh(process.execPath, [path.join(root, 'scripts/lib/mutate.js')]);
  for (const l of m.stdout.split('\n').filter(l => /SURVIVED/.test(l))) triggers.push({ trigger: 'surviving mutant', ticket: l.trim() });
}
const ratchet = ratchetCheck(root);
// §37.7 freeze: the live agent revert rate above limits.factoryRevertFreeze stops dispatch.
const lim = readLimits(root);
const live = measure(root, { window: lim.factoryFixupWindow });
if (live.revert_rate !== null && lim.factoryRevertFreeze !== null && live.revert_rate > lim.factoryRevertFreeze) {
  triggers.push({ trigger: 'revert freeze', ticket: `agent revert rate ${(100 * live.revert_rate).toFixed(2)}% is above limits.factoryRevertFreeze ${(100 * lim.factoryRevertFreeze).toFixed(2)}%` });
}
const office = require('./lib/office-day-runs').stability(root, 10);
const baselineFile = path.join(root, 'project', 'record', 'metrics', 'revert-baseline.json');
const baseline = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, 'utf8')) : null;
for (const i of ratchet.issues) triggers.push({ trigger: 'ratchet', ticket: i });

// §37.8 preconditions. Each is either verifiable here or reported as unmet.
// Build the settings the runner would really launch a session with, and inspect its deny list.
function denysProofSources() {
  const { buildSettings } = require('../packages/holding/src/runner/settings');
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'factory-p2-'));
  try {
    const holding = path.join(tmp, 'holding');
    const company = path.join(tmp, 'company');
    fs.mkdirSync(holding); fs.mkdirSync(company);
    const s = buildSettings({ holdingDir: holding, companyPath: company, model: 'm', stateFile: path.join(holding, 'state'), hookRuntime: { node: 'node', script: 'hook.js' } });
    const deny = s.permissions.deny.join('\n');
    return ['iterations/**', 'surfaces/**', 'history.md'].every(p => deny.includes(p));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const landing = ['packages/holding/src/runner/index.js', 'packages/holding/src/runner/conformance.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
const preconditions = [
  { id: 'P1 runner re-verifies at the landed SHA', met: /landingConformance\(/.test(landing) && /state === 'done'/.test(landing), note: 'the finish path verifies done runs at HEAD under the sandbox user' },
  { id: 'P2 the session cannot author its own proofs', met: denysProofSources(), note: 'the runner settings it would launch deny writes to iterations/, surfaces/ and history.md' },
  { id: `P3 revert baseline over at least ${lim.factoryBaselineMinCommits} agent commits`, met: !!baseline && baseline.agent_commits >= lim.factoryBaselineMinCommits, note: baseline ? `recorded ${baseline.measured_at.slice(0, 10)}: ${baseline.agent_commits} agent commits, revert ${(100 * baseline.revert_rate).toFixed(2)}%, fix-up ${(100 * baseline.fixup_rate).toFixed(2)}%; live revert ${(100 * (live.revert_rate || 0)).toFixed(2)}%` : 'no baseline recorded (node scripts/lib/revert-baseline.js --write project/record/metrics/revert-baseline.json)' },
  { id: 'P4 office-day stable across 10 runs', met: office.stable, note: `${office.runs} runs recorded; last ${office.considered}: ${office.distinct_dates} distinct dates, ${office.errored.length} with errors (record with scripts/lib/office-day-runs.js --record)` },
];
const allMet = preconditions.every(p => p.met);

console.log('  factory triggers (report only)');
if (!triggers.length) console.log('  ✓  no trigger fired');
for (const t of triggers) console.log(`  ✗  ${t.trigger}: ${t.ticket}`);
console.log('  preconditions for dispatch (protocol §37.8):');
for (const p of preconditions) console.log(`     ${p.met ? '✓' : '·'}  ${p.id} — ${p.note}`);
console.log(`  dispatch: ${allMet ? 'ALLOWED' : 'BLOCKED (preconditions unmet); report only'}`);
process.exit(triggers.length ? 1 : 0);
