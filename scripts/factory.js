#!/usr/bin/env node

/**
 * factory.js — per-run worktrees for the verified change pipeline (design §4 stage 1, §7).
 *
 *   node scripts/factory.js start <slug>     branch factory/<slug> in its own worktree, from main
 *   node scripts/factory.js finish <slug>    run the suite there, write the PR packet OUTSIDE the
 *                                            repo, and print the draft-PR command for the Owner
 *
 * Never commits on main, never pushes, never opens or merges a PR. The Owner runs the printed
 * command (CHARTER Autonomy Limit 1).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const [cmd, slug] = process.argv.slice(2);
const SLUG = /^[a-z0-9][a-z0-9-]{1,50}$/;
const wtRoot = path.join(path.dirname(root), `${path.basename(root)}-worktrees`);
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim();
const die = (m) => { console.error(`  ✗  ${m}`); process.exit(1); };

if (!['start', 'finish'].includes(cmd)) die('usage: factory.js start|finish <slug>');
if (!slug || !SLUG.test(slug)) die('slug must be lowercase letters, digits and dashes (2–51 chars)');
const branch = `factory/${slug}`;
const wt = path.join(wtRoot, slug);

if (cmd === 'start') {
  if (fs.existsSync(wt)) die(`worktree already exists: ${wt}`);
  const taken = spawnSync('git', ['-C', root, 'rev-parse', '--verify', '--quiet', branch]).status === 0;
  if (taken) die(`branch ${branch} already exists`);
  fs.mkdirSync(wtRoot, { recursive: true });
  git(root, 'worktree', 'add', '-b', branch, wt, 'main');
  console.log(`  ✓  worktree ${wt} on ${branch} (from main)`);
  console.log('     Build in the worktree. Commit there. When done: node scripts/factory.js finish ' + slug);
}

if (cmd === 'finish') {
  if (!fs.existsSync(wt)) die(`no worktree for ${slug}; run start first`);
  const dirty = git(wt, 'status', '--porcelain');
  if (dirty) die(`worktree has uncommitted changes; commit them on ${branch} first`);
  const tests = spawnSync('npm', ['test', '--silent'], { cwd: wt, encoding: 'utf8', timeout: 900000, env: { ...process.env, CI: '1' } });
  const gates = spawnSync('npm', ['run', 'gates', '--silent'], { cwd: wt, encoding: 'utf8', timeout: 900000 });
  const green = tests.status === 0 && gates.status === 0;
  const packetFile = path.join(wtRoot, `${slug}.PR-PACKET.md`);
  const packet = spawnSync(process.execPath, [path.join(wt, 'scripts', 'pr-packet.js'), '--base', 'main', '--out', packetFile], { cwd: wt, encoding: 'utf8' });
  if (packet.status !== 0) die(`could not write the packet: ${packet.stderr}`);
  console.log(`  ${green ? '✓' : '✗'}  suite and gate mutants at ${branch}: ${green ? 'green' : 'RED'}`);
  console.log(`  ✓  packet: ${packetFile}`);
  console.log('     The Owner reviews the packet, then decides. To open a draft PR (not run automatically):');
  console.log(`     git -C ${wt} push -u origin ${branch} && gh pr create --draft --base main --head ${branch} --title "${slug}" --body-file ${packetFile}`);
  process.exit(green ? 0 : 1);
}
