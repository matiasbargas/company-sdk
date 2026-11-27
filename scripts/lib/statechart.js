'use strict';

/**
 * statechart.js — the sdk-verify engine (design §5, F2). Dependency-free, no eval.
 *
 * A statechart file (`*.statechart.json`) declares:
 *   name, adapter        adapter: path (repo-relative) of the module that drives the real code
 *   states               string[]; initial: string; terminal: string[] (no transitions out)
 *   context              { var: initialInt } small integer counters, optional
 *   events               string[]
 *   transitions          [{ from, event, to, guard?, assign? }]  guard: expression; assign: { var: expr }
 *   invariants           [{ id, expr }]  expressions over `state` and context vars; must hold everywhere
 *
 * Expression language (parsed, never executed): integers, 'strings', true/false, identifiers,
 * == != < <= > >= && || ! + - and parentheses.
 *
 * Checks: invariant violations and deadlocks with the shortest counterexample trace; unreachable
 * states; liveness (every reachable non-terminal state can reach a terminal one). Then trace
 * generation and replay: every generated event sequence is applied to the adapter, the real code,
 * and its observed state must equal the model's at every step. A refused event must be refused by
 * the code too. A model that is never replayed is not verification, so a missing adapter fails.
 */

const fs = require('fs');
const path = require('path');

// ─── Expression language ──────────────────────────────────────────────────────

function tokenize(src) {
  const toks = [];
  const re = /\s*(?:(\d+)|'([^']*)'|(==|!=|<=|>=|&&|\|\||[<>!+\-()])|([A-Za-z_][A-Za-z0-9_]*))/y;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new Error(`expression: unexpected character at ${pos} in ${JSON.stringify(src)}`);
    pos = re.lastIndex;
    if (m[1] !== undefined) toks.push({ t: 'num', v: Number(m[1]) });
    else if (m[2] !== undefined) toks.push({ t: 'str', v: m[2] });
    else if (m[3] !== undefined) toks.push({ t: 'op', v: m[3] });
    else toks.push({ t: 'id', v: m[4] });
  }
  return toks;
}

const BINARY = [
  ['||'], ['&&'], ['==', '!='], ['<', '<=', '>', '>='], ['+', '-'],
];

function parseExpr(src) {
  const toks = tokenize(src);
  let i = 0;
  const peek = () => toks[i];
  const eat = (v) => { if (peek() && peek().t === 'op' && peek().v === v) { i++; return true; } return false; };
  function primary() {
    const tk = toks[i++];
    if (!tk) throw new Error(`expression: unexpected end in ${JSON.stringify(src)}`);
    if (tk.t === 'num' || tk.t === 'str') return { k: 'lit', v: tk.v };
    if (tk.t === 'id') {
      if (tk.v === 'true') return { k: 'lit', v: true };
      if (tk.v === 'false') return { k: 'lit', v: false };
      return { k: 'id', v: tk.v };
    }
    if (tk.v === '(') { const e = level(0); if (!eat(')')) throw new Error(`expression: missing ) in ${JSON.stringify(src)}`); return e; }
    if (tk.v === '!') return { k: 'not', e: primary() };
    if (tk.v === '-') return { k: 'neg', e: primary() };
    throw new Error(`expression: unexpected ${tk.v} in ${JSON.stringify(src)}`);
  }
  function level(depth) {
    if (depth === BINARY.length) return primary();
    let left = level(depth + 1);
    while (peek() && peek().t === 'op' && BINARY[depth].includes(peek().v)) {
      const op = toks[i++].v;
      left = { k: 'bin', op, l: left, r: level(depth + 1) };
    }
    return left;
  }
  const e = level(0);
  if (i !== toks.length) throw new Error(`expression: trailing tokens in ${JSON.stringify(src)}`);
  return e;
}

function evalExpr(node, env) {
  switch (node.k) {
    case 'lit': return node.v;
    case 'id':
      if (!(node.v in env)) throw new Error(`expression: unknown name "${node.v}"`);
      return env[node.v];
    case 'not': return !evalExpr(node.e, env);
    case 'neg': return -evalExpr(node.e, env);
    case 'bin': {
      if (node.op === '&&') return evalExpr(node.l, env) && evalExpr(node.r, env);
      if (node.op === '||') return evalExpr(node.l, env) || evalExpr(node.r, env);
      const l = evalExpr(node.l, env), r = evalExpr(node.r, env);
      switch (node.op) {
        case '==': return l === r;
        case '!=': return l !== r;
        case '<': return l < r;
        case '<=': return l <= r;
        case '>': return l > r;
        case '>=': return l >= r;
        case '+': return l + r;
        case '-': return l - r;
      }
    }
  }
  throw new Error(`expression: cannot evaluate ${node.k}`);
}

