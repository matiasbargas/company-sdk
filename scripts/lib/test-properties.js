#!/usr/bin/env node

/**
 * test-properties.js — property checks on the parsers (design §5 F1). Seeded, reproducible.
 * @covers cap-sdk-props-001  (project/context/spec/sdk-core/claims.yaml)
 */

'use strict';

const path = require('path');
const { stringGen, forAll, pick } = require('./prop');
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

let passed = 0, failed = 0;
const assert = (c, n) => { if (c) passed++; else failed++; console.log(`  ${c ? '✓' : '✗'}  ${n}`); };
for (const r of results) {
  const ok = r.failures.length === 0;
  assert(ok, `${r.name} (${r.cases} cases)`);
  for (const f of r.failures) console.log(`       seed ${f.caseSeed}: ${JSON.stringify(f.input)} — ${f.detail}`);
}
console.log(`  properties: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
