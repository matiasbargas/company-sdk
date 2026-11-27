#!/usr/bin/env node

/**
 * mutate.js — mutation testing for capability claims (design §10 P2.3). Dependency-free.
 *
 *   node scripts/lib/mutate.js [--mutants <file>] [--only <claim-id>] [--gates]
 *
 * --gates runs only the mutants marked "gate": true. Each plants a violation a static gate must
 * catch, so the gates are proven to bite (ratchet class check-does-not-bite). Cheap; in npm test.
 *
 * Each mutant plants one change in a copy of the repo and runs the test that claims to pin the
 * behaviour. If the test still passes, the mutant SURVIVED: the test does not bite. A survivor is
 * a test to strengthen, or an UNENCODABLE disposition to record. Not part of `npm test`: it
 * runs weekly or on request, because each mutant runs a suite.
 *
 * Mutants file (default project/context/spec/mutants.json): an array of
 *   { "id", "claim", "file", "search", "replace", "test" }
 * `search` must occur exactly once in `file`, or the mutant is reported as not applied (exit 1).
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..', '..');
const argv = process.argv.slice(2);
const flag = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const mutantsFile = path.resolve(root, flag('--mutants') || 'project/context/spec/mutants.json');
const only = flag('--only');

// Copy the tree without git history or installed dependencies: a mutant may not reach the real repo.
function copyTree(dest) {
  fs.cpSync(root, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(root, src);
      return !(rel === '.git' || rel.startsWith('.git' + path.sep) || rel.split(path.sep).includes('node_modules'));
    },
  });
}

function runMutant(m) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-mutate-'));
  try {
    copyTree(dir);
    const target = path.join(dir, m.file);
    const text = fs.readFileSync(target, 'utf8');
    const hits = text.split(m.search).length - 1;
    if (hits !== 1) return { status: 'NOT_APPLIED', detail: `search occurs ${hits} times in ${m.file}; it must occur exactly once` };
    fs.writeFileSync(target, text.replace(m.search, m.replace));
    const r = spawnSync('/bin/sh', ['-c', m.test], { cwd: dir, encoding: 'utf8', timeout: 600000, env: { ...process.env, CI: '1' } });
    // Standalone test files count failures but do not always set an exit code; a non-zero exit OR a
    // reported failure count kills the mutant.
    const reported = /\b([1-9]\d*) failed\b/.test(`${r.stdout || ''}${r.stderr || ''}`);
    if (r.status === 0 && !reported) return { status: 'SURVIVED', detail: `${m.test} still passes with the planted change` };
    return { status: 'KILLED', detail: `${m.test} ${r.status === 0 ? 'reports failures' : `exits ${r.status}`}` };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (!fs.existsSync(mutantsFile)) {
  console.log(`  mutation: no mutants file at ${path.relative(root, mutantsFile)}`);
  process.exit(0);
}
const gatesOnly = argv.includes('--gates');
const mutants = JSON.parse(fs.readFileSync(mutantsFile, 'utf8')).filter(m => (!only || m.claim === only) && (!gatesOnly || m.gate === true));
const tally = { KILLED: 0, SURVIVED: 0, NOT_APPLIED: 0 };
for (const m of mutants) {
  const r = runMutant(m);
  tally[r.status]++;
  const mark = r.status === 'KILLED' ? '✓' : '✗';
  console.log(`  ${mark}  ${r.status.padEnd(11)} ${m.id} (${m.claim}): ${r.detail}`);
}
console.log(`  mutation: ${tally.KILLED} killed, ${tally.SURVIVED} survived, ${tally.NOT_APPLIED} not applied (of ${mutants.length})`);
process.exit(tally.SURVIVED || tally.NOT_APPLIED ? 1 : 0);