// ─── Model ────────────────────────────────────────────────────────────────────

function validate(sc) {
  const errors = [];
  const need = (ok, msg) => { if (!ok) errors.push(msg); };
  need(typeof sc.name === 'string' && sc.name, 'name is required');
  need(Array.isArray(sc.states) && sc.states.length > 0, 'states must be a non-empty array');
  const states = new Set(sc.states || []);
  need(states.has(sc.initial), `initial "${sc.initial}" is not a declared state`);
  for (const t of sc.terminal || []) need(states.has(t), `terminal "${t}" is not a declared state`);
  const events = new Set(sc.events || []);
  const ctxVars = Object.keys(sc.context || {});
  for (const [i, t] of (sc.transitions || []).entries()) {
    need(states.has(t.from), `transition ${i}: from "${t.from}" is not a state`);
    need(states.has(t.to), `transition ${i}: to "${t.to}" is not a state`);
    need(events.has(t.event), `transition ${i}: event "${t.event}" is not declared`);
    need(!(sc.terminal || []).includes(t.from), `transition ${i}: leaves terminal state "${t.from}"`);
  }
  for (const inv of sc.invariants || []) {
    try { parseExpr(inv.expr); } catch (e) { errors.push(`invariant ${inv.id}: ${e.message}`); }
  }
  for (const t of sc.transitions || []) {
    try { if (t.guard) parseExpr(t.guard); for (const e of Object.values(t.assign || {})) parseExpr(e); } catch (e) { errors.push(e.message); }
  }
  void ctxVars;
  return errors;
}

function compile(sc) {
  const errors = validate(sc);
  if (errors.length) throw new Error(`invalid statechart ${sc.name || '?'}: ${errors.join('; ')}`);
  const ctxKeys = Object.keys(sc.context || {});
  const transitions = (sc.transitions || []).map(t => ({
    ...t,
    guardAst: t.guard ? parseExpr(t.guard) : null,
    assignAst: Object.fromEntries(Object.entries(t.assign || {}).map(([k, v]) => [k, parseExpr(v)])),
  }));
  const invariants = (sc.invariants || []).map(inv => ({ ...inv, ast: parseExpr(inv.expr) }));
  const initialCtx = { ...(sc.context || {}) };
  const env = (state, ctx) => ({ state, ...ctx });
  // A configuration is { state, ctx }. Enabled transitions are those whose event matches and guard holds.
  function enabled(cfg, event) {
    return transitions.filter(t => t.from === cfg.state && t.event === event && (!t.guardAst || evalExpr(t.guardAst, env(cfg.state, cfg.ctx))));
  }
  function step(cfg, event) {
    const ts = enabled(cfg, event);
    if (!ts.length) return null;
    const t = ts[0];
    const ctx = { ...cfg.ctx };
    for (const [k, ast] of Object.entries(t.assignAst)) {
      if (!ctxKeys.includes(k)) throw new Error(`assign to undeclared context var "${k}"`);
      ctx[k] = evalExpr(ast, env(cfg.state, cfg.ctx));
    }
    return { state: t.to, ctx };
  }
  const key = (cfg) => JSON.stringify([cfg.state, ctxKeys.map(k => cfg.ctx[k])]);
  const violated = (cfg) => invariants.filter(inv => !evalExpr(inv.ast, env(cfg.state, cfg.ctx)));
  return { sc, transitions, invariants, initial: { state: sc.initial, ctx: initialCtx }, enabled, step, key, violated };
}

// Defaults come from limits.js (§16.1); scripts/verify.js passes the project's values in.
const limitsDefault = { maxStates: 10000, traceDepth: 6, maxTraces: 500 };

