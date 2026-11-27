#!/usr/bin/env node

/**
 * pr-packet.js — sdk-pr-packet: the evidence the Owner reads at merge time (design §4, stage 5).
 *
 *   node scripts/pr-packet.js [--base <ref>] [--run-tests] [--out <file>]
 *
 * Builds the packet from the git range <base>...HEAD: the capabilities changed (claims diff),
 * governance paths touched (the reversibility class), diff size, the test result when --run-tests
 * is given, and the mutation/verification commands to re-run. It never commits, pushes or merges.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const flag = (n) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : undefined);
const base = flag('--base') || 'main';
const runTests = argv.includes('--run-tests');
const outFile = flag('--out');

// Governance paths (CTO, design §8): a change here is never a routine class. Protocol, charter,
// roles, hooks and the holding runner decide how every later change is gated.
const GOVERNANCE = [
  /^protocol[^/]*\.md$/, /^CHARTER\.md$/, /^team\/roles\//, /^scripts\/hooks\//,
  /^checks\//, /^packages\/holding\//, /^scripts\/gate-check\.js$/, /^scripts\/lib\/test-docs-consistency\.js$/,
];

const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function changedFiles() {
  return git('diff', '--name-only', `${base}...HEAD`).split('\n').filter(Boolean);
}

/** Capability ids added, removed, and whose status changed, read from claims.yaml diffs. */
function claimsDiff() {
  const diff = git('diff', `${base}...HEAD`, '--', '*claims.yaml');
  const added = new Set(), removed = new Set(), statusChanges = [];
  let current = null;
  for (const line of diff.split('\n')) {
    const id = line.match(/^[+-]\s+-\s+id:\s*(\S+)/);
    if (id) { current = id[1]; (line[0] === '+' ? added : removed).add(current); continue; }
    const st = line.match(/^[+-]\s+status:\s*(\S+)/);
    if (st && current) statusChanges.push(`${current}: ${line[0] === '+' ? 'now' : 'was'} ${st[1]}`);
  }
  return { added: [...added].filter(x => !removed.has(x)), removed: [...removed].filter(x => !added.has(x)), statusChanges };
}

function testResult() {
  if (!runTests) return null;
  const r = spawnSync('npm', ['test', '--silent'], { cwd: root, encoding: 'utf8', timeout: 900000, env: { ...process.env, CI: '1' } });
  const g = spawnSync(process.execPath, [path.join(root, 'scripts', 'lib', 'mutate.js'), '--gates'], { cwd: root, encoding: 'utf8', timeout: 900000 });
  const failing = `${r.stdout}${r.stderr}${g.stdout}`.split('\n').filter(l => /✗|\b[1-9]\d* failed\b|SURVIVED|NOT_APPLIED/.test(l)).slice(0, 10);
  return { ok: r.status === 0 && g.status === 0, failing };
}

function build() {
  const files = changedFiles();
  const gov = files.filter(f => GOVERNANCE.some(re => re.test(f)));
  const cls = claimsDiff();
  const stat = git('diff', '--shortstat', `${base}...HEAD`).trim() || 'no changes';
  const reversibility = gov.length ? 'GOVERNANCE — Owner review required (not a routine class)' : 'routine (no governance path touched)';
  const tests = testResult();
  const lines = [
    `# PR packet: ${base}...HEAD`,
    '',
    '> Evidence for the Owner. The diff is attached, not required reading. Owner merges (CHARTER Autonomy Limit 1).',
    '',
    '## Reversibility class',
    `- ${reversibility}`,
    gov.length ? `- Governance paths touched: ${gov.map(f => `\`${f}\``).join(', ')}` : '- Governance paths touched: none',
    '',
    '## Capabilities changed (claims diff)',
    cls.added.length ? `- Added: ${cls.added.join(', ')}` : '- Added: none',
    cls.removed.length ? `- Removed: ${cls.removed.join(', ')}` : '- Removed: none',
    ...(cls.statusChanges.length ? cls.statusChanges.map(s => `- Status: ${s}`) : ['- Status changes: none']),
    '',
    '## Verification',
    tests === null ? '- Test suite: not run in this packet (`--run-tests` runs `npm test` and `npm run gates` at HEAD)'
      : `- Test suite and gate mutants at HEAD: ${tests.ok ? 'GREEN' : 'RED'}${tests.failing.length ? `\n${tests.failing.map(l => `  - ${l.trim()}`).join('\n')}` : ''}`,
    '- Re-run: `npm test`, `node scripts/verify.js` (statecharts), `node scripts/lib/mutate.js` (mutation on claims)',
    '',
    '## Diff',
    `- ${stat}`,
    `- Files: ${files.length}`,
    '',
  ];
  return lines.join('\n');
}

const text = build();
if (outFile) fs.writeFileSync(path.resolve(outFile), text);
else process.stdout.write(text);
