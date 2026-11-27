# Verified Change Pipeline: design (draft for the Owner)

**Prepared by:** Greg (CEO), from a CTO, Mario, Test Engineer and red-team consultation (2026-11-26) · **Release:** v2026.Q2.3
**Status:** BUILT, Phases 1–6 in one push (Owner approval and "move ahead", 2026-11-26). Uncommitted on `main`. Open items: RT-s37-prop (shrinking), RT-s37-registry, RT-s37-baseline, RT-s37-ci and RT-s37-f3, listed in protocol §37. RT-s37-landing closed 2026-11-26.
**Owner directive:** "validations and formal verifications across, less work for human until PR time." Model checking uses a dependency-free Node checker (Owner choice, 2026-11-26).
**Proposed protocol home:** new §37 (§33 is reserved for the bet lifecycle, §36 for the portfolio orchestrator draft).

---

## 1. The problem in one paragraph

Agents already write most of our code and all of our prose. Our checks have not kept up. Most of what we call verification is prose that says a check exists, or a check that tests for a heading, a tag or a status line instead of the behaviour. Lauren Tan's warning ("All Code Is Slop (Except Mine)", 2026) is the one that applies: *don't automate a bad loop*. Agents condition on the repo, so a weak pattern becomes the convention the next agent copies. This design makes every step before the PR automatic and deterministic. The Owner's attention goes to one place: a PR packet of evidence, read at merge time.

## 2. Evidence (verified in the repo on 2026-11-26, not taken on an agent's word)

| # | Finding | Where | Why it matters |
|---|---|---|---|
| E1 | "96% covered" means 96% *tagged*. The coverage gate checks for a `@covers` tag, not for an assertion | `scripts/lib/test-capability-coverage.js` l.40-46 | A tagged test with no assertion counts as green |
| E2 | Two deliberate mutants of the memory parser survived. All 100 tests stayed green | `packages/memory/src/schema.js` l.103-104, `ingest.js` l.132 | Parser and classifier tests are example-based and thin at the edges |
| E3 | Live bug: `resolveChallengeOutcome("Not accepted")` returns `accepted`, and `"was not overridden"` returns `overridden` | `packages/memory/src/schema.js` l.101-106 | Challenge outcomes feed calibration, so the corpus can record the wrong answer |
| E4 | The Mario gate passes on a heading plus `COMPLETED`/`CLEARED`. A missing Status is only a warning. Alternatives, reversal cost and near misses are never checked | `scripts/gate-check.js` l.179-197; pinned by `test-cap-session.js` l.706, 712-713 | The irreversibility gate checks the format, not the review |
| E5 | False enforcement claim: "sdk-health … ratchet pattern scan". `health.js` has no ratchet code | `project/LOOP.md` l.108, `history.md` l.66 | The ENFORCEMENT_CLAIMS scan skips `project/`, which is exactly where this claim lives |
| E6 | A prose deferral fired with nobody watching. The refactor-watch said new health checks go in `scripts/lib/health-checks/`, then check 14 was added inline (`51e4ec2`, 2026-11-15). The folder does not exist | `context/spec/_refactor-watch.json`, `scripts/health.js` l.373-378 | "Code is memory": the inline pattern is now the convention |
| E7 | The holding runner trusts the session's own writes. The session may write anywhere in the company root except `.git/` and `.claude/`. Every proof kind reads file content the session can author (`state: verified`, `status: graduated`, a signed DECISION line). Nothing re-runs tests at the landed SHA | `packages/holding/src/runner/settings.js` l.37-58, `proofs.js` l.7-14, 88-129 | An agent can certify itself |
| E8 | Generated projects start with nothing deterministic: no claims, no tests, no hooks, no gate | `project-template/`, protocol §35.4 | Every new project begins on the prose layer |
| E9 | §24 (Halloway Ratchet) ratchets how an agent *solves* a task. It never says a reviewer's *correction* becomes a check. The Known Solution Registry holds 6 trivial rows | `protocol.md` §24 | We have no finding-to-check ratchet |

## 3. Principles

