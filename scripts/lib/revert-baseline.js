#!/usr/bin/env node

/**
 * revert-baseline.js — the agent revert baseline (protocol §37.8 precondition 3, RT-s37-baseline).
 *
 *   node scripts/lib/revert-baseline.js [--repo <dir>] [--write <file>]
 *
 * Agent commits are commits carrying a `Co-Authored-By: Claude` trailer. Over HEAD's first-parent
 * history it measures:
 *   revert rate  agent commits later reverted (git's own "This reverts commit <sha>" line)
 *   fix-up rate  agent commits followed, within limits.factoryFixupWindow commits, by a commit whose
 *                subject starts with "fix" and that touches at least one file the agent commit touched
 * --write records the result (JSON) for the outer loop to read.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { readLimits } = require('./limits');

const AGENT = /co-authored-by:\s*claude/i;

function measure(repo, { window }) {
  const git = (...a) => execFileSync('git', ['-c', `safe.directory=${repo}`, '-C', repo, ...a], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const shas = git('rev-list', '--first-parent', '--reverse', 'HEAD').split('\n').filter(Boolean);
  const commits = shas.map(sha => {
    const msg = git('show', '-s', '--format=%B', sha);
    const files = git('show', '--format=', '--name-only', sha).split('\n').filter(Boolean);
    return { sha, subject: msg.split('\n')[0], agent: AGENT.test(msg), reverts: [...msg.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)].map(m => m[1]), files };
  });
  const reverted = new Set(commits.flatMap(c => c.reverts));
  const agent = commits.filter(c => c.agent);
  const isReverted = (c) => [...reverted].some(r => c.sha.startsWith(r));
  let fixups = 0;
  commits.forEach((c, i) => {
    if (!c.agent) return;
    const later = commits.slice(i + 1, i + 1 + window);
    if (later.some(l => /^fix\b/i.test(l.subject) && l.files.some(f => c.files.includes(f)))) fixups++;
  });
  const n = agent.length;
  const revertedCount = agent.filter(isReverted).length;
  return {
    head: shas[shas.length - 1] || null,
    window,
    commits: commits.length,
    agent_commits: n,
    reverted: revertedCount,
    revert_rate: n ? revertedCount / n : null,
    fixups,
    fixup_rate: n ? fixups / n : null,
  };
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const flag = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const repo = path.resolve(flag('--repo') || path.join(__dirname, '..', '..'));
  const lim = readLimits(path.join(__dirname, '..', '..'));
  const r = { measured_at: new Date().toISOString(), ...measure(repo, { window: lim.factoryFixupWindow }) };
  const pct = (x) => (x === null ? 'n/a' : `${(100 * x).toFixed(2)}%`);
  console.log(`  revert baseline: ${r.agent_commits} agent commits of ${r.commits}; reverted ${r.reverted} (${pct(r.revert_rate)}); fix-ups ${r.fixups} (${pct(r.fixup_rate)}, window ${r.window})`);
  const out = flag('--write');
  if (out) { fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true }); fs.writeFileSync(path.resolve(out), JSON.stringify(r, null, 2) + '\n'); console.log(`  written: ${out}`); }
}

module.exports = { measure };
