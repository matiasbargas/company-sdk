#!/usr/bin/env node

/**
 * test-statechart.js — the sdk-verify engine catches each defect class it claims to catch.
 * @covers cap-sdk-verify-001  (project/context/spec/sdk-core/claims.yaml)
 * @covers cap-sdk-verify-002  (project/context/spec/sdk-core/claims.yaml)
 */

'use strict';

const sc = require('./statechart');

let passed = 0, failed = 0;
const assert = (c, n) => { if (c) passed++; else { failed++; console.log(`  ✗  ${n}`); } };

const base = { name: 'probe', adapter: 'none', states: ['a', 'b', 'done'], initial: 'a', terminal: ['done'], events: ['go', 'stop'],
  transitions: [{ from: 'a', event: 'go', to: 'b' }, { from: 'b', event: 'stop', to: 'done' }], invariants: [] };
const withT = (extra) => ({ ...base, ...extra });

// @covers cap-sdk-verify-001
{
  const m = sc.compile(base);
  const ex = sc.explore(m);
  assert(ex.findings.length === 0 && ex.configurations === 3, 'a sound chain explores 3 configurations with no findings');
  assert(sc.compile(withT({ transitions: [...base.transitions, { from: 'b', event: 'go', to: 'a' }] })) && sc.explore(sc.compile(withT({ transitions: [...base.transitions, { from: 'b', event: 'go', to: 'a' }] }))).findings.length === 0, 'a cycle that can still finish is live');
  const broken = withT({ invariants: [{ id: 'never-b', expr: "state != 'b'" }] });
  const e1 = sc.explore(sc.compile(broken));
  const v = e1.findings.find(f => f.kind === 'invariant');
  assert(v && v.id === 'never-b' && v.trace.join() === 'go', 'an invariant violation reports the shortest counterexample (go)');
  const dead = withT({ transitions: [{ from: 'a', event: 'go', to: 'b' }] });
  assert(sc.explore(sc.compile(dead)).findings.some(f => f.kind === 'deadlock' && f.state === 'b'), 'a non-terminal state with no way out is a deadlock');
  const un = withT({ states: [...base.states, 'orphan'] });
  assert(sc.explore(sc.compile(un)).findings.some(f => f.kind === 'unreachable' && f.state === 'orphan'), 'an unreachable declared state is reported');
  const trap = withT({ transitions: [{ from: 'a', event: 'go', to: 'b' }, { from: 'b', event: 'go', to: 'b' }] });
  assert(sc.explore(sc.compile(trap)).findings.some(f => f.kind === 'liveness'), 'a reachable state that can never reach a terminal fails liveness');
  let rejected = false;
  try { sc.compile(withT({ transitions: [{ from: 'done', event: 'go', to: 'a' }] })); } catch (e) { rejected = /leaves terminal/.test(e.message); }
  assert(rejected, 'a transition out of a terminal state is rejected at compile time');
}

// @covers cap-sdk-verify-002
{
  const m = sc.compile(base);
  const traces = sc.generateTraces(m, { depth: 3, maxTraces: 1000 });
  assert(traces.some(t => t.join() === 'stop'), 'traces include events the model refuses (the code must refuse them too)');
  const honest = { create: () => ({ s: 'a' }), apply: (h, e) => { const next = ({ a: { go: 'b' }, b: { stop: 'done' } }[h.s] || {})[e]; if (!next) return { refused: true }; h.s = next; return { refused: false, state: next }; } };
  assert(sc.replay(m, honest, traces).length === 0, 'an adapter that matches the model has no divergences');
  const liar = { create: () => ({ s: 'a' }), apply: (h, e) => { const next = ({ a: { go: 'b' }, b: { stop: 'done', go: 'b' } }[h.s] || {})[e]; if (!next) return { refused: true }; h.s = next; return { refused: false, state: next }; } };
  const d = sc.replay(m, liar, traces);
  assert(d.length > 0 && d.some(x => x.expected === 'refused' && x.observed === 'b'), 'code that accepts an event the model forbids is a divergence');
  const wrongState = { create: () => ({}), apply: () => ({ refused: false, state: 'b' }) };
  assert(sc.replay(m, wrongState, [['go']]).length === 0 && sc.replay(m, wrongState, [['go', 'stop']]).length === 1, 'a wrong state is caught at the step where it first differs');
  let threw = false;
  try { sc.compile(withT({ invariants: [{ id: 'bad', expr: 'state ==' }] })); } catch (e) { threw = /invalid statechart/.test(e.message); }
  assert(threw, 'an invariant that does not parse is rejected before any run');
}

console.log(`  statechart engine: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
