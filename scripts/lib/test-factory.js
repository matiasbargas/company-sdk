#!/usr/bin/env node

/**
 * test-factory.js — the PR packet, the worktree wrapper and the report-only outer loop.
 * @covers cap-sdk-factory-001  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-factory-002  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-factory-003  (project/context/spec/sdk-core/claims.yaml)
 */

'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPTS = path.resolve(__dirname, '..');
let passed = 0, failed = 0;
const assert = (c, n) => { if (c) passed++; else { failed++; console.log(`  ✗  ${n}`); } };
const run = (script, args = []) => spawnSync(process.execPath, [path.join(SCRIPTS, script), ...args], { encoding: 'utf8', timeout: 600000 });

// @covers cap-sdk-factory-001
{
  const r = run('pr-packet.js', ['--base', 'HEAD']);
  assert(r.status === 0 && /## Reversibility class/.test(r.stdout) && /## Capabilities changed/.test(r.stdout) && /## Verification/.test(r.stdout), 'the packet has reversibility, capabilities and verification sections');
  assert(/Owner merges/.test(r.stdout), 'the packet states the Owner merges');
  assert(/Governance paths touched: none/.test(r.stdout), 'an empty range touches no governance path');
}

// @covers cap-sdk-factory-002
{
  assert(run('factory.js', ['start', 'Bad_Slug']).status === 1, 'a slug with capitals or underscores is refused');
  const f = run('factory.js', ['finish', 'never-started-xyz']);
  assert(f.status === 1 && /no worktree/.test(f.stdout + f.stderr), 'finish refuses a run that was never started');
  const src = require('fs').readFileSync(path.join(SCRIPTS, 'factory.js'), 'utf8');
  assert(!/git[^\n]*\bpush\b[^\n]*execFileSync|spawnSync\([^)]*'push'/.test(src) && !/'merge'|'pr', 'merge'/.test(src), 'factory.js never pushes or merges (Autonomy Limit 1)');
}

// @covers cap-sdk-factory-003
{
  const r = run('factory-triggers.js', ['--no-gates']);
  assert(/report only/.test(r.stdout) && /dispatch: BLOCKED/.test(r.stdout), 'the outer loop is report-only while §37.8 preconditions are unmet');
  assert(/P3 revert baseline/.test(r.stdout) && /P4 office-day/.test(r.stdout), 'the unmet preconditions are named');
}

console.log(`  factory: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
