'use strict';

/**
 * conformance.js — the runner re-verifies a landed session (protocol §37.8 precondition 1, P1).
 *
 * After a session finishes `done` with a test command, the runner extracts the company's HEAD
 * (git archive: nothing written to the repo) and runs the command there, as the SANDBOX user
 * (the same `sudo -u` launch the session itself uses). Session-authored code is never run as the
 * Owner. A failing command makes the run `failed` (terminal_reason `conformance_failed`).
 * Without a sandbox the check is recorded as `not_run` and nothing is executed.
 */

const { spawnSync } = require('child_process');
const { resolveCommit } = require('../proofs');

const SHA = /^[0-9a-f]{40}$/;
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const TIMEOUT_MS = 600000;

function landingConformance({ sandbox, repo, testCommand, sudoBin = 'sudo' }) {
  if (!sandbox) return { status: 'not_run', reason: 'no sandbox: session-authored code is not run outside one' };
  if (typeof testCommand !== 'string' || !testCommand.trim()) return { status: 'not_run', reason: 'no testCommand' };
  const sha = resolveCommit(repo, 'HEAD');
  if (!sha || !SHA.test(sha)) return { status: 'failed', reason: 'no commit at HEAD to verify' };
  const script = [
    'set -e',
    'D=$(mktemp -d)',
    'trap "rm -rf \\"$D\\"" EXIT',
    `git -c safe.directory=${shq(repo)} -C ${shq(repo)} archive ${sha} | tar -x -C "$D"`,
    'cd "$D"',
    testCommand,
  ].join('\n');
  const r = spawnSync(sudoBin, ['-n', '-u', sandbox.user, '-H', '/bin/sh', '-c', script], { encoding: 'utf8', timeout: TIMEOUT_MS });
  if (r.error && r.error.code === 'ETIMEDOUT') return { status: 'failed', sha, reason: `test command timed out at ${sha.slice(0, 12)}` };
  if (r.status !== 0) return { status: 'failed', sha, reason: `test command exits ${r.status} at ${sha.slice(0, 12)}` };
  return { status: 'passed', sha, reason: `test command passed at ${sha.slice(0, 12)}` };
}

module.exports = { landingConformance };
