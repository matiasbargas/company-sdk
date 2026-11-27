#!/usr/bin/env node

/**
 * test-capability-coverage.js — capabilities cannot be lost silently across versions.
 * @covers cap-sdk-capabilities-001  (project/context/spec/sdk-core/claims.yaml)
 *
 * Rules (protocol.md §30, "Specs outlive implementations"):
 *   1. Every `status: built` capability lists ≥1 conformance id.
 *   2. Every conformance id of a built capability appears as `@covers <id>` in a file that runs
 *      in `npm test` (a script named in package.json "test", or a packages/<pkg>/tests file).
 *   3. Every `@covers` names a capability that exists (no orphan tags after a rename).
 *   4. `planned` capabilities are listed, not failed; they are the build backlog.
 *   5. `unpinned` = the behaviour exists but no test pins it yet (the inventory's honest debt);
 *      `defect` = a test proved the behaviour differs from the spec (a known bug to fix).
 *      Both are reported, not failed, so the denominator stays true.
 *   6. (P1.3) A coverage tag in a test file must sit over code that asserts. A tag over code with no
 *      assert/eq/check call is a label, not a test, and does not count as coverage.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { loadCapabilities, findCovers } = require('./capabilities');

// Default: the SDK repo itself. `--project <dir>`: a generated project (§37.9), whose spec lives in
// <dir>/context/spec and whose tests are any test files in the project (no package.json needed).
const argv = process.argv.slice(2);
const projectArg = argv.includes('--project') ? argv[argv.indexOf('--project') + 1] : null;
const root = projectArg ? path.resolve(projectArg) : path.resolve(__dirname, '..', '..');
const specRoot = projectArg ? path.join(root, 'context', 'spec') : path.join(root, 'project', 'context', 'spec');
const pkgFile = path.join(root, 'package.json');
const testScript = !projectArg && fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).scripts.test : '';

let passed = 0;
const failures = [];
const check = (c, n) => { if (c) passed++; else failures.push(n); };

const caps = loadCapabilities(specRoot);
const known = new Set(caps.map(c => c.id));
const scanRoots = projectArg ? [root] : [path.join(root, 'scripts'), path.join(root, 'packages')];
const covers = findCovers(scanRoots.filter(r => fs.existsSync(r)));
const runsInNpmTest = (file) => {
  const rel = path.relative(root, file).split(path.sep).join('/');
  if (projectArg) return !rel.includes('node_modules/') && /(^|\/)(tests?\/|test-[^/]*\.[cm]?[jt]s$|[^/]*\.(test|spec)\.[cm]?[jt]s$)/.test(rel);
  return testScript.includes(rel) || /^packages\/[^/]+\/tests\//.test(rel);
};

check(caps.length > 0, `at least one capability spec exists under ${path.relative(root, specRoot) || '.'}`);
for (const c of caps.filter(c => c.status === 'built')) {
  check(c.conformance.length > 0, `${c.id} (built) lists at least one conformance id`);
  for (const id of c.conformance) {
    const files = (covers.get(id) || []).filter(runsInNpmTest);
    check(files.length > 0, `${c.id}: conformance "${id}" is covered by a test that runs in npm test`);
  }
}
for (const [id, files] of covers) {
  const isConformanceId = caps.some(c => c.conformance.includes(id));
  check(known.has(id) || isConformanceId, `@covers ${id} (in ${path.relative(root, files[0])}) names an existing capability`);
}

// Rule 6: the text under a tag runs from the line after it to the next tag line or section banner.
// A tag in a file's header comment covers the whole file, since its "block" is prose.
const ASSERTION = /\b(assert|eq|check|ok|throws|rejects|match)\w*\s*\(|\.(assert|eq|deepEq|ok|throws|rejects|match)\w*\s*\(/;
function tagHasAssertion(file, id) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const tags = lines.map((l, i) => (l.includes(`@covers ${id}`) ? i : -1)).filter(i => i >= 0);
  // Every occurrence is judged on its own: a second, empty tag must not hide behind a first, good one.
  return tags.every(tagAt => {
    if (/^\s*\*/.test(lines[tagAt])) return ASSERTION.test(lines.join('\n'));
    // Consecutive tag lines share one block: skip past the run, then read until the next tag or banner.
    let start = tagAt + 1;
    while (start < lines.length && /@covers /.test(lines[start])) start++;
    const tail = [];
    for (let i = start; i < lines.length; i++) {
      if (/@covers /.test(lines[i]) || /^\s*\/\/ ═/.test(lines[i])) break;
      tail.push(lines[i]);
    }
    return ASSERTION.test(tail.join('\n'));
  });
}
for (const [id, files] of covers) {
  for (const file of files.filter(f => /\/tests?\/|test-[^/]*\.js$/.test(f) && runsInNpmTest(f))) {
    check(tagHasAssertion(file, id), `@covers ${id} in ${path.relative(root, file)} tags a block with no assertion`);
  }
}

// P2.1 (design §4): a claim may name its expected proof. Unknown kinds fail; built claims without
// one are a debt line, reported not failed, so the denominator stays honest.
const PROOF_KINDS = new Set(['transcript', 'assertion', 'property', 'human']);
for (const c of caps) {
  if (c.proof !== undefined) check(PROOF_KINDS.has(c.proof), `${c.id} names proof "${c.proof}", which is not one of transcript, assertion, property, human`);
}
const noProof = caps.filter(c => c.status === 'built' && !c.proof).length;
console.log(`  expected-proof debt: ${noProof} built capabilities without a proof: field`);

const pinned = caps.filter(c => c.status === 'built').length;
const existing = caps.filter(c => ['built', 'unpinned', 'defect'].includes(c.status)).length;
console.log(`  behaviour coverage: ${pinned} of ${existing} existing capabilities pinned by tests (${existing ? Math.round(100 * pinned / existing) : 0}%)`);
const byStatus = caps.reduce((m, c) => (m[c.status] = (m[c.status] || 0) + 1, m), {});
for (const f of failures) console.log(`  ✗  ${f}`);
console.log(`  capability coverage: ${passed} passed, ${failures.length} failed  (${Object.entries(byStatus).map(([k, v]) => `${v} ${k}`).join(', ')})`);
process.exit(failures.length ? 1 : 0);
