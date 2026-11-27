#!/usr/bin/env node

/**
 * test-gate-content.js — the Mario gate refuses an entry missing any one required field (P1.2).
 * @covers cap-sess-gate-005  (project/context/spec/sdk-session/claims.yaml)
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const GATE = path.join(__dirname, '..', 'gate-check.js');
let passed = 0, failed = 0;
const assert = (c, n) => { if (c) passed++; else { failed++; console.log(`  ✗  ${n}`); } };

const FIELDS = {
  'Named alternative': '**Named alternative:** Hand-rolled ledger file, rejected because it duplicates history.md.',
  'Reversal cost': '**Reversal cost / trigger:** Moderate; forced by a second company needing isolation.',
  'Near Misses': '### Near Misses\nConsidered a shared sandbox user; dismissed because the runner already isolates per company.',
  'Invariants': '**Invariants:** context/spec/sdk-core/variables.yaml#ledger and test cap-core-ledger-001.',
};
const entry = (omit) => ['# History', '', '## Mario Gate — irreversible review', '**Made by:** Mario',
  ...Object.entries(FIELDS).filter(([k]) => k !== omit).map(([, v]) => v), '**Status:** COMPLETED', ''].join('\n');

function gate(history) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-content-'));
  fs.writeFileSync(path.join(d, 'history.md'), history);
  const r = spawnSync(process.execPath, [GATE, d, '--mario'], { encoding: 'utf8' });
  fs.rmSync(d, { recursive: true, force: true });
  return { code: r.status, err: `${r.stdout}${r.stderr}` };
}

// @covers cap-sess-gate-005
{
  assert(gate(entry(null)).code === 0, 'a complete review with COMPLETED clears');
  for (const field of Object.keys(FIELDS)) {
    const r = gate(entry(field));
    assert(r.code === 1 && r.err.includes(field), `an entry missing only "${field}" is refused and names the field`);
  }
  assert(gate(entry(null).replace('COMPLETED', 'CLEARED')).code === 1, 'CLEARED is not COMPLETED');
}

console.log(`  gate content: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
