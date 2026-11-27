'use strict';

// LocalRunner + landing hook conformance. Every claude process here is tests/fixtures/fake-claude.js:
// no tokens, no network. This suite is async; run.js awaits the exported promise.

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { createLocalRunner, RUNNER_CONTRACT_VERSION } = require('../src/runner');
const { openLedger } = require('../src/ledger');
const { createSuite, tmpDir } = require('./_helpers');
const { FIXED_NOW, grant, draw } = require('./_fixtures');

const t = createSuite('runner');
const FAKE = path.join(__dirname, 'fixtures', 'fake-claude.js');
const HOOK = path.join(__dirname, '..', 'src', 'landing-hook.js');
const PRICE = { version: 'test-2026-11-14', models: { 'claude-opus-5-5': { in: 1, out: 5, cw: 1.25, cr: 0.1 } } };
const FLOORS = { 'claude-opus-5-5': 0.08 }; // spike 1/2: ~16.7k cache-creation tokens ≈ $0.08 per bare Opus session
const OK_FU = 21136; // fake 'ok' turn: 3*1 + 50*5 + 16706*1.25 = 21135.5 → ceil
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const real = (p) => fs.realpathSync(p);

async function waitFor(pred, label, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { if (pred()) return true; await sleep(20); }
  t.assert(false, `timed out waiting for: ${label}`);
  return false;
}

/** A holding with a ledger, one grant per company, and company clone dirs. */
function setup({ companies = ['acme'], tranche = 100000, scenario = 'ok', concurrency = 1, extraEnv = {}, runnerOpts = {} } = {}) {
  const holdingDir = tmpDir('holding-runner-');
  const ledgerFile = path.join(holdingDir, 'fuel', 'ledger.jsonl');
  const L = openLedger(ledgerFile, { limits: { envelopePerCycle: null }, now: FIXED_NOW });
  const log = path.join(holdingDir, 'fake.log');
  const hookOut = path.join(holdingDir, 'hook.log');
  const cos = companies.map((id) => {
    const p = tmpDir(`co-${id}-`);
    L.append(grant({ grant_id: `g-${id}`, idem_key: `grant-g-${id}`, company: id, mission_id: `m-${id}`, appetite_fu: tranche * 2,
      tranches: [{ size_fu: tranche, proof: { kind: 'verified_surface', ref: `${id}/S-1` } },
        { size_fu: tranche, proof: { kind: 'graduated_cycle', ref: `${id}/C-1` } }] }));
    return { id, path: p };
  });
  const mk = (extra = {}) => createLocalRunner({
    holdingDir, companies: cos, limits: { envelopePerCycle: null, concurrency }, priceTable: PRICE,
    pinnedVersion: '2.1.292', claudeBin: [process.execPath, FAKE], freezePollMs: 25, sessionFloorUsd: FLOORS, allowUnsandboxed: true,
    env: { FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_LOG: log, FAKE_CLAUDE_HOOK_OUT: hookOut, ...extraEnv },
    ...runnerOpts, ...extra,
  });
  return { holdingDir, ledgerFile, L, log, hookOut, cos, runner: mk(), mk };
}
const startOpts = (id, extra = {}) => ({ prompt: 'work', grantId: `g-${id}`, missionId: `m-${id}`, maxTurns: 5,
  model: 'claude-opus-5-5', maxBudgetUsd: 1, ...extra });
const starts = (log) => readJsonl(log).filter(e => e.event === 'start');

function hook(stateFile, toolName, toolInput) {
  const r = spawnSync(process.execPath, [HOOK, '--state', stateFile], {
    input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: toolName, tool_input: toolInput, cwd: '/tmp' }), encoding: 'utf8' });
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  const hso = out && out.hookSpecificOutput;
  return { status: r.status, decision: hso ? hso.permissionDecision : 'none', reason: hso ? hso.permissionDecisionReason : '' };
}

/** Probe: does the current fold accept a pre-freeze session's draw marked after_freeze? */
function foldAcceptsAfterFreeze() {
  const L = openLedger(path.join(tmpDir('probe-'), 'l.jsonl'), { limits: { envelopePerCycle: null }, now: FIXED_NOW });
  L.append(grant());
  const seq = L.read().length;
  L.append({ type: 'freeze', actor: 'holding-owner', idem_key: 'pf', reason: 'probe' });
  try { L.append(draw(1, { after_freeze: true, run_started_seq: seq })); return true; } catch { return false; }
}

function codeOf(fn) { try { fn(); } catch (e) { return e; } return null; }

