#!/usr/bin/env node

/**
 * test-properties.js — property checks on the parsers (design §5 F1). Seeded, reproducible.
 * @covers cap-sdk-props-001  (project/context/spec/sdk-core/claims.yaml)
 */

'use strict';

const path = require('path');
const { stringGen, forAll, pick, shrink } = require('./prop');
const memRoot = path.join(__dirname, '..', '..', 'packages', 'memory', 'src');
const { resolveChallengeOutcome } = require(path.join(memRoot, 'schema'));

const OUTCOMES = new Set(['accepted', 'overridden', 'unresolved']);
const POOL = ['accepted', 'overridden', 'overruled', 'rejected', 'approved', 'upheld', 'open', 'closed',
  'not', 'never', 'no', 'was', 'Not', 'ACCEPTED', 'dismissed', 'declined', 'adopted', 'conceded', 'the', 'CISO', '—', '(', ')', "'", '"', 'é', '\u{1F600}', '\t', '0', '-'];
const gen = stringGen(POOL, { maxTokens: 10 });

const results = [
  forAll('outcome is one of three values and never throws', gen,
    (s) => OUTCOMES.has(resolveChallengeOutcome(s)) || `got ${resolveChallengeOutcome(s)}`, { cases: 500, seed: 11 }),
  forAll('text with no outcome keyword is unresolved', stringGen(['open', 'closed', 'the', 'CISO', 'pending', '—', '0'], { maxTokens: 8 }),
    (s) => resolveChallengeOutcome(s) === 'unresolved' || `got ${resolveChallengeOutcome(s)}`, { cases: 300, seed: 12 }),
  forAll('a negated acceptance alone is overridden', (r) => `${pick(r, ['Not', 'not', 'NOT'])} ${pick(r, ['accepted', 'approved', 'upheld'])}`,
    (s) => resolveChallengeOutcome(s) === 'overridden' || `"${s}" gave ${resolveChallengeOutcome(s)}`, { cases: 60, seed: 13 }),
  forAll('an affirmed overrule alone is overridden, whatever filler surrounds it', (r) => {
    const filler = stringGen(['the', 'CISO', 'closed', '—', '0'], { maxTokens: 4 })(r);
    return `${filler} ${pick(r, ['overruled', 'rejected', 'dismissed'])}`;
  }, (s) => resolveChallengeOutcome(s) === 'overridden' || `"${s}" gave ${resolveChallengeOutcome(s)}`, { cases: 200, seed: 14 }),
];

const { classify } = require('./map-gate-lib');
const { parseHistory } = require(path.join(memRoot, 'index'));
const SEG = ['scripts', 'team', 'surfaces', 'record', 'project', 'context', 'packages', 'lib', 'x.js', 'a.md', 'README.md', 'current-status.md', 'history.md', 'b.json', 'notes.txt', 'LOOP.md'];
const pathGen = (r) => Array.from({ length: 1 + Math.floor(r() * 4) }, () => pick(r, SEG)).join('/');
const listGen = (r) => Array.from({ length: Math.floor(r() * 6) }, () => pathGen(r));
const cls = (paths) => classify(paths, null, 'project/');
const MD = ['#', '##', '**Date:**', '**Made by:**', '**Status:**', 'Accepted', 'Challenge', '—', '2026-11-26', 'April', '\n', '---', '- [ ]', 'Mario', 'Dissent', '|', '`x`'];

results.push(
  forAll('map-gate: a path under the map dir\'s surfaces/ or record/ is never material (exempt wins, §35)', (r) => [...listGen(r), `project/${pick(r, ['surfaces', 'record'])}/${pathGen(r)}`],
    (ps) => cls(ps).materialStaged.every(p => !/^project\/(surfaces|record)\//.test(p)) || JSON.stringify(cls(ps).materialStaged), { cases: 400, seed: 21 }),
  forAll('map-gate: mapTouched holds exactly when a map file is staged', listGen,
    (ps) => cls(ps).mapTouched === ps.some(p => p === 'project/current-status.md' || p === 'project/history.md') || 'mismatch', { cases: 400, seed: 22 }),
  forAll('map-gate: classification ignores the order of staged paths', listGen,
    (ps) => JSON.stringify([...cls(ps).materialStaged].sort()) === JSON.stringify([...cls([...ps].reverse()).materialStaged].sort()) || 'order changed the result', { cases: 300, seed: 23 }),
  forAll('history parser never throws and dates are ISO or null', stringGen(MD, { maxTokens: 30 }),
    (md) => parseHistory(md, 'p', { sourceFile: 'history.md' }).every(e => e.type && (e.date === null || /^\d{4}-\d{2}-\d{2}/.test(e.date))) || 'bad entry', { cases: 300, seed: 24 }),
);

let passed = 0, failed = 0;
const assert = (c, n) => { if (c) passed++; else failed++; console.log(`  ${c ? '✓' : '✗'}  ${n}`); };
for (const r of results) {
  const ok = r.failures.length === 0;
  assert(ok, `${r.name} (${r.cases} cases)`);
  for (const f of r.failures) console.log(`       seed ${f.caseSeed}: ${JSON.stringify(f.input)} (shrunk: ${JSON.stringify(f.shrunk)}) — ${f.detail}`);
}

// The harness itself: a failing property is shrunk to its smallest failing input.
assert(shrink((s) => !s.includes('x'), 'alpha beta x gamma') === 'x', 'shrinking reduces a failing input to its minimal core ("x")');
assert(JSON.stringify(shrink((xs) => !xs.some(x => x.includes('x')), ['keep', 'a x b', 'c'])) === '["x"]', 'a failing list shrinks to its one failing element, itself shrunk');
const planted = forAll('planted failure', () => 'keep a x here', (s) => !s.includes('x'), { cases: 1 });
assert(planted.failures.length === 1 && planted.failures[0].shrunk === 'x', 'forAll reports the shrunk input alongside the original');
console.log(`  properties: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
