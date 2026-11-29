# CLI Fallback (Outside T3 Code)

Use this reference when orchestrating without T3 Code's `delegate_task` worktrees—for example, running headless `omp` directly against any local OpenAI-compatible server (`http://127.0.0.1:8080/v1`).

## Headless `omp` via `delegate-run.mjs`

```bash
W="<skill-dir>/scripts/delegate-run.mjs"

# Pass 1: read-only exploration + plan (saves omp session)
node "$W" --cwd "<project dir>" --brief "<problem-brief.md>" --task "<label>" --plan

# Pass 2: execute in the same session after judging the plan
node "$W" --cwd "<project dir>" --brief "<go-or-revisions.md>" --task "<label>" --go --files "src/a.ts,tests/a.test.ts" [--thinking medium] [--max-time 40m]
```

- Leave out `--plan` and `--go` for a single-shot run on tiny mechanical tasks.
- `--dry-run` prints the `omp` command and snapshot file count without running.
- Model auto-detection queries `$WORKER_API_URL/models` (default `http://127.0.0.1:8080/v1`) and prefixes `$WORKER_OMP_PROVIDER` (default `llamacpp`). Override explicitly with `--model <provider/id>` or `WORKER_DEFAULT_MODEL`.
- Exit codes: `0` clean, `1` guardrail flags raised, `2` bad args, `3` no server reachable, `4` `omp` missing.

### Read-only one-shot via `omp`
```bash
omp -p --no-session --model <provider/model> --thinking low --tools read,grep,glob --cwd "<project dir>" --max-time 10m "<prompt>"
```
`--cwd` is required (without it `omp` moves to a temp directory when started from `$HOME`).

## Isolating external CLI workers without T3 worktrees

If running an external coding CLI that lacks built-in worktree isolation:
1. Export committed code into a clean scratchpad folder: `git archive HEAD | tar -x -C "<scratch dir>"` (skip private data folders).
2. State in the first line of the brief that the worker must operate strictly inside that folder.
3. Audit the resulting diff with `scripts/audit-diff.mjs`, apply and test in the real project, then delete the scratch folder.

## Compaction & tuning tips for local `omp` workers

- **Avoid bitmap compaction (`snapcompact`)** for text-only local models: set compaction `methodOrder: [handoff, soft, shake]` so workers don't compact history into unreadable images and thrash.
- **Keep `keepRecentTokens` moderate** (e.g. `8000` instead of `20000`) and use percentage-based `thresholdPercent` (e.g. `53`) rather than a fixed `thresholdTokens`, so compaction scales across models with different context windows.
- **Reasoning effort compatibility:** for local OpenAI-compatible servers that expect a chat-template reasoning effort field, enable the relevant `compat` flag in `omp`'s `models.yml` so `--thinking low|medium|high` is honored instead of silently falling back to uncapped thinking.
