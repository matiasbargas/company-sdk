'use strict';

/**
 * health-checks/ratchet.js — the findings ratchet (design §6; protocol §24 extension).
 *
 * Every Mario, Guardian, Staff Engineer or red-team finding lands in the ledger with a disposition:
 *   CHECK <ref>                       it became a deterministic check (ref = the check's path)
 *   REGISTRY <ref>                    it became a registry or claims entry
 *   UNENCODABLE <reason>; <trigger>   it cannot be checked; revisit when the trigger fires
 * A finding class seen twice with no CHECK disposition is an error: the second occurrence is
 * where a check starts to pay for itself (design §3.4).
 *
 * Ledger: <project>/record/ratchet/ledger.jsonl, one JSON object per line.
 */

const fs = require('fs');
const path = require('path');

const DISPOSITIONS = new Set(['CHECK', 'REGISTRY', 'UNENCODABLE']);
const LEDGER = path.join('record', 'ratchet', 'ledger.jsonl');

function ratchetCheck(projectDir) {
  const issues = [];
  const notices = [];
  const file = path.join(projectDir, LEDGER);
  if (!fs.existsSync(file)) {
    notices.push('ratchet: no findings ledger yet (record/ratchet/ledger.jsonl)');
    return { issues, notices };
  }
  const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  const byClass = new Map();
  lines.forEach((line, i) => {
    let row;
    try { row = JSON.parse(line); } catch (_) { issues.push(`ratchet ledger line ${i + 1} is not valid JSON`); return; }
    if (!row.class || !DISPOSITIONS.has(row.disposition)) {
      issues.push(`ratchet ledger line ${i + 1} needs a class and a disposition (CHECK, REGISTRY or UNENCODABLE)`);
      return;
    }
    if (row.disposition !== 'UNENCODABLE' && !row.ref) issues.push(`ratchet ledger line ${i + 1}: ${row.disposition} needs a ref`);
    if (row.disposition === 'UNENCODABLE' && !row.revisit_trigger) issues.push(`ratchet ledger line ${i + 1}: UNENCODABLE needs a revisit_trigger`);
    const seen = byClass.get(row.class) || { count: 0, checked: false };
    seen.count++;
    seen.checked = seen.checked || row.disposition === 'CHECK';
    byClass.set(row.class, seen);
  });
  for (const [cls, seen] of byClass) {
    if (seen.count >= 2 && !seen.checked) {
      issues.push(`ratchet: finding class "${cls}" has occurred ${seen.count} times with no CHECK disposition — write the check`);
    }
  }
  notices.push(`ratchet: ${lines.length} findings in ledger, ${byClass.size} classes`);
  return { issues, notices };
}

module.exports = { ratchetCheck, DISPOSITIONS };
