'use strict';
// The runner's landing conformance (protocol §37.8 P1): the landed commit's suite runs under the
// sandbox user, never as the Owner; a red suite fails the run; no sandbox means no run at all.
// @covers cap-po-conform-001
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { landingConformance } = require('../src/runner/conformance');
const { createSuite, tmpDir } = require('./_helpers');

const t = createSuite('conformance');

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function repoWith(script) {
  const repo = tmpDir('conf-');
  git(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, 'suite.sh'), script);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'c');
  return repo;
}
// A stand-in for `sudo -n -u <user> -H ...`: drops the four sudo arguments and runs the rest as us.
const shim = path.join(tmpDir('sudo-shim-'), 'sudo');
fs.writeFileSync(shim, '#!/bin/sh\nshift 4\nexec "$@"\n');
fs.chmodSync(shim, 0o755);
const sandbox = { user: 'sdk-sandbox-test' };

{
  const repo = repoWith('exit 0\n');
  const r = landingConformance({ sandbox: null, repo, testCommand: 'sh suite.sh', sudoBin: shim });
  t.eq(r.status, 'not_run', 'no sandbox: the suite is not run at all');
  t.assert(/no sandbox/.test(r.reason), 'the reason names the missing sandbox');
}

{
  const repo = repoWith('exit 0\n');
  const r = landingConformance({ sandbox, repo, testCommand: 'sh suite.sh', sudoBin: shim });
  t.eq(r.status, 'passed', 'a green suite at HEAD passes');
  t.eq(r.sha, git(repo, 'rev-parse', 'HEAD'), 'the verdict names the landed SHA');
  t.eq(git(repo, 'status', '--porcelain'), '', 'the repository is untouched');
}

{
  const repo = repoWith('exit 3\n');
  const r = landingConformance({ sandbox, repo, testCommand: 'sh suite.sh', sudoBin: shim });
  t.eq(r.status, 'failed', 'a red suite fails the landing');
  t.assert(/exits 3/.test(r.reason), 'the exit code is reported');
}

{
  const repo = repoWith('exit 0\n');
  t.eq(landingConformance({ sandbox, repo, testCommand: '  ', sudoBin: shim }).status, 'not_run', 'a blank test command is not run');
  const empty = tmpDir('conf-empty-');
  git(empty, 'init', '-q');
  t.eq(landingConformance({ sandbox, repo: empty, testCommand: 'true', sudoBin: shim }).status, 'failed', 'a repo with no commit fails rather than passing');
}

module.exports = t.done();
