'use strict';

/**
 * prop.js — seeded property checks, dependency-free (design §5 F1, protocol §37.3).
 *
 * forAll(name, gen, property, { cases, seed }) runs `cases` generated inputs. Each case has its own
 * seed, printed on failure, so `gen(seedOf(case))` reproduces the exact input. No shrinking yet:
 * a failing input is reported as generated.
 */

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (r, xs) => xs[Math.floor(r() * xs.length)];
const int = (r, lo, hi) => lo + Math.floor(r() * (hi - lo + 1));

/** Build a generator of strings from a token pool (words, punctuation, unicode, whitespace). */
function stringGen(tokens, { maxTokens = 8 } = {}) {
  return (r) => {
    const n = int(r, 0, maxTokens);
    const out = [];
    for (let i = 0; i < n; i++) out.push(pick(r, tokens));
    return out.join(pick(r, [' ', '  ', '\n', '', ' — ', '. ']));
  };
}

function forAll(name, gen, property, { cases = 200, seed = 1 } = {}) {
  const failures = [];
  for (let i = 0; i < cases; i++) {
    const caseSeed = (seed * 1000003 + i) >>> 0;
    const input = gen(rng(caseSeed));
    let ok, detail;
    try { const res = property(input); ok = res === true || res === undefined; detail = res && res !== true ? res : ''; }
    catch (e) { ok = false; detail = `threw ${e.message}`; }
    if (!ok) { failures.push({ caseSeed, input, detail }); if (failures.length >= 3) break; }
  }
  return { name, cases, failures };
}

module.exports = { rng, pick, int, stringGen, forAll };
