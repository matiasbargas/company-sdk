'use strict';

/**
 * Replay adapter for iteration-cycle.statechart.json. Drives the REAL `sdk-doc iteration` in a
 * throwaway project, and reads the observed state back from the cycle file's `status:` line.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DOC = path.resolve(__dirname, '..', '..', 'doc.js');

function sdkDoc(dir, args) {
  return spawnSync(process.execPath, [DOC, 'iteration', dir, ...args], { encoding: 'utf8', timeout: 60000 });
}

function cycleFile(dir) {
  const loop = path.join(dir, 'iterations', 'discovery');
  const f = fs.readdirSync(loop).find(n => /^iter-\d+\.md$/.test(n));
  return path.join(loop, f);
}

module.exports = {
  create() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sdk-verify-iter-'));
    const r = sdkDoc(dir, ['create', '--loop', 'discovery']);
    if (r.status !== 0) throw new Error(`could not create a cycle: ${r.stderr}`);
    return { dir };
  },
  apply(h, event) {
    const args = event === 'review_graduate'
      ? ['review', '--loop', 'discovery', '--cycle', '1', '--verdict', 'graduate']
      : ['review', '--loop', 'discovery', '--cycle', '1', '--verdict', 'iterate', '--feedback', 'model replay'];
    const r = sdkDoc(h.dir, args);
    const status = (fs.readFileSync(cycleFile(h.dir), 'utf8').match(/^status:\s*"?([^"\n]+)"?/m) || [])[1];
    return { refused: r.status !== 0, state: status };
  },
  destroy(h) {
    fs.rmSync(h.dir, { recursive: true, force: true });
  },
};
