#!/usr/bin/env node

/**
 * office-day-runs.js — the office-day run record (protocol §37.8 precondition 4).
 *
 *   node scripts/lib/office-day-runs.js --record <result.json>   append one run (the workflow's return)
 *   node scripts/lib/office-day-runs.js                          print the stability verdict
 *
 * Record: project/record/metrics/_office-day-runs.jsonl, one compact line per run. Stable means the
 * last `need` runs fall on distinct dates and none carries an error (failed digest, harvest errors).
 */

'use strict';

const fs = require('fs');
const path = require('path');

const FILE = path.join('project', 'record', 'metrics', '_office-day-runs.jsonl');

function compact(result) {
  const digestError = result.daily_digest && result.daily_digest.error ? String(result.daily_digest.error) : null;
  const harvestErrors = (result.signal_harvest && result.signal_harvest.harvest_errors) || [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(result.date || ''))) throw new Error('an office-day result carries date YYYY-MM-DD');
  return {
    date: result.date,
    needs_human: ((result.surface_sweep && result.surface_sweep.needs_human) || []).length,
    harvested: ((result.signal_harvest && result.signal_harvest.harvested_now) || []).length,
    drift_count: result.status_reconcile ? result.status_reconcile.drift_count : null,
    errors: [...(digestError ? [`digest: ${digestError}`] : []), ...harvestErrors.map(e => `harvest ${e.loop_id}: ${e.error}`)],
  };
}

function readRuns(root) {
  const f = path.join(root, FILE);
  if (!fs.existsSync(f)) return [];
  return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

function stability(root, need) {
  const runs = readRuns(root);
  const last = runs.slice(-need);
  const dates = new Set(last.map(r => r.date));
  const errored = last.filter(r => r.errors && r.errors.length);
  const stable = last.length >= need && dates.size === last.length && errored.length === 0;
  return { stable, runs: runs.length, considered: last.length, distinct_dates: dates.size, errored: errored.map(r => r.date) };
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..', '..');
  const argv = process.argv.slice(2);
  if (argv[0] === '--record') {
    const result = JSON.parse(fs.readFileSync(path.resolve(argv[1]), 'utf8'));
    const line = compact(result);
    fs.mkdirSync(path.dirname(path.join(root, FILE)), { recursive: true });
    fs.appendFileSync(path.join(root, FILE), JSON.stringify(line) + '\n');
    console.log(`  recorded office-day ${line.date} (${line.errors.length} error(s))`);
  } else {
    const s = stability(root, 10);
    console.log(`  office-day: ${s.runs} runs recorded; last ${s.considered}: ${s.distinct_dates} distinct dates, ${s.errored.length} with errors → ${s.stable ? 'STABLE' : 'not yet stable'}`);
  }
}

module.exports = { compact, readRuns, stability, FILE };
