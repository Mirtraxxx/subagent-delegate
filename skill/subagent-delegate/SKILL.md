---
name: subagent-delegate
description: Orchestrate and validate weaker, cheaper, or local worker models on coding, refactoring, test, debugging, and optimization tasks from any T3 Code main-thread agent (Antigravity/Gemini, Codex, Grok, Pi, Claude) so the strong orchestrator spends tokens on judgment (framing, plan review, invariant checks, proof verification) instead of typing code. Use whenever delegating implementation work to worker models, setting up a multi-provider worker fallback order, running a plan-then-execute checkpoint loop, auditing a worker's diff for regressions or gamed tests, or running metric-ratcheted optimization climbs.
---

# Subagent Delegate: Strong Orchestrator, Weaker Worker

Spend orchestrator tokens on **judgment** (problem framing, plan review, invariant checks, proof verification). Spend worker tokens on **exploration and typing**.

## 1. First-time setup & picking a worker

### One-time `# Worker order` setup
Look for a `# Worker order` section in `<skill-dir>/references/worker-order.md` (shared across all T3 Code providers) or in your active global instruction file (`AGENTS.md`, `GEMINI.md`, or `CLAUDE.md`). If present, use it and skip setup.

If missing, run this once:
1. Call `orchestrator_capabilities` to list the active providers, models, and effort options in this T3 Code install.
2. Show the user that list and ask (using your structured question tool, recommending the strongest available coding worker first) which workers to use, in what order, and at what effort level.
3. Save the answer to `<skill-dir>/references/worker-order.md` so **every** T3 Code main-thread provider reads the exact same order:
   ```markdown
   # Worker order

   Coding jobs go to these workers, first to last; when one runs out of quota, use the next:
   1. <providerInstanceId> / <model>, <effort>
   2. ...
   ```
4. Tell the user in one line where it's saved and that they can edit or reorder it anytime.

### Picking a worker on each thread
- Call `orchestrator_capabilities` once per thread before the first `delegate_task`.
- If a model in the saved order is unavailable, skip to the next one and tell the user.
- When a worker's quota runs out, move to the next worker in the order instead of writing the code yourself. Never switch to a model outside the saved order without the user's say-so.
- **Data boundary:** private data (personal datasets, credentials, transcripts, private media) goes **only** to a local worker—never point a cloud worker at a folder containing private data.

---

## 2. Split of work

**Delegate to a worker:**
- New files, features, refactors, tests, boilerplate, and mechanical multi-file edits.
- Debugging with a reproducible test or command, and optimization/tuning with a measurable metric.
- Split any task over ~300 lines of changes into ~15-minute sequential steps; verify one before briefing the next.

**Keep for the orchestrator:**
- Architecture or product decisions the user should weigh in on.
- Security-sensitive code, destructive actions, or anything touching files outside the project.
- Subtle logic with no testable oracle (write or commission a test that exposes the invariant, then delegate).
- Small edits (under ~50 lines in code you have already read), or anything the user asked you to do yourself.

---

## 3. The Orchestration Loop

### Step 1 — Bare-bones problem brief
Write a short, self-contained brief (the worker has none of this conversation's context):
1. **What's wrong or wanted** in plain words (keep the user's wording where applicable). No guessed root cause, no prescribed implementation, no file list yet.
2. **Non-obvious context** the worker cannot learn from the repo: decisions already made, user constraints, failed attempts, or pointers to project docs (`AGENTS.md` / `CLAUDE.md`).
3. **Testable done criteria** — a command, failing-then-passing test, metric, or screenshot that proves the job works. *This is the most important line.*

If the project lacks a fast self-test command (or screenshot script for visual work), make building one the first delegated task.

### Step 2 — Read-only Plan Pass
Skip only for tiny or purely mechanical edits. Otherwise, let the worker explore read-only first:
- **In T3 Code:** launch `delegate_task` with `interactionMode: "plan"` on the chosen worker provider/model/effort. Also state *"Explore read-only and do not edit any files"* in the brief (in case a provider does not enforce read-only strictly).
- **Outside T3 Code:** use `references/cli-fallback.md` (`delegate-run.mjs --plan`).
- Require the worker to reply with:
  1. **Root cause / findings:** where the behavior lives and why it happens.
  2. **Plan & file list:** exact files to create or modify and the concrete change in each.
  3. **Proof plan:** the exact test, command, metric, or visual check that will prove it works.

### Step 3 — Orchestrator Plan Gate (highest-leverage step)
Before approving execution, apply deeper knowledge across four checks:
1. **Spot-check load-bearing claims:** weaker models misread call sites or hallucinate symbols. If a key claim looks surprising or carries the whole fix, read that specific slice yourself before approving.
2. **Root cause vs. band-aid:** reject symptom patches, silent fallbacks, arbitrary sleeps/retries hiding races, or changes that weaken an invariant.
3. **Blast radius & hidden callers:** check for downstream callers, shared state, migrations, or edge cases the worker missed. Split plans over ~300 lines into ordered steps.
4. **Proof integrity:** reject weak or tautological tests *before* code is written. Bug fixes must name a test that fails on the current code and passes after; optimizations must name a verified metric.

Approve cleanly, or rewrite/redirect the flawed parts in a few crisp lines.