/** Explore the reachable configurations breadth-first; report violations with shortest traces. */
function explore(model, opts = {}) {
  const max = opts.maxStates || limitsDefault.maxStates;
  const { sc } = model;
  const seen = new Map();
  const start = model.initial;
  seen.set(model.key(start), { cfg: start, parent: null, event: null });
  const queue = [start];
  const findings = [];
  const traceTo = (k) => { const out = []; let cur = seen.get(k); while (cur.parent) { out.unshift(cur.event); cur = seen.get(cur.parent); } return out; };
  let truncated = false;
  for (let qi = 0; qi < queue.length; qi++) {
    const cfg = queue[qi];
    const k = model.key(cfg);
    for (const inv of model.violated(cfg)) findings.push({ kind: 'invariant', id: inv.id, state: cfg.state, trace: traceTo(k) });
    const events = (sc.events || []).filter(e => model.enabled(cfg, e).length);
    const isTerminal = (sc.terminal || []).includes(cfg.state);
    if (!events.length && !isTerminal) findings.push({ kind: 'deadlock', state: cfg.state, trace: traceTo(k) });
    for (const e of events) {
      const next = model.step(cfg, e);
      const nk = model.key(next);
      if (seen.has(nk)) continue;
      if (seen.size >= max) { truncated = true; continue; }
      seen.set(nk, { cfg: next, parent: k, event: e });
      queue.push(next);
    }
  }
  const reached = new Set([...seen.values()].map(v => v.cfg.state));
  const unreachable = sc.states.filter(s => !reached.has(s));
  for (const s of unreachable) findings.push({ kind: 'unreachable', state: s, trace: [] });
  // Liveness: every reached non-terminal state can reach a terminal state.
  const terminals = new Set(sc.terminal || []);
  const canFinish = new Set([...terminals].filter(t => reached.has(t)));
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of model.transitions) if (canFinish.has(t.to) && !canFinish.has(t.from) && reached.has(t.from)) { canFinish.add(t.from); grew = true; }
  }
  for (const s of reached) if (!terminals.has(s) && !canFinish.has(s)) findings.push({ kind: 'liveness', state: s, trace: [] });
  return { configurations: seen.size, truncated, findings, seen, reached };
}

/** Generate event sequences of length ≤ depth, depth-first in declared order, capped at maxTraces. */
function generateTraces(model, opts = {}) {
  const depth = opts.depth || limitsDefault.traceDepth;
  const cap = opts.maxTraces || limitsDefault.maxTraces;
  const out = [];
  // Every declared event is tried at every step, including ones the model refuses: the code must
  // refuse them too. A refused event leaves the model where it is.
  const walk = (cfg, trace) => {
    if (out.length >= cap) return;
    if (trace.length) out.push(trace);
    if (trace.length >= depth) return;
    for (const e of model.sc.events) {
      const next = model.step(cfg, e) || cfg;
      walk(next, [...trace, e]);
      if (out.length >= cap) return;
    }
  };
  walk(model.initial, []);
  return out;
}

/**
 * Replay traces against the real code. The adapter exports:
 *   create() → handle (a fresh real instance); apply(handle, event) → { state, refused }
 *   refused: true when the code rejected the event. state: the state the code is now in.
 * Every step must agree with the model, both on state and on refusal.
 */
function replay(model, adapter, traces) {
  const divergences = [];
  for (const trace of traces) {
    const handle = adapter.create();
    let cfg = model.initial;
    for (let i = 0; i < trace.length; i++) {
      const event = trace[i];
      const next = model.step(cfg, event);
      let observed;
      try { observed = adapter.apply(handle, event); } catch (e) { observed = { refused: false, state: `error: ${e.message}` }; }
      const expectRefused = next === null;
      if (observed.refused !== expectRefused || (!expectRefused && observed.state !== next.state)) {
        divergences.push({ trace: trace.slice(0, i + 1), event, expected: expectRefused ? 'refused' : next.state, observed: observed.refused ? 'refused' : observed.state });
        break;
      }
      if (!expectRefused) cfg = next;
    }
    if (adapter.destroy) adapter.destroy(handle);
  }
  return divergences;
}

function loadStatechart(file) {
  const sc = JSON.parse(fs.readFileSync(file, 'utf8'));
  return sc;
}

/** Mermaid stateDiagram for human sign-off (design §5, the /statechart pattern). */
function toMermaid(sc) {
  const lines = ['stateDiagram-v2', `  [*] --> ${sc.initial}`];
  for (const t of sc.transitions || []) lines.push(`  ${t.from} --> ${t.to}: ${t.event}${t.guard ? ` [${t.guard}]` : ''}`);
  for (const s of sc.terminal || []) lines.push(`  ${s} --> [*]`);
  return lines.join('\n');
}

module.exports = { parseExpr, evalExpr, validate, compile, explore, generateTraces, replay, loadStatechart, toMermaid, limitsDefault };
