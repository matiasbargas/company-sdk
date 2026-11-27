#!/usr/bin/env node

/**
 * test-health-checks.js — the findings ratchet and the moved health checks.
 * @covers cap-sdk-ratchet-001  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-ratchet-002  (project/context/spec/sdk-core/claims.yaml)
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { ratchetCheck } = require('./health-checks/ratchet');

let passed = 0, failed = 0;
const assert = (c, n) => { if (c) passed++; else { failed++; console.log(`  ✗  ${n}`); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-ratchet-'));
const ledger = (rows) => {
  fs.mkdirSync(path.join(dir, 'record', 'ratchet'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'record', 'ratchet', 'ledger.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n');
};
const row = (o) => ({ date: '2026-11-26', source: 'mario', finding: 'f', ...o });

// @covers cap-sdk-ratchet-001
{
  const none = ratchetCheck(dir);
  assert(none.issues.length === 0 && /no findings ledger yet/.test(none.notices[0]), 'no ledger yet is a notice, not an error');
  ledger([row({ class: 'gate-prose', disposition: 'UNENCODABLE', revisit_trigger: 'a second gate', id: 'a' })]);
  assert(ratchetCheck(dir).issues.length === 0, 'a single finding with no CHECK is fine (second occurrence triggers)');
  ledger([row({ class: 'gate-prose', disposition: 'UNENCODABLE', revisit_trigger: 'x', id: 'a' }), row({ class: 'gate-prose', disposition: 'REGISTRY', ref: 'r', id: 'b' })]);
  assert(ratchetCheck(dir).issues.some(i => /"gate-prose" has occurred 2 times/.test(i)), 'a class seen twice with no CHECK is an error');
  ledger([row({ class: 'gate-prose', disposition: 'UNENCODABLE', revisit_trigger: 'x' }), row({ class: 'gate-prose', disposition: 'CHECK', ref: 'checks/gate.js' })]);
  assert(ratchetCheck(dir).issues.length === 0, 'a CHECK disposition in the class clears the repeat');
  ledger([row({ class: 'c', disposition: 'MAYBE', ref: 'x' })]);
  assert(ratchetCheck(dir).issues.some(i => /needs a class and a disposition/.test(i)), 'an unknown disposition is rejected');
  ledger([row({ class: 'c', disposition: 'UNENCODABLE' })]);
  assert(ratchetCheck(dir).issues.some(i => /UNENCODABLE needs a revisit_trigger/.test(i)), 'UNENCODABLE without a revisit trigger is rejected');
  ledger([row({ class: 'c', disposition: 'CHECK' })]);
  assert(ratchetCheck(dir).issues.some(i => /CHECK needs a ref/.test(i)), 'CHECK without a ref is rejected');
  fs.writeFileSync(path.join(dir, 'record', 'ratchet', 'ledger.jsonl'), '{not json\n');
  assert(ratchetCheck(dir).issues.some(i => /not valid JSON/.test(i)), 'a malformed ledger line is reported with its line number');
}

// @covers cap-sdk-ratchet-002
{
  const { claimsQualityCheck } = require('./health-checks/claims-quality');
  const r = claimsQualityCheck(path.join(__dirname, '..', '..', 'project'));
  assert(Array.isArray(r.issues) && Array.isArray(r.notices), 'check 14 moved to health-checks/claims-quality.js returns issues and notices');
  const src = fs.readFileSync(path.join(__dirname, '..', 'health.js'), 'utf8');
  assert(!/require\('\.\/lib\/claims-quality'\)/.test(src), 'health.js no longer inlines the claims-quality call');
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`  health checks: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