async function main() {
  t.eq(RUNNER_CONTRACT_VERSION, 1, 'runner contract is versioned (C8/C9)');

  // @covers cap-po-fuel-001 — runner start→done: the runner (actor `runner`) appends a draw with modelUsage counts and a run record
  {
    const s = setup();
    const runId = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'k-1', maxTurns: 3 }));
    t.eq(typeof runId, 'string', 'start returns a runId');
    const st = await s.runner.wait(runId);
    t.eq(st.state, 'done', 'run ends done');
    t.eq(st.terminalReason, 'done', 'terminal reason done');
    const draws = s.L.read().filter(e => e.type === 'draw');
    t.eq(draws.length, 1, 'one draw appended');
    t.eq(draws[0].actor, 'runner', 'draw written as the runner');
    t.eq(draws[0].run_id, runId, 'draw names the run');
    t.eq(draws[0].fu, OK_FU, 'FU = modelUsage × price table');
    const r0 = draws[0].raw[0];
    t.deepEq([draws[0].raw.length, r0.model, r0.in, r0.out, r0.cw, r0.cr], [1, 'claude-opus-5-5', 3, 50, 16706, 0], 'raw counts from modelUsage');
    t.eq(draws[0].model_usage['claude-opus-5-5'].cacheCreationInputTokens, 16706, 'verbatim modelUsage stored');
    const rec = JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${runId}.json`), 'utf8'));
    t.eq(rec.terminal_reason, 'done', 'run record terminal reason');
    t.eq(rec.exit_code, 0, 'run record exit code');
    t.eq(rec.usage.fu_drawn, OK_FU, 'run record usage summary');
    const m = s.runner.meter(runId);
    t.eq(m.length, 1, 'meter returns one UsageEvent');
    t.eq(m[0].kind, 'usage', 'UsageEvent kind usage');
    t.eq(m[0].claude_code_version, '2.1.292', 'UsageEvent carries the pinned CLI version');
    const [st0] = starts(s.log);
    t.eq(real(st0.cwd), real(s.cos[0].path), 'session cwd is the company clone');
    const a = st0.argv;
    t.eq(a[a.indexOf('--max-turns') + 1], '3', '--max-turns passed');
    t.eq(a[a.indexOf('--output-format') + 1], 'stream-json', 'stream-json output');
    t.assert(a.includes('--verbose'), '--verbose passed');
    t.eq(a[a.indexOf('-p') + 1], 'work', 'prompt passed with -p');
    t.eq(fs.existsSync(path.join(s.holdingDir, 'runs', 'acme.lock')), false, 'company lock released after the run');
    t.eq(s.runner.status(runId).state, 'done', 'status after the fact');
  }

  // @covers cap-po-runner-001 — idempotent start (C9): the same idempotencyKey returns the same runId and never spawns twice
  {
    const s = setup();
    const r1 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'same' }));
    const r2 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'same' }));
    t.eq(r2, r1, 'same key → same runId');
    await s.runner.wait(r1);
    const r3 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'same' }));
    t.eq(r3, r1, 'same key after completion → same runId');
    const fresh = s.mk(); // another runner process on the same holding
    t.eq(fresh.start('acme', startOpts('acme', { idempotencyKey: 'same' })), r1, 'idempotent across runner instances (run record on disk)');
    await sleep(100);
    t.eq(starts(s.log).length, 1, 'exactly one session spawned');
    t.eq(s.L.read().filter(e => e.type === 'draw').length, 1, 'exactly one draw');
    const e = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'same', prompt: 'other' })));
    t.eq(e && e.code, 'IDEM_CONFLICT', 'same key with different parameters is refused');
  }

  // @covers cap-po-killswitch-001 — a frozen ledger refuses start (pre-flight), no session spawns
  {
    const s = setup();
    s.L.append({ type: 'freeze', actor: 'holding-owner', idem_key: 'fz', reason: 'halt' });
    const e = codeOf(() => s.runner.start('acme', startOpts('acme')));
    t.eq(e && e.code, 'LEDGER_FROZEN', 'start refused while frozen');
    t.assert(fs.existsSync(path.join(s.holdingDir, 'runs', 'FROZEN')), 'runner writes the freeze flag for the hooks');
    s.L.append({ type: 'unfreeze', actor: 'holding-owner', idem_key: 'ufz', reason: 'resume' });
    const runId = s.runner.start('acme', startOpts('acme'));
    t.eq(fs.existsSync(path.join(s.holdingDir, 'runs', 'FROZEN')), false, 'freeze flag removed after unfreeze');
    await s.runner.wait(runId);
    t.eq(starts(s.log).length, 1, 'only the post-unfreeze run spawned');
  }

  // @covers cap-po-runner-001 — no open tranche FU (infinite fuel) → refusal naming the grant, no session starts
  {
    const s = setup({ tranche: 100 });
    s.L.append(draw(100, { grant_id: 'g-acme', mission_id: 'm-acme', company: 'acme', run_id: 'prior' }));
    const e = codeOf(() => s.runner.start('acme', startOpts('acme')));
    t.eq(e && e.code, 'TRANCHE_EXHAUSTED', 'exhausted tranche refuses start even with infinite fuel');
    t.assert(e && e.message.includes('g-acme'), 'refusal names the grant');
    const e2 = codeOf(() => s.runner.start('acme', startOpts('acme', { grantId: 'g-nope' })));
    t.eq(e2 && e2.code, 'NO_LIVE_GRANT', 'missing grant refused');
    const e3 = codeOf(() => s.runner.start('acme', startOpts('acme', { missionId: 'm-other' })));
    t.eq(e3 && e3.code, 'MISSION_MISMATCH', 'grant for another mission refused');
    const e4 = codeOf(() => s.runner.start('acme', startOpts('acme', { maxTurns: undefined })));
    t.eq(e4 && e4.code, 'MAX_TURNS_REQUIRED', 'a stop condition (maxTurns) is required');
    const e5 = codeOf(() => s.runner.start('ghost', startOpts('acme')));
    t.eq(e5 && e5.code, 'UNKNOWN_COMPANY', 'unregistered company refused');
    await sleep(100);
    t.eq(starts(s.log).length, 0, 'no session spawned for any refusal');
  }

  // @covers cap-po-budget-001 — runner records an overshoot (spike run-a stream) as draw up to the cap + overrun
  {
    const s = setup({ tranche: 10000, scenario: 'budget' });
    const runId = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(runId);
    t.eq(st.terminalReason, 'budget', 'error_max_budget_usd → terminal reason budget');
    const evs = s.L.read();
    const d = evs.find(e => e.type === 'draw');
    const o = evs.find(e => e.type === 'overrun');
    t.eq(d && d.fu, 10000, 'draw capped at the open tranche FU');
    t.eq(o && o.fu, 20905 - 10000, 'overrun for the excess');
    t.eq(s.L.fold().grants['g-acme'].overrun_outstanding_fu, 10905, 'overrun to be recovered from the next tranche');
  }

  // @covers cap-po-fuel-001 — a session killed mid-run (no result line) is recorded as unmetered, never zero
  {
    const s = setup({ scenario: 'killed' });
    const runId = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(runId);
    t.eq(st.state, 'interrupted', 'killed session → interrupted');
    t.eq(st.terminalReason, 'killed', 'terminal reason killed');
    const evs = s.L.read();
    t.eq(evs.filter(e => e.type === 'draw').length, 0, 'no draw');
    const u = evs.find(e => e.type === 'unmetered');
    t.assert(u && /no result/.test(u.reason), 'unmetered with the no-result reason');
    t.eq(u && u.run_id, runId, 'unmetered names the run');
  }

  // @covers cap-po-fuel-001 — unknown stream schema fails closed as unmetered (C5)
  {
    const s = setup({ scenario: 'unknown' });
    const runId = s.runner.start('acme', startOpts('acme'));
    await s.runner.wait(runId);
    const evs = s.L.read();
    t.eq(evs.filter(e => e.type === 'draw').length, 0, 'unknown schema: no draw');
    t.eq(evs.filter(e => e.type === 'unmetered').length, 1, 'unknown schema: unmetered');
    t.eq(s.runner.meter(runId)[0].kind, 'unmetered', 'meter() reports the unmetered record');
  }

  // @covers cap-po-fuel-001 — Claude Code version pin (C5): a binary that is not the pinned version never starts a session
  {
    const s = setup({ runnerOpts: { pinnedVersion: '9.9.9' } });
    const runId = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(runId);
    t.eq(st.state, 'failed', 'version mismatch → failed');
    t.eq(st.terminalReason, 'error', 'terminal reason error');
    t.assert(/9\.9\.9/.test(st.error || ''), 'error names the pinned version');
    t.eq(starts(s.log).length, 0, 'no session spawned');
  }

  // @covers cap-po-killswitch-001 — stop modes (C9): hard kills now; landing flips the hook to landing and lets the session finish
  {
    const s = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '4000' } });
    const r1 = s.runner.start('acme', startOpts('acme'));
    await waitFor(() => starts(s.log).length === 1, 'hard-stop session started');
    const t0 = Date.now();
    s.runner.stop(r1, { mode: 'hard' });
    const st = await s.runner.wait(r1);
    t.assert(Date.now() - t0 < 3500, 'hard stop does not wait for the session');
    t.eq(st.state, 'interrupted', 'hard stop → interrupted');
    t.eq(st.terminalReason, 'killed', 'hard stop → killed');
    t.assert(s.L.read().some(e => e.type === 'unmetered' && e.run_id === r1), 'hard-stopped session recorded unmetered');

    const s2 = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '600' } });
    const r2 = s2.runner.start('acme', startOpts('acme'));
    await waitFor(() => starts(s2.log).length === 1, 'landing session started');
    s2.runner.stop(r2, { mode: 'landing' });
    t.eq(s2.runner.status(r2).state, 'landing', 'landing stop → state landing');
    const stateFile = path.join(s2.holdingDir, 'runs', `${r2}.state.json`);
    t.eq(hook(stateFile, 'Edit', { file_path: '/x/a.js' }).decision, 'deny', 'landing: hook denies Edit');
    t.eq(hook(stateFile, 'Bash', { command: 'git commit -m wip' }).decision, 'none', 'landing: hook allows git commit');
    const st2 = await s2.runner.wait(r2);
    t.eq(st2.state, 'done', 'landing stop lets the session end at a turn boundary');
    t.eq(st2.terminalReason, 'killed', 'landing stop → terminal reason killed (halted by the holding)');
    t.assert(s2.L.read().some(e => e.type === 'draw' && e.run_id === r2), 'landed session metered as a draw');

    const s3 = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '5000' }, runnerOpts: { landingTimeoutMs: 150 } });
    const r3 = s3.runner.start('acme', startOpts('acme'));
    await waitFor(() => starts(s3.log).length === 1, 'landing-timeout session started');
    s3.runner.stop(r3, { mode: 'landing' });
    const st3 = await s3.runner.wait(r3);
    t.eq(st3.state, 'interrupted', 'landing that overruns its grace period escalates to hard');

    const s4 = setup({ scenario: 'sleep' });
    const q1 = s4.runner.start('acme', startOpts('acme', { idempotencyKey: 'q1' }));
    const q2 = s4.runner.start('acme', startOpts('acme', { idempotencyKey: 'q2' }));
    t.eq(s4.runner.status(q2).state, 'queued', 'second run queued');
    s4.runner.stop(q2, { mode: 'hard' });
    t.eq(s4.runner.status(q2).state, 'interrupted', 'stopping a queued run cancels it');
    await s4.runner.wait(q1);
    await sleep(100);
    t.eq(starts(s4.log).length, 1, 'cancelled queued run never spawned');
  }

  // @covers cap-po-killswitch-001 — freezing the ledger mid-run: flag written, session lands, burn still recorded
  {
    const tools = [{ name: 'Read', input: { file_path: 'a' } }, { name: 'Edit', input: { file_path: 'a.js' } },
      { name: 'Bash', input: { command: 'git stash' } }];
    const s = setup({ scenario: 'tools', extraEnv: { FAKE_CLAUDE_TOOLS: JSON.stringify(tools), FAKE_CLAUDE_TURN_DELAY_MS: '250' } });
    const runId = s.runner.start('acme', startOpts('acme'));
    await waitFor(() => starts(s.log).length === 1, 'tools session started');
    s.L.append({ type: 'freeze', actor: 'holding-owner', idem_key: 'fz-mid', reason: 'halt' });
    await waitFor(() => fs.existsSync(path.join(s.holdingDir, 'runs', 'FROZEN')), 'freeze flag written during the run');
    await waitFor(() => s.runner.status(runId).state !== 'running', 'run leaves running');
    t.eq(s.runner.status(runId).state, 'landing', 'frozen ledger → running session in landing');
    const st = await s.runner.wait(runId);
    t.eq(st.terminalReason, 'frozen', 'terminal reason frozen');
    const decisions = readJsonl(s.hookOut);
    t.eq(decisions.find(d => d.tool === 'Edit').decision, 'deny', 'frozen: Edit denied');
    t.eq(decisions.find(d => d.tool === 'Bash').decision, 'allow', 'frozen: git allowed');
    // Decision (Greg, 2026-11-14): a session that started before the freeze has its draw ACCEPTED,
    // marked after_freeze: true, counted against its grant. The runner always attempts that draw.
    // TODO(fold owner): until fold.js accepts after_freeze draws (see report), the ledger refuses it
    // and the runner falls back to `unmetered` with raw counts. When the fold change lands, the first
    // branch runs; then delete the fallback branch.
    const evs = s.L.read();
    const d = evs.find(e => e.type === 'draw');
    if (foldAcceptsAfterFreeze()) {
      t.assert(d && d.after_freeze === true, 'pre-freeze session: draw accepted with after_freeze: true');
      t.eq(d && d.run_id, runId, 'after_freeze draw names the run');
      t.assert(Number.isSafeInteger(d && d.run_started_seq), 'draw carries the ledger seq the run started at');
      t.eq(s.L.fold().grants['g-acme'].drawn_fu, d && d.fu, 'after_freeze draw counts against the grant');
    } else {
      t.eq(d, undefined, '(fold pending) no draw while frozen');
      const u = evs.find(e => e.type === 'unmetered');
      t.assert(u && /after_freeze/.test(u.reason) && /LEDGER_FROZEN/.test(u.reason) && Array.isArray(u.raw),
        '(fold pending) after_freeze draw attempted, spend kept as unmetered with raw counts');
    }
    const late = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'after-freeze' })));
    t.eq(late && late.code, 'LEDGER_FROZEN', 'a session that would start after the freeze is refused');
  }

  // @covers cap-po-runner-003 — concurrency 1 serializes two starts in different companies
  {
    const s = setup({ companies: ['acme', 'beta'], scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '300' } });
    const a = s.runner.start('acme', startOpts('acme'));
    const b = s.runner.start('beta', startOpts('beta'));
    t.eq(s.runner.status(b).state, 'queued', 'second start waits for the semaphore');
    await Promise.all([s.runner.wait(a), s.runner.wait(b)]);
    const ev = readJsonl(s.log);
    const [sa, sb] = ev.filter(e => e.event === 'start');
    const ea = ev.find(e => e.event === 'end' && e.pid === sa.pid);
    t.assert(ea && sb && ea.t <= sb.t, 'second session starts after the first ends');
    t.eq(s.runner.status(b).state, 'done', 'queued run completes');
  }

  // @covers cap-po-runner-003 — concurrency 2, three runs: at most two at once, never two in one company
  {
    const s = setup({ companies: ['acme', 'beta'], scenario: 'sleep', concurrency: 2, extraEnv: { FAKE_CLAUDE_SLEEP_MS: '400' } });
    const a1 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'a1' }));
    const a2 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'a2' }));
    const b1 = s.runner.start('beta', startOpts('beta', { idempotencyKey: 'b1' }));
    t.eq(s.runner.status(a2).state, 'queued', 'same company waits for its lock');
    t.eq(s.runner.status(b1).state, 'running', 'other company runs in the free slot');
    await Promise.all([a1, a2, b1].map(r => s.runner.wait(r)));
    const ev = readJsonl(s.log);
    const spans = ev.filter(e => e.event === 'start').map(st => ({ cwd: real(st.cwd), s: st.t, e: ev.find(x => x.event === 'end' && x.pid === st.pid).t }));
    let maxPar = 0;
    for (const x of spans) maxPar = Math.max(maxPar, spans.filter(y => y.s <= x.s && y.e > x.s).length);
    t.assert(maxPar <= 2, `at most two at once (saw ${maxPar})`);
    const acme = spans.filter(x => x.cwd === real(s.cos[0].path));
    t.eq(acme.length, 2, 'both acme runs ran');
    t.assert(acme[0].e <= acme[1].s || acme[1].e <= acme[0].s, 'acme runs never overlap');
  }

  // @covers cap-po-runner-003 — the company lock file holds across runner instances (one writer session per repository)
  {
    const s = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '500' }, runnerOpts: { lockRetryMs: 30 } });
    const other = s.mk();
    const r1 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'x1' }));
    await waitFor(() => starts(s.log).length === 1, 'first session started');
    t.assert(fs.existsSync(path.join(s.holdingDir, 'runs', 'acme.lock')), 'company lock file present while running');
    const r2 = other.start('acme', startOpts('acme', { idempotencyKey: 'x2' }));
    const st2 = other.status(r2);
    t.eq(st2.state, 'queued', 'second runner instance cannot take the company');
    t.assert(/acme\.lock/.test(st2.waitingFor || ''), 'status names the lock it waits on');
    await s.runner.wait(r1);
    const fin = await other.wait(r2);
    t.eq(fin.state, 'done', 'second run proceeds after the lock is released');
    const ev = readJsonl(s.log).filter(e => e.event === 'start');
    const end1 = readJsonl(s.log).find(e => e.event === 'end' && e.pid === ev[0].pid);
    t.assert(end1.t <= ev[1].t, 'the two sessions in one company never overlapped');
  }

  // @covers cap-po-runner-003 — runner-owned settings never enable bypass; skip-permissions flags are refused
  {
    const s = setup();
    const runId = s.runner.start('acme', startOpts('acme'));
    await s.runner.wait(runId);
    const a = starts(s.log)[0].argv;
    t.assert(!a.some(x => /dangerously|bypassPermissions|permission-mode/i.test(x)), 'argv has no skip-permissions / bypass');
    const settingsFile = a[a.indexOf('--settings') + 1];
    t.assert(settingsFile.startsWith(s.holdingDir), 'settings file lives in the holding (runner-owned)');
    const raw = fs.readFileSync(settingsFile, 'utf8');
    const settings = JSON.parse(raw);
    t.assert(!raw.includes('bypassPermissions'), 'settings never mention bypassPermissions');
    t.eq(settings.permissions.disableBypassPermissionsMode, 'disable', 'bypass mode disabled');
    t.assert(settings.permissions.defaultMode !== 'bypassPermissions', 'default mode is not bypass');
    t.assert(settings.permissions.deny.some(r => r.includes(s.holdingDir.slice(1))), 'tools are denied the holding directory');
    // P1.6: the session cannot write its own proof sources, nor bypass hooks on commit (protocol §37).
    const denied = (needle) => settings.permissions.deny.some(r => r.includes(needle));
    t.assert(denied('/history.md') && denied('/iterations/**') && denied('/surfaces/**'), 'proof sources (history, iterations, surfaces) are not writable by the session');
    t.assert(denied('--no-verify') && denied('core.hooksPath') && denied('git -c'), 'hook bypass on commit is denied (--no-verify, -c core.hooksPath)');
    t.assert(settings.hooks.PreToolUse[0].hooks[0].command.includes('landing-hook.js'), 'landing hook wired through PreToolUse');
    for (const bad of [['--dangerously-skip-permissions'], ['--permission-mode', 'bypassPermissions'], ['--allow-dangerously-skip-permissions'], ['--settings', '/tmp/x.json']]) {
      const e = codeOf(() => s.mk({ extraArgs: bad }));
      t.eq(e && e.code, 'UNSAFE_FLAG', `extraArgs ${bad.join(' ')} refused`);
    }
    const e = codeOf(() => s.mk({ pinnedVersion: undefined }));
    t.eq(e && e.code, 'PIN_REQUIRED', 'the Claude Code version must be pinned (C5)');
  }

  // @covers cap-po-runner-001 — landing hook: once the working budget is spent, Edit is denied and git commit allowed
  {
    const dir = tmpDir('hook-');
    const stateFile = path.join(dir, 'r.state.json');
    const freezeFlag = path.join(dir, 'FROZEN');
    const write = (st) => fs.writeFileSync(stateFile, JSON.stringify({ run_id: 'r', budget_fu: 100, landing: false, freeze_flag: freezeFlag, ...st }));
    write({ spent_fu: 50 });
    t.eq(hook(stateFile, 'Edit', { file_path: '/c/a.js' }).decision, 'none', 'budget left: hook stays silent (normal permissions apply, never auto-allow)');
    t.eq(hook(stateFile, 'Bash', { command: 'npm test' }).decision, 'none', 'budget left: Bash untouched');
    write({ spent_fu: 100 });
    const denied = hook(stateFile, 'Edit', { file_path: '/c/a.js' });
    t.eq(denied.decision, 'deny', 'budget spent: Edit denied');
    t.assert(/commit/i.test(denied.reason) && /stash/i.test(denied.reason) && /current-status\.md/.test(denied.reason) && /stop/i.test(denied.reason),
      'landing message: commit or stash, update current-status.md, stop');
    for (const tool of ['Write', 'NotebookEdit', 'MultiEdit', 'Task', 'WebFetch', 'mcp__x__y']) {
      t.eq(hook(stateFile, tool, { file_path: '/c/a.js' }).decision, 'deny', `budget spent: ${tool} denied`);
    }
    for (const cmd of ['git commit -m "wip"', 'git add -A', 'git stash', 'git -C /c status', 'git restore --staged a.js', 'git diff --stat', 'git log -3']) {
      t.eq(hook(stateFile, 'Bash', { command: cmd }).decision, 'none', `budget spent: \`${cmd}\` allowed`);
    }
    for (const cmd of ['rm -rf src', 'git status; rm x', 'git log $(rm x)', 'git log `rm x`', 'git diff > out.txt', 'npm test && git commit',
      "git -c alias.x='!cmd' x", 'git commit -m "x"; rm -rf /', 'git add -A && git commit -m wip', 'git status | sh', 'git config core.hooksPath /tmp/h',
      'git --config-env=core.pager=X log', 'git restore a.js', 'git push', 'git x', 'git -c core.pager=sh log', 'git --exec-path=/tmp status',
      'git diff --ext-diff']) {
      t.eq(hook(stateFile, 'Bash', { command: cmd }).decision, 'deny', `budget spent: \`${cmd}\` denied`);
    }
    t.eq(hook(stateFile, 'Write', { file_path: '/c/current-status.md' }).decision, 'none', 'budget spent: status write allowed');
    t.eq(hook(stateFile, 'Read', { file_path: '/c/a.js' }).decision, 'none', 'budget spent: Read allowed (to write the status)');
    write({ spent_fu: 0, landing: true });
    t.eq(hook(stateFile, 'Edit', { file_path: '/c/a.js' }).decision, 'deny', 'operator landing: Edit denied');
    write({ spent_fu: 0 });
    fs.writeFileSync(freezeFlag, 'frozen');
    const fz = hook(stateFile, 'Read', { file_path: '/c/a.js' });
    t.eq(fz.decision, 'deny', 'frozen: every non-git tool denied, Read included');
    t.assert(/frozen/i.test(fz.reason), 'frozen message says so');
    t.eq(hook(stateFile, 'Write', { file_path: '/c/current-status.md' }).decision, 'deny', 'frozen: even status writes denied');
    t.eq(hook(stateFile, 'Bash', { command: 'git commit -m halt' }).decision, 'none', 'frozen: git allowed');
    fs.unlinkSync(freezeFlag);
    fs.unlinkSync(stateFile);
    t.eq(hook(stateFile, 'Edit', { file_path: '/c/a.js' }).decision, 'deny', 'missing state file: fail closed');
    t.eq(hook(stateFile, 'Bash', { command: 'git status' }).decision, 'none', 'missing state file: git still allowed');
  }

  // @covers cap-po-runner-001 — end to end: a session that spends its working budget is landed by the hook, then max-turns honoured
  {
    const tools = [{ name: 'Edit', input: { file_path: 'a.js' } }, { name: 'Bash', input: { command: 'git commit -am wip' } }];
    const s = setup({ tranche: 1000, scenario: 'tools', extraEnv: { FAKE_CLAUDE_TOOLS: JSON.stringify(tools), FAKE_CLAUDE_TURN_DELAY_MS: '300' } });
    const runId = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(runId);
    const d = readJsonl(s.hookOut);
    t.eq(d.length, 2, 'hook ran for both tool calls');
    t.eq(d[0] && d[0].decision, 'deny', 'turn 1 spent the 1000 FU budget → Edit denied');
    t.assert(d[0] && /current-status\.md/.test(d[0].reason), 'denial carries the landing message');
    t.eq(d[1] && d[1].decision, 'allow', 'git commit still allowed');
    t.eq(st.terminalReason, 'budget', 'terminal reason budget');
    const evs = s.L.read();
    t.eq(evs.find(e => e.type === 'draw').fu, 1000, 'draw up to the tranche');
    t.assert(evs.some(e => e.type === 'overrun'), 'excess recorded as overrun');

    const many = Array.from({ length: 4 }, () => ({ name: 'Read', input: { file_path: 'a' } }));
    const s2 = setup({ scenario: 'tools', extraEnv: { FAKE_CLAUDE_TOOLS: JSON.stringify(many) } });
    const r2 = s2.runner.start('acme', startOpts('acme', { maxTurns: 2 }));
    const st2 = await s2.runner.wait(r2);
    t.eq(st2.terminalReason, 'max_turns', '--max-turns honoured → terminal reason max_turns');
  }

  // @covers cap-po-runner-004 — clean env: nothing ANTHROPIC_*/CLAUDE_* inherited from the Owner's shell; only the allowlist + opts.env
  {
    const saved = { ...process.env };
    Object.assign(process.env, { ANTHROPIC_MODEL: 'claude-haiku-4-5', ANTHROPIC_API_KEY: 'sk-owner', CLAUDE_CONFIG_DIR: '/tmp/owner', OWNER_SECRET: 'x' });
    try {
      const s = setup();
      const runId = s.runner.start('acme', startOpts('acme'));
      await s.runner.wait(runId);
      const st = starts(s.log)[0];
      t.assert(!st.envKeys.some(k => /^(ANTHROPIC|CLAUDE)_/.test(k)), `child env has no ANTHROPIC_*/CLAUDE_* (got ${st.envKeys.filter(k => /^(ANTHROPIC|CLAUDE)_/.test(k))})`);
      t.assert(!st.envKeys.includes('OWNER_SECRET'), 'arbitrary Owner env not inherited');
      for (const k of ['PATH', 'HOME']) t.assert(st.envKeys.includes(k), `${k} passed through the allowlist`);
      t.assert(st.envKeys.includes('FAKE_CLAUDE_SCENARIO'), 'variables the runner passes explicitly (opts.env) reach the child');
      const s2 = setup({ extraEnv: { ANTHROPIC_API_KEY: 'sk-company' } });
      const r2 = s2.runner.start('acme', startOpts('acme'));
      await s2.runner.wait(r2);
      t.eq(starts(s2.log)[0].anthropicApiKey, 'sk-company', 'a key the runner sets itself is passed (C14 seam)');
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  }

  // @covers cap-po-runner-004 — model pinned in runner-owned settings and on the command line
  {
    const s = setup();
    const runId = s.runner.start('acme', startOpts('acme'));
    await s.runner.wait(runId);
    const a = starts(s.log)[0].argv;
    t.eq(a[a.indexOf('--model') + 1], 'claude-opus-5-5', '--model passed');
    t.eq(a[a.indexOf('--max-budget-usd') + 1], '1', '--max-budget-usd passed through');
    t.eq(a[a.indexOf('--setting-sources') + 1], 'project', 'user settings are never loaded (--setting-sources project)');
    const e3 = codeOf(() => s.mk({ extraArgs: ['--setting-sources', 'user'] }));
    t.eq(e3 && e3.code, 'UNSAFE_FLAG', 'extraArgs cannot re-enable user settings');
    const settings = JSON.parse(fs.readFileSync(a[a.indexOf('--settings') + 1], 'utf8'));
    t.eq(settings.model, 'claude-opus-5-5', 'settings pin the model');
    t.eq(JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${runId}.json`), 'utf8')).model, 'claude-opus-5-5', 'run record names the model');
    const e = codeOf(() => s.mk({ extraArgs: ['--model', 'x'] }));
    t.eq(e && e.code, 'UNSAFE_FLAG', 'extraArgs cannot override the model');
    const e2 = codeOf(() => s.runner.start('acme', startOpts('acme', { model: undefined })));
    t.eq(e2 && e2.code, 'MODEL_REQUIRED', 'a run must name its model');
  }

  // @covers cap-po-runner-004 — init reports another model (spike 2): hard stop at init, terminalReason model_mismatch, no draw
  {
    const s = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_INIT_MODEL: 'claude-haiku-4-5', FAKE_CLAUDE_SLEEP_MS: '4000' } });
    const t0 = Date.now();
    const runId = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(runId);
    t.assert(Date.now() - t0 < 3500, 'stopped at init, not after the session');
    t.eq(st.state, 'interrupted', 'model mismatch → interrupted');
    t.eq(st.terminalReason, 'model_mismatch', 'terminal reason model_mismatch');
    t.assert(/claude-haiku-4-5/.test(st.error || '') && /claude-opus-5-5/.test(st.error || ''), 'error names both models');
    const evs = s.L.read();
    t.eq(evs.filter(e => e.type === 'draw').length, 0, 'no draw');
    t.assert(evs.some(e => e.type === 'unmetered' && e.run_id === runId), 'whatever ran is still recorded (unmetered), never hidden');
  }

  // @covers cap-po-runner-005 — a per-run cap below the model's session floor is refused at start, naming the floor
  {
    const s = setup();
    const e = codeOf(() => s.runner.start('acme', startOpts('acme', { maxBudgetUsd: 0.02 })));
    t.eq(e && e.code, 'BUDGET_BELOW_FLOOR', '$0.02 cap under the $0.08 Opus floor refused');
    t.assert(e && /0\.08/.test(e.message) && /claude-opus-5-5/.test(e.message), 'refusal names the floor and the model');
    const e2 = codeOf(() => s.runner.start('acme', startOpts('acme', { model: 'claude-haiku-4-5' })));
    t.eq(e2 && e2.code, 'NO_SESSION_FLOOR', 'a model missing from sessionFloorUsd is refused (no invented default)');
    const e3 = codeOf(() => s.runner.start('acme', startOpts('acme', { maxBudgetUsd: undefined })));
    t.eq(e3 && e3.code, 'MAX_BUDGET_REQUIRED', 'a per-run budget is required');
    const e4 = codeOf(() => s.mk({ sessionFloorUsd: undefined }));
    t.eq(e4 && e4.code, 'SESSION_FLOOR_REQUIRED', 'the runner needs the session-floor map');
    const ok = s.runner.start('acme', startOpts('acme', { maxBudgetUsd: 0.08 }));
    await s.runner.wait(ok);
    t.eq(starts(s.log).length, 1, 'only the at-floor run spawned');
  }

  // @covers cap-po-reserve-001 — the runner itself (shared pre-flight, limits from the ledger) refuses a run once the overrun reserve is empty
  {
    const holdingDir = tmpDir('holding-reserve-');
    const ledgerFile = path.join(holdingDir, 'fuel', 'ledger.jsonl');
    const L = openLedger(ledgerFile, { now: FIXED_NOW }); // no genesis: every limit comes from the chain
    L.append({ type: 'limits', actor: 'holding-owner', idem_key: 'limits:1', limits: { envelopePerCycle: 1000000, reclaimCyclesWithoutProof: 1,
      smallBetReserve: 0, smallBetMax: null, overrunReserve: 0.05, proofRevertCommits: 10, concurrency: 1 } });
    L.append({ type: 'price_table', actor: 'holding-owner', idem_key: 'pt:1', price_table: PRICE });
    L.append({ type: 'runner_pin', actor: 'holding-owner', idem_key: 'pin:1', claude_code_version: '2.1.292', session_floor_usd: FLOORS });
    L.append({ type: 'fund', actor: 'holding-owner', idem_key: 'fund:1', amount_fu: 1000000 });
    L.append(grant({ grant_id: 'g-acme', idem_key: 'grant-g-acme', company: 'acme', mission_id: 'm-acme', appetite_fu: 200000,
      tranches: [{ size_fu: 200000, proof: { kind: 'verified_surface', ref: 'acme/S-1' } }] }));
    t.eq(L.fold().pool.reserves.overrun_fu, 50000, 'the ledger limits carve the overrun reserve');
    const co = tmpDir('co-reserve-');
    const log = path.join(holdingDir, 'fake.log');
    const runner = createLocalRunner({ holdingDir, companies: [{ id: 'acme', path: co }], claudeBin: [process.execPath, FAKE], model: 'claude-opus-5-5',
      env: { FAKE_CLAUDE_SCENARIO: 'ok', FAKE_CLAUDE_LOG: log } }); // no priceTable / pin / floors / limits options: all from the ledger
    const d = draw(10, { grant_id: 'g-acme', mission_id: 'm-acme', company: 'acme', run_id: 'prior', session_id: 'ps', result_uuid: 'pu',
      price_table_version: PRICE.version });
    L.append(d);
    L.append({ type: 'overrun', actor: 'runner', idem_key: `${d.idem_key}:overrun`, run_id: 'prior', session_id: 'ps', result_uuid: 'pu',
      fu: 50000, price_table_version: PRICE.version });
    t.eq(L.fold().pool.overrun_reserve_empty, true, 'the reserve is empty');
    const e = codeOf(() => runner.start('acme', startOpts('acme', { maxBudgetUsd: 1, model: 'claude-opus-5-5' })));
    t.eq(e && e.code, 'OVERRUN_RESERVE_EMPTY', 'the runner refuses: overruns stop when the reserve is empty');
    t.eq(starts(log).length, 0, 'no session spawned');
    const bad = codeOf(() => createLocalRunner({ holdingDir, companies: [{ id: 'acme', path: co }], priceTable: { ...PRICE, version: 'other' } }));
    t.eq(bad && bad.code, 'CONFIG_MISMATCH', 'a runner option that contradicts the ledger is refused (the ledger wins)');
    runner.close();
  }

  // @covers cap-po-runner-006 — runner-owned settings carry an explicit session permission profile (work + landing set), never bypass
  {
    const s = setup();
    const runId = s.runner.start('acme', startOpts('acme', { testCommand: 'npm test' }));
    await s.runner.wait(runId);
    const a = starts(s.log)[0].argv;
    const st = JSON.parse(fs.readFileSync(a[a.indexOf('--settings') + 1], 'utf8'));
    const allow = st.permissions.allow || [];
    const co = real(s.cos[0].path);
    t.eq(st.permissions.defaultMode, 'default', 'defaultMode stays default');
    for (const r of ['Read', 'Glob', 'Grep', `Edit(/${co}/**)`, `Write(/${co}/**)`, `Edit(/${co}/current-status.md)`, 'Bash(npm test:*)',
      ...['add', 'commit', 'stash', 'status', 'diff', 'log'].map(g => `Bash(git ${g}:*)`)]) {
      t.assert(allow.includes(r), `allow contains ${r}`);
    }
    t.assert(!allow.some(r => ['Bash', 'Bash(*)', 'Edit', 'Write', 'Edit(**)', 'Write(**)'].includes(r)), 'no unscoped Bash/Edit/Write allow');
    t.assert(!allow.some(r => /^Bash\(git (push|config|-c)/.test(r)), 'no git push/config in the allow list');
    const deny = st.permissions.deny;
    t.assert(deny.includes('Bash(sdk-holding:*)'), 'Bash deny: sdk-holding');
    t.assert(deny.some(r => r.startsWith('Bash(') && r.includes(s.holdingDir.slice(1))), 'Bash deny: the holding path');
    t.assert(deny.some(r => r.startsWith('Bash(') && r.includes('sdk-holding.js')), 'Bash deny: node .../bin/sdk-holding.js');
    const s2 = setup();
    const r2 = s2.runner.start('acme', startOpts('acme'));
    await s2.runner.wait(r2);
    const a2 = starts(s2.log)[0].argv;
    const st2 = JSON.parse(fs.readFileSync(a2[a2.indexOf('--settings') + 1], 'utf8'));
    t.assert(!st2.permissions.allow.some(r => /npm/.test(r)), 'no test command allowed unless the run names one');
  }

  // @covers cap-po-runner-006 — permission_denials recorded; denials with no successful tool_use → no_work_denied, not done
  {
    const tools = [{ name: 'Edit', input: { file_path: 'a.js' } }, { name: 'Bash', input: { command: 'npm test' } }];
    const s = setup({ scenario: 'tools', extraEnv: { FAKE_CLAUDE_TOOLS: JSON.stringify(tools), FAKE_CLAUDE_DENY: 'Edit,Bash' } });
    const runId = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(runId);
    t.eq(st.terminalReason, 'no_work_denied', 'every tool denied → no_work_denied');
    t.eq(st.state, 'failed', 'no_work_denied is not a success');
    const rec = JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${runId}.json`), 'utf8'));
    t.eq((rec.permission_denials || []).length, 2, 'run record lists the permission denials');
    t.eq(rec.permission_denials && rec.permission_denials[0].tool_name, 'Edit', 'denial names the tool');
    t.eq(rec.tool_uses && rec.tool_uses.succeeded, 0, 'run record counts successful tool uses');
    t.assert(s.L.read().some(e => e.type === 'draw' && e.run_id === runId), 'the burn is still drawn');

    const mixed = [{ name: 'Read', input: { file_path: 'a' } }, { name: 'Edit', input: { file_path: 'a.js' } }];
    const s2 = setup({ scenario: 'tools', extraEnv: { FAKE_CLAUDE_TOOLS: JSON.stringify(mixed), FAKE_CLAUDE_DENY: 'Edit' } });
    const r2 = s2.runner.start('acme', startOpts('acme'));
    const st2 = await s2.runner.wait(r2);
    t.eq(st2.terminalReason, 'done', 'some work done → done');
    const rec2 = JSON.parse(fs.readFileSync(path.join(s2.holdingDir, 'runs', `${r2}.json`), 'utf8'));
    t.eq(rec2.permission_denials.length, 1, 'the single denial is still recorded');
  }

  // @covers cap-po-runner-001 — the live burn estimate is labelled an estimate (state file + run record)
  {
    const s = setup();
    const runId = s.runner.start('acme', startOpts('acme'));
    await s.runner.wait(runId);
    const stf = JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${runId}.state.json`), 'utf8'));
    t.eq(stf.estimate, true, 'state file: spent_fu is an estimate');
    t.assert(/snapshot|undercount/i.test(stf.estimate_caveat || ''), 'state file carries the caveat');
    const rec = JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${runId}.json`), 'utf8'));
    t.eq(rec.live_estimate && rec.live_estimate.estimate, true, 'run record: live estimate labelled');
    t.assert(rec.live_estimate && /modelUsage/.test(rec.live_estimate.caveat), 'run record caveat names the authoritative source');
  }

  // @covers cap-po-sandbox-001 — no sandbox configured → run refused (SANDBOX_REQUIRED) unless explicitly allowed unsandboxed
  {
    const s = setup({ runnerOpts: { allowUnsandboxed: false } });
    const e = codeOf(() => s.runner.start('acme', startOpts('acme')));
    t.eq(e && e.code, 'SANDBOX_REQUIRED', 'start refused without a sandbox');
    await sleep(50);
    t.eq(starts(s.log).length, 0, 'no session spawned');
    const s2 = setup();
    const r2 = s2.runner.start('acme', startOpts('acme'));
    await s2.runner.wait(r2);
    const st = starts(s2.log)[0];
    t.assert(st.envKeys.includes('HOLDING_RUN_ID'), 'unsandboxed: HOLDING_RUN_ID still set');
  }

  // @covers cap-po-sandbox-001 — sandbox from the ledger: hook runtime + sessionDir from the `sandbox` event, access pre-flight, key in env only
  {
    const sbxRoot = tmpDir('sbx-');
    const SESS = path.join(sbxRoot, 'sessions');
    fs.mkdirSync(SESS); fs.chmodSync(SESS, 0o755);
    const RUNTIME = { nodePath: path.join(sbxRoot, 'runtime', 'node'), hookPath: path.join(sbxRoot, 'runtime', 'landing-hook.js') };
    const calls = [];
    const fakeSpawn = (cmd, args, options) => {
      calls.push({ cmd, args, options });
      const { EventEmitter } = require('events');
      const { PassThrough } = require('stream');
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.pid = 999999; child.kill = () => {};
      setTimeout(() => { child.stdout.end(); child.stderr.end(); child.emit('close', 1, null); }, 20);
      return child;
    };
    const accessCalls = [];
    let accessProblems = [];
    const checkSandboxAccess = (user, checks) => { accessCalls.push({ user, checks }); return { ok: accessProblems.length === 0, problems: accessProblems }; };
    // TODO(CLI engineer): drop the readSandbox merge once the `sandbox` event carries nodePath/hookPath (fold), and the
    // checkSandboxAccess stub once src/sandbox-access.js lands (the runner imports it by default).
    const withRuntime = (state) => (state.sandbox ? { ...state.sandbox, ...RUNTIME } : null);
    const s = setup({ runnerOpts: { allowUnsandboxed: false, readSandbox: withRuntime, checkSandboxAccess, spawn: fakeSpawn } });
    s.L.append({ type: 'sandbox', actor: 'holding-owner', idem_key: 'sbx-1', user: '_sdkco', home: path.join(sbxRoot, 'home', '_sdkco'), sessionDir: SESS });
    const KEY = 'sk-ant-company-acme';
    const e0 = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb0' })));
    t.eq(e0 && e0.code, 'SANDBOX_KEY_MISSING', 'sandbox without a company key refused');
    fs.mkdirSync(path.join(s.holdingDir, 'keys'), { recursive: true });
    const keyFile = path.join(s.holdingDir, 'keys', 'acme.key');
    fs.writeFileSync(keyFile, `${KEY}\n`, { mode: 0o644 }); fs.chmodSync(keyFile, 0o644);
    const e1 = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb1' })));
    t.eq(e1 && e1.code, 'SANDBOX_KEY_INSECURE', 'a key readable by others is refused');
    fs.chmodSync(keyFile, 0o600);

    // access pre-flight: every unreachable path is named
    accessProblems = [{ label: 'nodePath', path: RUNTIME.nodePath, need: 'x', reason: 'parent /Users/o is 0750' },
      { label: 'company clone', path: s.cos[0].path, need: 'rwx' }];
    const e2 = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb2' })));
    t.eq(e2 && e2.code, 'SANDBOX_ACCESS', 'unreachable paths refuse the run');
    t.assert(e2 && e2.message.includes(RUNTIME.nodePath) && e2.message.includes(s.cos[0].path), 'the refusal names each path');
    const chk = accessCalls[accessCalls.length - 1] || { checks: [] };
    t.eq(chk.user, '_sdkco', 'checked as the sandbox user');
    const need = Object.fromEntries(chk.checks.map(c => [c.label, `${c.path}:${c.need}`]));
    t.deepEq(need, { nodePath: `${RUNTIME.nodePath}:x`, hookPath: `${RUNTIME.hookPath}:r`, claude: `${process.execPath}:x`,
      'company clone': `${s.cos[0].path}:rwx`, sessionDir: `${SESS}:rx` }, 'node x, hook r, claude x, clone rwx, sessionDir rx');
    accessProblems = [];

    // @covers cap-po-sandbox-001 @covers cap-po-hook-integrity-001 — the installed hook is the repo's (sha256) and the sandbox user cannot write it
    const RT = path.dirname(RUNTIME.hookPath);
    const eMissing = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb-h0' })));
    t.eq(eMissing && eMissing.code, 'HOOK_STALE', 'no installed hook → HOOK_STALE');
    t.assert(eMissing && /sandbox setup/.test(eMissing.message), 'the refusal names the fix (rerun sandbox setup and its script)');
    fs.mkdirSync(RT, { recursive: true }); fs.chmodSync(RT, 0o755);
    fs.writeFileSync(RUNTIME.hookPath, `${fs.readFileSync(HOOK, 'utf8')}\n// edited after install\n`, { mode: 0o644 }); fs.chmodSync(RUNTIME.hookPath, 0o644);
    const eStale = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb-h1' })));
    t.eq(eStale && eStale.code, 'HOOK_STALE', 'an installed hook that differs from the repo copy → HOOK_STALE');
    t.assert(eStale && eStale.message.includes(RUNTIME.hookPath) && eStale.message.includes(HOOK) && /sha256/.test(eStale.message),
      'names both copies and the hash');
    t.assert(eStale && eStale.message.includes('install -m 0644'), 'and the reinstall command');
    fs.copyFileSync(HOOK, RUNTIME.hookPath); fs.chmodSync(RUNTIME.hookPath, 0o666);
    const eW = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb-h2' })));
    t.eq(eW && eW.code, 'HOOK_WRITABLE', 'a group/other-writable hook → HOOK_WRITABLE');
    t.assert(eW && eW.message.includes(RUNTIME.hookPath) && /chmod go-w/.test(eW.message), 'names the path and the fix');
    fs.chmodSync(RUNTIME.hookPath, 0o644); fs.chmodSync(RT, 0o777);
    const eD = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb-h3' })));
    t.eq(eD && eD.code, 'HOOK_WRITABLE', 'a writable hook folder (the hook could be swapped) → HOOK_WRITABLE');
    t.assert(eD && eD.message.includes(RT), 'names the folder');
    fs.chmodSync(RT, 0o755);
    t.eq(calls.length, 0, 'no session spawned while the hook is stale or writable');
    const { checkHookIntegrity } = require('../src/runner/sandbox');
    const own = (mode, uid) => ({ mode, uid, isDirectory: () => true });
    const eU = codeOf(() => checkHookIntegrity({ hookPath: RUNTIME.hookPath, ownerUid: process.getuid(),
      stat: (p) => (p === real(RUNTIME.hookPath) ? own(0o100644, 4242) : own(0o040755, process.getuid())) }));
    t.eq(eU && eU.code, 'HOOK_WRITABLE', 'a hook owned by another uid (e.g. the sandbox user) → HOOK_WRITABLE');
    t.eq(checkHookIntegrity({ hookPath: RUNTIME.hookPath, ownerUid: process.getuid(),
      stat: (p) => (p === real(sbxRoot) ? own(0o041777, 0) : fs.statSync(p)) }).ok, true, 'a sticky world-writable ancestor (/Users/Shared, /tmp) is fine');
    t.eq(codeOf(() => checkHookIntegrity({ hookPath: RUNTIME.hookPath, ownerUid: process.getuid(),
      stat: (p) => (p === real(sbxRoot) ? own(0o040777, 0) : fs.statSync(p)) })).code, 'HOOK_WRITABLE', 'a non-sticky world-writable ancestor is not');

    const runId = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb3' }));
    await s.runner.wait(runId);
    t.eq(calls.length, 1, 'one spawn');
    const c = calls[0] || { args: [], options: {} };
    t.eq(c.cmd, 'sudo', 'spawned through sudo');
    const i = c.args.indexOf(FAKE);
    t.deepEq(c.args.slice(0, 5), ['-n', '-u', '_sdkco', '-H', '--preserve-env=ANTHROPIC_API_KEY,HOLDING_RUN_ID'], 'sudo -n -u <user> -H --preserve-env=...');
    t.deepEq(c.args.slice(5, i + 1), [process.execPath, FAKE], 'then the claude binary (no env -i)');
    t.assert(!c.args.some(a => a.includes(KEY)), 'the key appears in no argv element');
    t.deepEq(Object.keys(c.options.env || {}).sort(), ['ANTHROPIC_API_KEY', 'HOLDING_RUN_ID', 'PATH'], 'spawn env has exactly PATH, the key and the run id');
    t.eq(c.options.env && c.options.env.ANTHROPIC_API_KEY, KEY, 'the key travels in the environment');

    // sessionDir comes from the ledger event; per-run subdir 0755, files 0644, no secrets
    const settingsArg = c.args[c.args.indexOf('--settings') + 1];
    t.eq(path.dirname(settingsArg), path.join(SESS, runId), 'settings live in <ledger sessionDir>/<runId>');
    const mode = (f) => fs.statSync(f).mode & 0o777;
    t.eq(mode(path.join(SESS, runId)), 0o755, 'run session dir 0755');
    t.eq(mode(settingsArg), 0o644, 'settings file 0644');
    const stateFile = path.join(SESS, runId, `${runId}.state.json`);
    t.eq(mode(stateFile), 0o644, 'state file 0644');
    t.eq(path.dirname(JSON.parse(fs.readFileSync(stateFile, 'utf8')).freeze_flag), path.join(SESS, runId), 'the freeze flag the hook reads is in the session dir');
    const cmd = JSON.parse(fs.readFileSync(settingsArg, 'utf8')).hooks.PreToolUse[0].hooks[0].command;
    t.eq(cmd, `'${RUNTIME.nodePath}' '${RUNTIME.hookPath}' --state '${stateFile}'`, 'hook command = ledger nodePath + hookPath, never the Owner\'s node or the repo');
    t.assert(!cmd.includes(process.execPath) && !cmd.includes(path.join('src', 'landing-hook.js')), 'no Owner node / repo hook path');
    t.assert(!fs.readFileSync(stateFile, 'utf8').includes(KEY) && !fs.readFileSync(settingsArg, 'utf8').includes(KEY), 'no secret in the session files');

    // a world-writable ledger sessionDir is refused; missing runtime fields refused; no checker → refused
    fs.chmodSync(SESS, 0o777);
    const e3 = codeOf(() => s.runner.start('acme', startOpts('acme', { idempotencyKey: 'sb4' })));
    t.eq(e3 && e3.code, 'SESSION_DIR_INSECURE', 'a world-writable sessionDir is refused');
    fs.chmodSync(SESS, 0o755);
    const noRuntime = s.mk({ allowUnsandboxed: false, readSandbox: undefined, checkSandboxAccess, spawn: fakeSpawn });
    const e4 = codeOf(() => noRuntime.start('acme', startOpts('acme', { idempotencyKey: 'sb5' })));
    t.eq(e4 && e4.code, 'SANDBOX_INVALID', 'a sandbox event without nodePath/hookPath is refused');
    t.assert(e4 && /nodePath/.test(e4.message) && /hookPath/.test(e4.message), 'refusal names the missing fields');
    // the real src/sandbox-access.js: the runtime paths do not exist (and _sdkco may not either) → refused, naming them
    const realCheck = s.mk({ allowUnsandboxed: false, readSandbox: withRuntime, spawn: fakeSpawn, checkSandboxAccess: undefined });
    const e5 = codeOf(() => realCheck.start('acme', startOpts('acme', { idempotencyKey: 'sb6' })));
    t.eq(e5 && e5.code, 'SANDBOX_ACCESS', 'the real access check refuses unreachable runtime paths');
    t.assert(e5 && (e5.message.includes(RUNTIME.nodePath) || /no OS user _sdkco/.test(e5.message)), 'and names what is unreachable');
  }

  // @covers cap-po-runner-001 cap-po-killswitch-001 — fail closed without the hook: landing arms a deadline, then a hard kill
  {
    const s = setup({ tranche: 1000, scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '5000' }, runnerOpts: { landingTimeoutMs: 200 } });
    const t0 = Date.now();
    const r = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(r);
    t.assert(Date.now() - t0 < 4000, 'budget landing is bounded by landingTimeoutMs, not the session');
    t.eq(st.state, 'interrupted', 'forced landing → interrupted');
    t.eq(st.terminalReason, 'budget', 'forced budget landing → terminal reason budget');
    const rec = JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${r}.json`), 'utf8'));
    t.eq(rec.landing_forced, true, 'run record: landing_forced');

    const s2 = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '5000' }, runnerOpts: { landingTimeoutMs: 200 } });
    const r2 = s2.runner.start('acme', startOpts('acme'));
    await waitFor(() => starts(s2.log).length === 1, 'freeze-deadline session started');
    s2.L.append({ type: 'freeze', actor: 'holding-owner', idem_key: 'fz-deadline', reason: 'halt' });
    const st2 = await s2.runner.wait(r2);
    t.eq(st2.state, 'interrupted', 'forced freeze landing → interrupted');
    t.eq(st2.terminalReason, 'frozen', 'forced freeze landing → terminal reason frozen');
    t.eq(JSON.parse(fs.readFileSync(path.join(s2.holdingDir, 'runs', `${r2}.json`), 'utf8')).landing_forced, true, 'landing_forced recorded');
    const s3 = setup();
    const r3 = s3.runner.start('acme', startOpts('acme'));
    await s3.runner.wait(r3);
    t.eq(JSON.parse(fs.readFileSync(path.join(s3.holdingDir, 'runs', `${r3}.json`), 'utf8')).landing_forced, false, 'a normal run is not forced');
  }

  // @covers cap-po-runner-001 — hook execution errors in the stream are recorded and force landing (+ deadline)
  {
    const tools = [{ name: 'Read', input: { file_path: 'a' } }, { name: 'Edit', input: { file_path: 'a.js' } }, { name: 'Edit', input: { file_path: 'b.js' } }];
    const s = setup({ scenario: 'tools', extraEnv: { FAKE_CLAUDE_TOOLS: JSON.stringify(tools), FAKE_CLAUDE_HOOK_FAIL: '1', FAKE_CLAUDE_TURN_DELAY_MS: '400' },
      runnerOpts: { landingTimeoutMs: 150 } });
    const r = s.runner.start('acme', startOpts('acme'));
    const st = await s.runner.wait(r);
    const rec = JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${r}.json`), 'utf8'));
    t.assert(Array.isArray(rec.hook_errors) && rec.hook_errors.length >= 1, 'hook_errors recorded in the run record');
    t.eq(rec.hook_errors && rec.hook_errors[0].exit_code, 126, 'hook error keeps the exit code');
    t.eq(rec.landing_forced, true, 'hook failure forces landing, then the deadline kills');
    t.eq(st.terminalReason, 'hook_failed', 'terminal reason hook_failed');
    t.assert(readJsonl(s.hookOut).length < tools.length, 'the session was stopped before running every tool');
  }

  // @covers cap-po-runner-006 — .git/** and .claude/** are never writable; git hook paths refused in the hook
  {
    const s = setup();
    const r = s.runner.start('acme', startOpts('acme'));
    await s.runner.wait(r);
    const a = starts(s.log)[0].argv;
    const deny = JSON.parse(fs.readFileSync(a[a.indexOf('--settings') + 1], 'utf8')).permissions.deny;
    const co = real(s.cos[0].path);
    for (const dir of ['.git', '.claude']) for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      t.assert(deny.includes(`${tool}(/${co}/${dir}/**)`), `deny ${tool} on <company>/${dir}/**`);
    }
    const dir = tmpDir('hook-git-');
    const stateFile = path.join(dir, 'r.state.json');
    fs.writeFileSync(stateFile, JSON.stringify({ run_id: 'r', budget_fu: 1, spent_fu: 1, landing: false, freeze_flag: path.join(dir, 'FROZEN') }));
    for (const cmd of ['git -c core.hooksPath=/tmp/h commit -m x', 'git config core.hooksPath /tmp/h', 'git diff --output=/tmp/x', 'git log --output /tmp/x']) {
      t.eq(hook(stateFile, 'Bash', { command: cmd }).decision, 'deny', `landing: \`${cmd}\` denied`);
    }
  }

  // @covers cap-po-runner-006 — landing hook git allowlist: alias shell-outs and command chaining are denied
  {
    const dir = tmpDir('hook6-');
    const stateFile = path.join(dir, 'r.state.json');
    fs.writeFileSync(stateFile, JSON.stringify({ run_id: 'r', budget_fu: 10, spent_fu: 10, landing: false, freeze_flag: path.join(dir, 'FROZEN') }));
    t.eq(hook(stateFile, 'Bash', { command: "git -c alias.x='!cmd' x" }).decision, 'deny', "landing: git -c alias.x='!cmd' x denied");
    t.eq(hook(stateFile, 'Bash', { command: 'git commit -m x; rm -rf .' }).decision, 'deny', 'landing: git commit -m x; rm -rf . denied');
    t.eq(hook(stateFile, 'Bash', { command: 'git commit -m x' }).decision, 'none', 'landing: a plain git commit still passes');
    fs.writeFileSync(path.join(dir, 'FROZEN'), 'x');
    t.eq(hook(stateFile, 'Bash', { command: 'git config core.hooksPath /tmp/h' }).decision, 'deny', 'frozen: git config denied');
    t.eq(hook(stateFile, 'Bash', { command: 'git stash' }).decision, 'none', 'frozen: git stash passes');
  }

  // @covers cap-po-killswitch-001 @covers cap-po-firstrun-001 — the landing deadline: --landing-timeout, else the ledger's
  // firstRunLandingTimeoutSec (default 60 s) until the company has one completed real run, else the normal default
  {
    const { DEFAULT_FIRST_RUN_LANDING_TIMEOUT_SEC: D, DEFAULT_LANDING_TIMEOUT_MS: N, resolveLandingTimeout: res } = require('../src/runner/landing');
    t.eq(D, 60, 'first-run default is 60 s');
    t.eq(N, 300000, 'normal default is 5 min');
    t.deepEq(res({ firstRun: true, normalMs: N }), { ms: 60000, source: 'first_run' }, 'first run, no limit recorded → 60 s');
    t.deepEq(res({ firstRun: true, limitSec: 20, normalMs: N }), { ms: 20000, source: 'first_run' }, 'first run → the ledger limit');
    t.deepEq(res({ firstRun: false, limitSec: 20, normalMs: N }), { ms: N, source: 'default' }, 'after a completed run → the normal default');
    t.deepEq(res({ firstRun: true, runSec: 90, normalMs: N }), { ms: 90000, source: 'run' }, '--landing-timeout wins (the Owner chose it)');
    t.deepEq(res({ firstRun: true, normalMs: 150 }), { ms: 150, source: 'default' }, 'the first-run limit never lengthens a shorter runner deadline');

    // the limit lives in the ledger's `limits` event (optional; positive integer seconds)
    const LIM = { envelopePerCycle: null, reclaimCyclesWithoutProof: 1, smallBetReserve: 0, smallBetMax: null, overrunReserve: 0, proofRevertCommits: 10, concurrency: 1 };
    const s = setup({ scenario: 'sleep', extraEnv: { FAKE_CLAUDE_SLEEP_MS: '8000' } });
    t.eq(codeOf(() => s.L.append({ type: 'limits', actor: 'holding-owner', idem_key: 'lim-bad', limits: { ...LIM, firstRunLandingTimeoutSec: 0 } })).code,
      'LIMITS_INVALID', 'firstRunLandingTimeoutSec must be a positive integer');
    s.L.append({ type: 'limits', actor: 'holding-owner', idem_key: 'lim-fr', limits: { ...LIM, firstRunLandingTimeoutSec: 1 } });
    t.eq(s.L.fold().limits.firstRunLandingTimeoutSec, 1, 'the fold carries firstRunLandingTimeoutSec in state.limits');
    const rec = (id) => JSON.parse(fs.readFileSync(path.join(s.holdingDir, 'runs', `${id}.json`), 'utf8'));
    const running = (r, runner) => waitFor(() => runner.status(r).state === 'running', `${r} running`);

    // 1. first run: the 1 s first-run deadline bounds a landing the session never honours
    const r1 = s.runner.start('acme', startOpts('acme', { idempotencyKey: 'fr1' }));
    await running(r1, s.runner);
    t.deepEq([rec(r1).landing_timeout_sec, rec(r1).landing_timeout_source], [1, 'first_run'], 'first run: deadline from firstRunLandingTimeoutSec');
    const t0 = Date.now();
    s.runner.stop(r1, { mode: 'landing' });
    const st1 = await s.runner.wait(r1);
    t.assert(Date.now() - t0 < 4000, `first-run landing bounded by 1 s, not the 5 min default (${Date.now() - t0} ms)`);
    t.eq(rec(r1).landing_forced, true, 'the deadline hard-killed it');
    t.eq(st1.state, 'interrupted', 'an interrupted run is not a completed run');
    s.runner.close();

    // 2. a completed real run (done, metered) ends the first-run rule for this company
    const ok = s.mk({ env: { FAKE_CLAUDE_SCENARIO: 'ok', FAKE_CLAUDE_LOG: s.log } });
    const r2 = ok.start('acme', startOpts('acme', { idempotencyKey: 'fr2' }));
    t.deepEq([(await ok.wait(r2)).state, rec(r2).landing_timeout_source], ['done', 'first_run'], 'the completed run itself still had the first-run deadline');
    ok.close();
    const sl = s.mk({ env: { FAKE_CLAUDE_SCENARIO: 'sleep', FAKE_CLAUDE_SLEEP_MS: '8000', FAKE_CLAUDE_LOG: s.log } });
    const r3 = sl.start('acme', startOpts('acme', { idempotencyKey: 'fr3' }));
    await running(r3, sl);
    t.deepEq([rec(r3).landing_timeout_sec, rec(r3).landing_timeout_source], [300, 'default'], 'after one completed run: the normal default');
    sl.stop(r3, { mode: 'hard' });
    await sl.wait(r3);

    // 3. --landing-timeout (start option landingTimeoutSec) overrides both
    t.eq(codeOf(() => sl.start('acme', startOpts('acme', { idempotencyKey: 'fr-bad', landingTimeoutSec: 0 }))).code, 'INVALID_OPTION', 'landingTimeoutSec must be positive');
    const r4 = sl.start('acme', startOpts('acme', { idempotencyKey: 'fr4', landingTimeoutSec: 0.3 }));
    await running(r4, sl);
    t.deepEq([rec(r4).landing_timeout_sec, rec(r4).landing_timeout_source], [0.3, 'run'], 'an explicit per-run deadline wins');
    const t4 = Date.now();
    sl.stop(r4, { mode: 'landing' });
    await sl.wait(r4);
    t.assert(Date.now() - t4 < 3000 && rec(r4).landing_forced === true, 'and bounds the landing');
    t.eq(codeOf(() => sl.start('acme', startOpts('acme', { idempotencyKey: 'fr4', landingTimeoutSec: 5 }))).code, 'IDEM_CONFLICT',
      'the deadline is part of the idempotent start parameters');
    sl.close();
  }

  return t.done();
}

module.exports = main();