1. **The trust pyramid, our version.** Highest leverage first: (1) structure that is hard to misuse (boundaries, typed CLI contracts, hooks over norms); (2) deterministic checks (tests that assert, lint-like rules, enforcement claims, gates that check content); (3) verification (re-run by someone other than the author, mutation, properties, model-checked statecharts); (4) prose, used for reasons and judgment only; (5) the Owner, at the PR.
2. **The author never verifies itself.** The process that writes the code does not run the gate that accepts it, and does not write the proof that releases money.
3. **Every finding gets a disposition.** A Mario, Guardian, Staff Engineer or red-team finding ends as one of: `CHECK <path>`, `REGISTRY <entry>`, or `UNENCODABLE <reason; revisit trigger>`. Prose-only findings do not close.
4. **Ratchet on the second occurrence.** A finding class gets a new check the second time it appears, not the first. This avoids rule sprawl at our volume (Mario's dissent, §9).
5. **Ban excuses, keep reasons.** Tan banned 99% of comments. Here prose is the product and the way humans keep understanding (Constraint 1, §35). We ban *workaround prose*: "later", "for now", "temporary", "in case", "hack", "TODO" without a ticket id, in code and in role/protocol rules. Reasons live in `history.md`.
6. **The Owner merges.** CHARTER Autonomy Limit 1 stays as it is. The outer loop opens branches and PRs. It never merges, tags or releases.

## 4. The pipeline (per change)

```
 spec ─► build ─► static ─► verify ─► agent review ─► PR packet ─► OWNER MERGES
  0        1        2         3           4              5
```

| Stage | What happens | Deterministic output | Blocks the PR when |
|---|---|---|---|
| **0. Spec** | The change names the capability ids it adds or changes. Each capability carries a `proof:` kind. Irreversible decisions carry invariants in `context/spec/<slug>/variables.yaml`. Lifecycles carry a statechart (`*.statechart.json`) | claims diff | a touched behaviour has no claim, or a `built` claim has no proof |
| **1. Build** | Engineer agent in its own git worktree and branch. Never on `main` | branch | `--no-verify` or `-c core.hooksPath` attempted (hook denies it) |
| **2. Static** | `npm test` static family: docs consistency (now repo-wide, including `project/*.md` except `history.md`), enforcement claims, excuse-prose scan, boundary manifest, `@covers` blocks must assert, gap markers must carry a ticket id and their count may only fall | check report | any check is red |
| **3. Verify** | Runner-side, at the landed SHA, in a clean checkout: full suite; `sdk-verify` model check of every statechart and replay of generated traces against the code; property tests for parsers and classifiers; mutation run on the touched claims | verification report + mutation survivors | red suite, model-check counterexample, trace divergence, or a surviving mutant on a touched claim with no `UNENCODABLE` disposition |
| **4. Agent review** | Fresh-context Mario (if the change touches an irreversible class) and the phase Guardian. Every finding gets a disposition in the ledger (`project/record/ratchet/ledger.jsonl`) | ledger lines | any finding without a disposition |
| **5. PR packet** | `sdk-pr-packet` writes `PR-PACKET.md` into the PR body | one page | never blocks: it is the evidence the Owner reads |

**The PR packet** (what the Owner reads instead of the diff):
- Capabilities changed (claims diff) and the proof kind of each.
- Before/after CLI transcripts for each changed capability (stdout, exit code, file tree written).
- Verification: suite counts at the landed SHA, model-check summary (states explored, invariants held, traces replayed), property runs, mutation score on touched claims and any survivors.
- Agent review: findings and their dispositions. New checks added by this change.
- Reversibility class (reversible / data model / contract / irreversible) and governance paths touched.
- The diff stats. The diff is there to open, not to read line by line.

## 5. Formal verification: three tiers, across the board

The Owner asked for formal verification everywhere. CTO, Mario and Test Engineer independently pushed back on TLA+/Lean as the default for prose plus Node CLIs, and Greg agrees. So "formal" is tiered, and every tier applies everywhere it fits:

| Tier | Applies to | Mechanism |
|---|---|---|
| **F1. Invariants + property tests** | every parser and classifier: `parseHistory`, Bus headers, section finding, `resolveChallengeOutcome`, entry ids (cap-mem-ids-001), map-gate classifier, inbox card builders | seeded generator in `scripts/lib/prop.js` (no dependency): N cases per property, failing seed printed, shrinking by halving |
| **F2. Model-checked statecharts** | every lifecycle: surfaces (§34), iteration cycles (§31), generative loops (§32), claim status (`planned → built → defect → retired`), holding tranche + ledger (§36 draft), and later the bet lifecycle (§33) | `sdk-verify` (below) |
| **F3. Machine proofs** | pure algorithms where a proof is cheaper than a test campaign | none today. Logged as a return ticket, not faked |

**`sdk-verify` (dependency-free explicit-state model checker):**
- **Input:** `*.statechart.json` next to the claims. It holds states, events, guards over a small typed context (`counts`, `flags`, enums), transitions, `invariants` (predicates in a tiny expression language, no `eval`), `terminal` states, and `liveness` goals ("every non-terminal state can reach a terminal one").
- **Checks:** breadth-first exploration up to a bound (`limits.verifyMaxStates`). It reports invariant violations with the shortest counterexample trace, deadlocks, unreachable states, transitions never enabled, and liveness failures.
- **Code conformance (what keeps the model honest):** each statechart names an adapter (`verify/<slug>.adapter.js`) that drives the real code: it creates a temp project, applies an event through the real CLI or module, and reads back the state. `sdk-verify` generates traces from the model (all paths up to depth k, plus random walks with a printed seed), replays them against the adapter, and fails on the first divergence. A model nobody replays against the code is decoration. This step is what makes it verification.
- **Output:** the verification report section of the PR packet, plus a Mermaid rendering of each statechart, so a human can sign off a picture instead of reading code (Tan's `/statechart`).
- **Expression language:** comparison, boolean ops, arithmetic on ints, membership. It is parsed, not evaluated with `eval` or `Function`, so a statechart file cannot execute code.

## 6. The ratchet (Mario's ownership)

- **Ledger:** `project/record/ratchet/ledger.jsonl`, one line per finding: `{id, date, source (mario|guardian|staff|red-team|owner), class, finding, disposition: CHECK|REGISTRY|UNENCODABLE, ref, revisit_trigger?}`.
- **Second-occurrence rule:** `sdk-health` groups ledger lines by `class`. A class seen twice with no `CHECK` disposition becomes a health error.
- **Known Solution Registry (§24):** its trivial rows are replaced by real recurring classes mined from `history.md` corrections.
- **The ratchet scan exists or the claim goes.** E5 is fixed by building the scan into `health.js` (as a module under `scripts/lib/health-checks/`, which also settles E6) and registering it in ENFORCEMENT_CLAIMS.

## 7. Outer loop (opens work, never merges)

| Trigger | Source | Action |
|---|---|---|
| Daily | `workflows/office-day-v0.1.js` on a clock | surfaces needing a human go to the Owner inbox; red checks become tickets |
| Red suite or coverage drop on `main` | `npm test`, capability coverage | ticket + worktree + engineer run → PR with packet |
| Mutation survivor on a `built` claim | weekly `scripts/lib/mutate.js` | ticket: strengthen the test, or record `UNENCODABLE` |
| Second-occurrence finding class | ratchet ledger | ticket for Mario: write the check |
| Owner ticket | inbox / surface | same pipeline |

Not in v1: Slack, Sentry and Datadog triggers (there are no production users yet), auto-merge (Autonomy Limit 1), and runs with concurrency above 1 (a later decision, once a revert baseline exists).

**Preconditions before the outer loop may dispatch (the "bad loop" test):**
1. The runner re-runs the suite at the landed SHA, independently of the session.
2. The session cannot write its own proofs (E7 closed).
3. A revert and fix-up baseline exists over at least 20 manual runs. If the revert rate crosses `limits.factoryRevertFreeze`, the loop freezes itself using the existing freeze event.
4. Office-day output has been stable across 10 manual runs.

## 8. Role changes

| Role file | Change |
|---|---|
| `team/roles/cto.md` | Owns "agent determinism": the boundary manifest (`checks/boundaries.json`) and the project Feature Map (`context/spec/*/claims.yaml` + statecharts). New 5th deliverable: **Determinism plan**, giving each invariant in the brief an enforcement tier (structure > check > verification > prose > human). Prose-only needs a §30 gap marker with a ticket id. Safe-change rule: no outer-loop dispatch until the §7 preconditions hold |
| `team/roles/chief-engineer.md` | Owns the findings ratchet and the Known Solution Registry. Done Definition: every finding has a disposition. The Irreversible Decision Review Template gains `Invariants:` (path to `variables.yaml` + covering test) and `Statechart:` (for lifecycle decisions) |
| `.claude/skills/irreversible-review/SKILL.md` | Step 4b: write invariants and the covering test before sign-off |
| `team/roles/engineer.md` | Done per ticket: claim ids touched; before/after transcripts; the new test shown failing with the fix reverted (paste the failing line); pass counts. Never commits with `--no-verify` |
| `team/roles/test-engineer.md` | Done: mutation survivors for touched claims, plus a one-line "would this catch a regression?" verdict per claim. Ship reviews read the claims diff and transcripts, not the code diff |
| Guardians (`_guardian.md`) | Exit criteria add "deterministic checks green at the landed SHA, runner-verified; capability coverage not lower". Findings go to the ledger with a disposition |
| `protocol.md` §8a example | "Comments decisions in code" becomes "Logs decisions in history.md" (the example currently teaches the excuse pattern) |

## 9. Dissent on record

- **Red-teamer (high confidence):** the killing assumption was "autonomy is limited by trust, so the human can shrink to nothing". In team-sdk the human checkpoint is a value rule (CHARTER Autonomy Limit 1, Constraint 1). **Resolved by the Owner's directive:** humans stay at the PR, and everything before it is automated.
- **Mario:** a check for every finding produces brittle regex over prose, which agents learn to satisfy without honouring (Goodhart). Hence the `UNENCODABLE` disposition and the second-occurrence rule.
- **CTO:** formal methods on low-volume decisions are theatre. Hence F3 is empty today and F2 is limited to lifecycles.
- **Test Engineer:** the prose layer cannot be machine-verified. It needs small eval transcripts that a human reads, not proofs. Hence `proof: human` exists as a first-class kind.
- **Greg:** banning comments wholesale would cost the humans their understanding of the system. We ban excuses only.

## 10. Build plan (one push, after approval)

Every item ships with a capability claim and a `@covers` test, and with a map update (§35).

**Phase 1: fix the foundation**
- P1.1 `resolveChallengeOutcome`: handle negation ("not accepted", "was not overridden", "never accepted"); conflicting keywords resolve to `unresolved`. Property tests over generated phrases. Mark cap-mem-outcome-001 `defect` until fixed, then `built`.
- P1.2 Mario gate checks content: `Status: COMPLETED` only; requires a named alternative, reversal cost, a non-empty Near Misses section, and an invariant reference. Update `test-cap-session.js` pins (l.706, 712-713).
- P1.3 Coverage gate: a `@covers` block with zero assertions fails. Claims with no `proof:` are reported as a separate debt line.
- P1.4 ENFORCEMENT_CLAIMS scope extends to `project/*.md` (except append-only `history.md`). Gap markers need a ticket or surface id. The gap-marker count may only fall (committed baseline).
- P1.5 The ratchet scan is built in `scripts/lib/health-checks/ratchet.js`. `health.js` checks move to `scripts/lib/health-checks/` (closes E5 and E6).
- P1.6 Holding runner: PreToolUse deny for `--no-verify`, `-n` and `-c core.hooksPath`. Deny session writes to `iterations/**`, surface verdict blocks and DECISION signature lines. New proof kind `capability_conformance`: the runner checks out the SHA and runs `testCommand` in the sandbox.

**Phase 2: ratchet and proof**
- P2.1 `proof:` field in the claims schema (`transcript | assertion | property | human`), validated by the coverage gate.
- P2.2 Ratchet ledger, second-occurrence health check, real Known Solution Registry rows.
- P2.3 `scripts/lib/mutate.js` (no dependency): a mutant list per claim, the claim's tests run per mutant, survivors reported. Seeded with E2's two survivors. Weekly, not in `npm test`.
- P2.4 Excuse-prose scan (static family) with an allowlist for quoted examples.

**Phase 3: `sdk-verify`**
- P3.1 Statechart schema, parser and safe expression evaluator.
- P3.2 Explorer: invariants, deadlock, reachability, liveness, shortest counterexample.
- P3.3 Trace generator + adapter replay. Adapters for surfaces (§34) and claim status first, then iterations (§31), loops (§32) and holding tranche/ledger.
- P3.4 Mermaid rendering. `sdk-verify` added to `npm test`.
- P3.5 Property harness `scripts/lib/prop.js` and properties for the F1 list.

**Phase 4: PR packet and outer loop**
- P4.1 `sdk-pr-packet`: builds `PR-PACKET.md` from the claims diff, transcripts, verification, ledger and the diff class.
- P4.2 Worktree-per-run, plus the engineer-run wrapper that ends in `gh pr create` (never merge).
- P4.3 `workflows/company-loop-v0.1.js` v1: the §7 triggers, dispatch only when the §7 preconditions report green. Until then it runs in report-only mode.

**Phase 5: generated projects**
- P5.1 `project-template/`: `context/spec/README.md`, a starter `claims.yaml`, a `checks/` folder with a boundary manifest, `.sdkrc` `testCommand`, and the map-gate and no-verify hooks installed by absolute path (closes §35.4).
- P5.2 `sdk-init` wires `npm test` to the coverage gate and `sdk-verify` (both run from the SDK path).
- P5.3 Role-file changes (§8) plus `gen-agents.js` regeneration.

**Phase 6: protocol**
- §37 sealed into `protocol.md` (text: §11), protocol bumped to 5.0 (a new contract for every change), views regenerated.

## 11. Proposed §37 text (to seal in Phase 6)

> ## 37. Verified Change Pipeline
>
> Every change travels spec → build → static → verify → agent review → PR packet → Owner merge. The stages before the merge are automatic and deterministic. The merge is the Owner's (CHARTER Autonomy Limit 1).
>
> **37.1 Authorship separation.** The process that writes a change never runs the gate that accepts it and never writes the proof that releases resources. Verification runs at the landed SHA, in a clean checkout.
> **37.2 Claims are the Feature Map.** A change names the capability ids it touches. Each `built` claim carries a `proof:` kind (transcript, assertion, property, human). A `@covers` test without an assertion does not cover.
> **37.3 Formal tiers.** F1: invariants and property tests for every parser and classifier. F2: a model-checked statechart, replayed against the code, for every lifecycle. F3: machine proofs where a pure algorithm earns them. A model that is not replayed against the code is not verification.
> **37.4 Findings ratchet.** Every review finding gets a disposition: CHECK, REGISTRY or UNENCODABLE (with a revisit trigger). A finding class seen twice without a CHECK is a health error. Mario owns the ledger.
> **37.5 Excuses are not prose.** Workaround language without a ticket id ("later", "temporary", "for now", "hack", "in case") is rejected by the static checks. Reasons belong in `history.md`.
> **37.6 PR packet.** The Owner reviews evidence: claims diff, transcripts, verification report, mutation score, dispositions, reversibility class. The diff is attached, not required reading.
> **37.7 Outer loop.** Triggers open work and PRs. They never merge, tag or release. Dispatch requires the preconditions in 37.8, and the loop freezes itself when the agent revert rate crosses `limits.factoryRevertFreeze`.
> **37.8 Preconditions.** Runner-side re-verification; sessions cannot author their own proofs; a revert baseline over at least 20 runs; a stable office-day.

## 12. What the Owner decided (2026-11-26)

- Design approved as written; §3.5 excuse list as proposed; protocol 5.0 (§37 sealed).
- Build order: Phases 1–6 as one push. Done as written, except the open return tickets above.
- Commit and branch: not yet decided. Nothing has been committed.

## 12a. What the Owner decides (kept for the record)

1. Approve this design (as is, or with changes). Phases 1–6 then run as one push.
2. Excuse-word list in §3.5 and P2.4: approve it or edit it.
3. Protocol version for §37: **5.0** (recommended: every change now follows a new contract) or 4.10.

## 13. Map of what was considered

- **Ruled out:** auto-merge (Autonomy Limit 1); a wholesale comment ban (Constraint 1, §35); TLA+/Lean as the default (no Java toolchain; specs drift without trace replay); UI harnesses, screenshots and fuzzers (no UI); telemetry triggers (no users).
- **Key uncertainty:** whether our real defects sit mostly in code or in prose and judgment. Mine the `history.md` corrections in P2.2 before tuning the ratchet.
- **Assumption that flips it:** that findings recur often enough for checks to prevent repeats. If they are mostly one-offs, Phase 2 shrinks to the ledger plus `UNENCODABLE`, and the budget moves to F2 model checking, which pays off regardless.
