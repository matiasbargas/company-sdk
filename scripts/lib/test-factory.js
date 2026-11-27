#!/usr/bin/env node

/**
 * test-factory.js — the PR packet, the worktree wrapper and the report-only outer loop.
 * @covers cap-sdk-factory-001  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-factory-002  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-factory-003  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-factory-004  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-factory-005  (project/context/spec/sdk-core/claims.yaml)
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

// @covers cap-sdk-factory-004
{
  const fs = require('fs');
  const os = require('os');
  const { execFileSync } = require('child_process');
  const { measure } = require('./revert-baseline');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'baseline-'));
  const g = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const commit = (file, text, msg) => { fs.writeFileSync(path.join(repo, file), text); g('add', '-A'); g('commit', '-qm', msg); return g('rev-parse', 'HEAD'); };
  g('init', '-q');
  commit('base.txt', 'b', 'base');
  commit('f1.txt', '1', 'feat: agent A\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  commit('f1.txt', '2', 'fix: correct A');
  const b = commit('f2.txt', '1', 'feat: agent B\n\nCo-Authored-By: Claude <noreply@anthropic.com>');
  commit('f2.txt', '', `Revert "feat: agent B"\n\nThis reverts commit ${b}.`);
  const r = measure(repo, { window: 5 });
  assert(r.agent_commits === 2 && r.reverted === 1 && r.revert_rate === 0.5, 'agent commits are trailer-marked; a git revert of one counts (1 of 2)');
  assert(r.fixups === 1 && r.fixup_rate === 0.5, 'a fix commit touching the agent commit\'s files within the window is its fix-up');
  assert(measure(repo, { window: 0 }).fixups === 0, 'outside the window, a later fix is not a fix-up');
  fs.rmSync(repo, { recursive: true, force: true });
}

// @covers cap-sdk-factory-005
{
  const fs = require('fs');
  const os = require('os');
  const { compact, stability, FILE } = require('./office-day-runs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-'));
  const write = (rows) => { fs.mkdirSync(path.dirname(path.join(root, FILE)), { recursive: true }); fs.writeFileSync(path.join(root, FILE), rows.map(x => JSON.stringify(x)).join('\n') + '\n'); };
  const day = (i, errors = []) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, errors });
  assert(stability(root, 10).stable === false, 'no runs recorded is not stable');
  write(Array.from({ length: 10 }, (_, i) => day(i)));
  assert(stability(root, 10).stable === true, 'ten error-free runs on distinct dates are stable');
  write([...Array.from({ length: 9 }, (_, i) => day(i)), day(8)]);
  assert(stability(root, 10).stable === false, 'a repeated date does not count twice');
  write(Array.from({ length: 10 }, (_, i) => day(i, i === 4 ? ['digest: boom'] : [])));
  assert(stability(root, 10).stable === false && stability(root, 10).errored.length === 1, 'one errored run in the window breaks stability');
  const c = compact({ date: '2026-12-01', daily_digest: { error: 'x' }, signal_harvest: { harvest_errors: [{ loop_id: 'L1', error: 'y' }] } });
  assert(c.errors.length === 2, 'compact keeps the digest and harvest errors');
  let threw = false; try { compact({}); } catch (_) { threw = true; }
  assert(threw, 'a result without a date is refused');
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`  factory: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