### Step 4 — Bounded Execution
Run the worker in an isolated workspace with the **approved plan**, **exact allowed files**, **done criteria**, and these **worker house rules** (designed around weaker-model failure modes):

```text
Worker house rules:
- Stay strictly inside your assigned workspace/worktree folder; run every command from there.
- Work incrementally: finish and save one piece before reading much more. Read at most 3 files per turn; read targeted ranges in long files.
- Use `edit` for existing files and `write` only for brand-new files. Never rewrite a whole existing file from memory.
- Only create or modify the approved files listed below. Do not touch anything else.
- Never delete existing code the task does not ask you to change (imports, definitions, fallbacks, or template tags like <style>/<script>/<link>). If something seems dead, leave it and mention it in your summary.
- When replacing a function or block, remove the old copy so only one version exists.
- Run only targeted tests while iterating, then the full required proof after your last edit, and stop once it passes.
- Reply with a concise summary of what changed, anything deleted, and the exact verification commands and results.
```

- **In T3 Code:** commit any prerequisite changes first (worktrees branch from `HEAD`), then launch `delegate_task` with `isolation: "worktree"` and `interactionMode: "default"`, passing explicit `providerInstanceId`, `model`, and `options`. Starting execution in a fresh task with the approved plan keeps weaker/local models' context clean instead of carrying exploration bloat. If a provider tends to start its shell outside the worktree, name the worktree path on line 1 of the brief.
- **Watching:** follow `next` from `delegate_task`; do not poll with sleeps or loops. If a run clearly stalls (past ~2× expected time, stuck in loops with no edits, or editing outside scope), cancel it (`task_cancel`), diagnose why, and relaunch with a sharper brief.

### Step 5 — Audit, Verify & Feedback
**Never trust the worker's summary.** Judge by automated audit, independent proof, and the diff:

1. **Run the automated diff audit** (works on any git worktree/branch from any provider):
   ```bash
   node "<skill-dir>/scripts/audit-diff.mjs" --repo "<worktree-path>" --base "<base-commit-or-HEAD>" --files "a.ts,b.py"
   ```
   Flags caught automatically: `NO-CHANGES`, `OUT-OF-SCOPE`, `MISSING`, `REMOVED-CODE` (dropped imports/definitions/template tags), `DUPLICATE-DEF` (leftover old copy), and `TEST-ASSERTION-REMOVED` (dropped assertions in test files).
2. **Re-run the proof yourself** after the worker's last edit:
   - Run the done-criteria commands and project checks directly.
   - **Red before green (bugs):** verify the new regression test actually *fails* on the pre-job commit and *passes* with the fix (repeat if flaky).
   - For visual changes, inspect before/after screenshots yourself.
3. **Read the diff — tests first:**
   - **Test diff first:** reject gamed checks (loosened assertions, special-cased inputs, mocked-out real logic, lowered thresholds, skipped cases).
   - **Code diff next:** verify every `REMOVED-CODE`, `DUPLICATE-DEF`, and `OUT-OF-SCOPE` flag; watch for invented APIs, silent fallbacks, or broken invariants.
4. **Accept or bounce back:**
   - Clean → merge/apply the worktree changes, verify on the target branch, and clean up the worktree.
   - Missed → fix trivial one-liners yourself; otherwise launch a new `delegate_task` with a **1–2 line pointer** at what failed plus the exact failure output (do not write the fix for it).
   - **Escalation rule:** step in and write it yourself only after **two** feedback rounds still miss the done criteria.

---

## 4. Climb Briefs (Optimization & Tuning)

Use this pattern whenever optimizing a measurable metric (FPS, latency, memory, throughput, win rate, accuracy):

- **No number, no climb.** If no benchmark exists, the first delegated task builds one. Prefer deterministic counts (ticks, draw calls, allocations, fixed-seed runs) over noisy wall-clock time, while keeping real user-facing performance as ground truth.
- **Prove the proxy first.** Before climbing a proxy metric, prove one change moves both the proxy and the real behavior together. If it doesn't track, drop it. Watch environment mismatches (e.g. headless/CPU rendering vs. real GPU).
- **Ratchet and guard it.** Store baselines in `perf/baseline.json` checked by a project check script (`tools/check.sh` or equivalent) that fails on regression beyond tolerance; only `--update` moves a baseline on a proven win. In diff review, reject any unasked baseline reduction, widened tolerance, or bench edit. Include `perf/baseline.json` in `--files`.
- **One metric per brief.** Stop at diminishing returns; veto heavy complexity for tiny gains.
- **Clean up losers.** Losing experiments and debug toggles must be deleted in the same job.
- **Show, don't tell.** Anything visible or interactive returns before/after screenshots or metrics side by side so the user rules on taste.

Climb brief template:
```text
Improve <metric> measured by <bench command> (baseline: <current>; target: <target>).
First verify the metric tracks <real behavior> on one change; if it doesn't, report why and stop.
Keep <check command> green; save before/after screenshots for any visible change.
Done: beats target, baseline updated via <check command --update>, losing variants removed.
```

---

## 5. References

- **Non-T3 / headless CLI execution (`omp` wrapper & clean copies):** read `references/cli-fallback.md`.
- **Saved worker order (created on first run):** `references/worker-order.md`.
- **Machine-local servers & launchers (optional):** if `references/local-env.md` exists alongside this skill, check it before launching or troubleshooting local models on this machine.
