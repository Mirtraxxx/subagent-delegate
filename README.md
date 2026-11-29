# subagent-delegate

A model-agnostic agent skill and diff-guardrail toolkit for using a **strong orchestrator model for judgment** (problem framing, plan review, invariant checks, proof verification) while **weaker, cheaper, or local worker models handle exploration and coding**.

Works natively in **T3 Code** from any main-thread agent (Antigravity/Gemini, Codex, Grok, Pi, Claude) via `delegate_task` (`interactionMode: "plan"` + `isolation: "worktree"`), with one-time `# Worker order` setup and automatic quota fallback across providers, plus a zero-dependency CLI wrapper for running headless `omp` outside T3 Code.

## The loop

0. **One-time `# Worker order` setup** — calls `orchestrator_capabilities`, asks you once to rank your preferred workers and effort levels, saves the order in `<skill-dir>/references/worker-order.md` (shared across all linked providers), and automatically steps down the ladder when a worker hits quota.
1. **Bare-bones problem brief** — what's wrong or wanted, non-obvious constraints, and **testable done criteria** (no guessed root cause, no file list yet).
2. **Read-only plan pass** — the worker explores read-only and returns root cause, exact files to touch, and its proof plan.
3. **Orchestrator plan gate** — spot-check load-bearing claims, reject band-aids or weak tests, catch missed callers/invariants, and split >~300-line jobs before approving.
4. **Bounded execution** — run the worker in an isolated worktree with the approved plan, allowed files, and compact small-model house rules (incremental edits, `edit` over full-file rewrites, no unrelated deletions).
5. **Audit, verify & feedback** — run `scripts/audit-diff.mjs` against the worker's diff, re-run the proof yourself (verifying red-before-green on bug fixes), read the diff tests-first, and bounce back with a 1–2 line pointer if needed (escalating to write it yourself only after two failed rounds).

Also includes **Climb Briefs** for metric-ratcheted optimization (`perf/baseline.json`, proxy verification, and anti-gaming checks).

## Contents

| Path | What it is |
|---|---|
| `skill/subagent-delegate/SKILL.md` | Model-agnostic orchestration, `# Worker order` setup, plan-gate rubric, verification, and climb-brief skill |
| `skill/subagent-delegate/scripts/audit-diff.mjs` | Zero-dep git diff auditor (`NO-CHANGES`, `OUT-OF-SCOPE`, `MISSING`, `REMOVED-CODE`, `DUPLICATE-DEF`, `TEST-ASSERTION-REMOVED`) |
| `skill/subagent-delegate/scripts/delegate-run.mjs` | Optional headless `omp` runner (`--plan`/`--go`, dynamic `/v1/models` detection, snapshot diffing, guardrails) |
| `skill/subagent-delegate/references/cli-fallback.md` | Non-T3 headless CLI usage and `omp` compaction notes |
| `policy/AGENTS.md.snippet` | Optional global policy snippet for `AGENTS.md`, `GEMINI.md`, or `CLAUDE.md` |

## Install

Requires Node 18+ and `git` on `PATH` (zero npm dependencies).

- **T3 Code (shared across all main-thread providers on Windows):** install one canonical copy and junction it into each provider's skills folder so every agent shares the exact same skill and `references/worker-order.md`:
  ```powershell
  $canon = "$env:USERPROFILE\.gemini\config\skills\subagent-delegate"
  Copy-Item -Recurse skill\subagent-delegate $canon
  cmd /c mklink /J "$env:USERPROFILE\.codex\skills\subagent-delegate" $canon
  cmd /c mklink /J "$env:USERPROFILE\.grok\skills\subagent-delegate" $canon
  # Optional: Pi (OMP)
  # cmd /c mklink /J "$env:PI_CODING_AGENT_DIR\skills\subagent-delegate" $canon
  ```
- **Per-project / other agents:** copy `skill/subagent-delegate` into `.agents/skills/subagent-delegate` (or your agent's global skills folder).
- **Make delegation the default (recommended):** skills load on demand, so without an always-on rule agents will still edit code directly on ordinary coding prompts. Add `policy/AGENTS.md.snippet` to your global instruction file (`~/.codex/AGENTS.md`, `~/.grok/rules/`, `~/.claude/CLAUDE.md`, and for T3 Code's Antigravity instances, `<t3-antigravity-config>/GEMINI.md` or `rules/`).

## Quick usage

Audit any worker's git worktree or branch:
```bash
node skill/subagent-delegate/scripts/audit-diff.mjs --repo <worktree-dir> --base <base-commit-or-HEAD> --files "src/a.ts,tests/a.test.ts"
```

Run headless `omp` outside T3 Code:
```bash
node skill/subagent-delegate/scripts/delegate-run.mjs --cwd <project> --brief brief.md --task my-task --plan
node skill/subagent-delegate/scripts/delegate-run.mjs --cwd <project> --brief go.md --task my-task --go --files "src/a.ts,tests/a.test.ts"
```
