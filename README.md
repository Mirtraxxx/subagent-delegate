# Subagent Delegate: offload the coding, keep the judgment

A model-agnostic skill and guardrail toolkit for using **a strong orchestrator model for judgment**
(framing, plan review, invariant checks, proof verification) while **weaker, cheaper, or local worker
models do the exploration and coding**.

Works natively in **T3 Code** across any provider (`delegate_task` with `interactionMode: "plan"` and
`isolation: "worktree"`, including local models via `pi`/OMP as well as cloud workers), and includes a
zero-dependency CLI runner for running headless [oh-my-pi (omp)](https://github.com/can1357/oh-my-pi)
against any local OpenAI-compatible server outside T3 Code.

## The Orchestrator ↔ Worker Loop

1. **Bare-bones problem brief** — what's wrong or wanted, non-obvious constraints, and **testable done criteria** (no guessed root cause, no file list yet).
2. **Read-only plan pass** — the worker explores the codebase read-only and returns root cause, exact files to touch, and its proof plan.
3. **Orchestrator plan gate** — spot-check load-bearing claims, reject band-aids or weak tests, catch missed callers/invariants, and split >~300-line jobs before approving.
4. **Bounded execution** — run the worker in an isolated worktree with the approved plan, allowed files, and compact small-model house rules (incremental edits, `edit` over full-file rewrites, no unrelated deletions).
5. **Audit, verify & feedback** — run `scripts/audit-diff.mjs` against the worker's diff (`OUT-OF-SCOPE`, `MISSING`, `REMOVED-CODE`, `DUPLICATE-DEF`, `TEST-ASSERTION-REMOVED`), re-run the proof yourself (verifying red-before-green on bug fixes), read the diff tests-first, and bounce back with a 1–2 line pointer if needed (escalating to write it yourself only after two failed rounds).

Also includes **Climb Briefs** for metric-ratcheted optimization and tuning (`perf/baseline.json` + proxy verification + anti-gaming review).

## What's in here

| Path | What it is |
|---|---|
| `skill/subagent-delegate/SKILL.md` | Model-agnostic orchestration & validation skill (brief → plan gate → bounded execution → diff audit & proof → climb briefs) |
| `skill/subagent-delegate/scripts/audit-diff.mjs` | Provider-agnostic git diff auditor (zero deps): flags `OUT-OF-SCOPE`, `MISSING`, `REMOVED-CODE`, `DUPLICATE-DEF`, and `TEST-ASSERTION-REMOVED` on any worktree or branch |
| `skill/subagent-delegate/scripts/delegate-run.mjs` | Optional CLI wrapper for headless `omp` outside T3 Code: dynamic `/v1/models` detection, `--plan`/`--go` sessions, snapshot diffing, guardrails, and CSV ledger |
| `skill/subagent-delegate/references/cli-fallback.md` | Reference for headless `omp`, clean `git archive` copies, and compaction settings outside T3 Code |
| `policy/AGENTS.md.snippet` | Drop-in global policy snippet for `AGENTS.md`, `GEMINI.md`, or `CLAUDE.md` |
| `ledger.example.csv` | Header for an optional per-job savings ledger |
| `server/exl3_openai_server.py` | Reference local server: OpenAI-compatible FastAPI server on exllamav3 with DFlash2 speculative decoding and request batching |
| `server/console_view.py` | Live bottom-pinned request console for the reference server |
| `server/launch-27b.bat` | Reference Windows launcher for a 27B EXL3 model (`-ambs 2`) |
| `server/requirements.txt` | Python deps for the reference server |
| `patches/dflash2-contiguous.patch` | exllamav3 1.5.1 fix needed for batching with DFlash2 |
| `omp/models.yml`, `omp/config.yml` | Example `omp` provider/model config for a local OpenAI-compatible server |
| `bench/conc.py` | Throughput benchmark with 1, 2 or 3 concurrent requests |

## Install the skill

Copy `skill/subagent-delegate` into your agent's global skills folder (or project `.agents/skills/`):

- **T3 Code (Antigravity + Codex):** put one canonical copy in `%USERPROFILE%\.gemini\config\skills\subagent-delegate` (T3 junctions Antigravity's `config\skills` there automatically) and junction it into `%USERPROFILE%\.codex\skills\subagent-delegate` so every orchestrator shares the same folder:
  ```powershell
  Copy-Item -Recurse skill\subagent-delegate "$env:USERPROFILE\.gemini\config\skills\"
  cmd /c mklink /J "$env:USERPROFILE\.codex\skills\subagent-delegate" "$env:USERPROFILE\.gemini\config\skills\subagent-delegate"
  ```
- **Other agents / per-project:** copy `skill/subagent-delegate` to `.agents/skills/subagent-delegate` in your repo (or `~/.claude/skills/` if using Claude Code).
- **Scripts requirement:** Node 18+ and `git` on `PATH` (zero npm dependencies).
- Optionally paste `policy/AGENTS.md.snippet` into your global `AGENTS.md` / `GEMINI.md` / `CLAUDE.md`.

### Auditing any worker's worktree

```bash
node skill/subagent-delegate/scripts/audit-diff.mjs --repo <worktree-dir> --base <base-commit-or-HEAD> --files "src/a.ts,tests/a.test.ts"
```

---

## Reference local setup (RTX 3090 + exllamav3)

The skill itself is model- and server-agnostic (it works with any OpenAI-compatible server on `http://127.0.0.1:8080/v1` or any T3 Code provider). Below is the original single-GPU reference setup and benchmark data from this repo:

- Windows 11, one **RTX 3090 (24 GB)**.
- Model: **Swift 1.5 Qwen 3.8 27B Uncensored, EXL3 3.75bpw**:
  <https://huggingface.co/tiktits/Swift-1.5-Qwen3.8-27B-Uncensored-EXL3-3.75bpw> (14.5 GiB).
- Draft model for speculative decoding: an EXL3 5.0bpw quant of the DFlash2 drafter
  [incoai/Qwen3.8-27B-DFlash2](https://huggingface.co/incoai/Qwen3.8-27B-DFlash2)
  (`Qwen3.8-27B-DFlash2-EXL3-5.0bpw`, about 1.5 GB). Use an existing EXL3 quant of it, or make one
  with exllamav3's converter.
- 131k context with a 4-bit KV cache fits alongside two concurrent requests.

### How the model was made

The full recipe is on the [model card](https://huggingface.co/tiktits/Swift-1.5-Qwen3.8-27B-Uncensored-EXL3-3.75bpw). In short:

- **Base:** UkisAI's Swift 1.5, a Qwen3.8-27B fine-tune (GSPO reinforcement learning plus on-policy distillation)
  that uses about 58% fewer reasoning tokens and ends its thinking on its own, so no reasoning budget is needed.
- **Uncensoring:** refusal-direction abliteration (Arditi et al., 2024). A layer-38 refusal direction taken from 400
  AdvBench vs 400 Alpaca prompts is projected out (rank-1, float32) of 131 residual-writing tensors before
  quantization, using tools from `ajgazin/Swift-Qwen3.8-27B-Uncensored-MTP` and `orcarouter/Qwen3.8-27B-Uncensored`.
- **EXL3 quant** (`SC_3.75bpw_H5_V6_MTP4`): 3.75 bpw backbone, 5.0 bpw LM head, 6.0 bpw vision tower, 4.0 bpw MTP
  head, BF16 embeddings kept on the CPU; 14.52 GiB total.
- **Sampling** (from the card): coding at temperature 0.6, top_p 0.95, top_k 20, presence_penalty 1.5; reasoning at
  temperature 1.0, top_p 0.95, top_k 20.
- **Model license:** Swift Open License v1.0 (personal, research and educational use, and commercial use under $1M
  yearly revenue); base Qwen3.8-27B is Apache 2.0. This repo's own files are public domain (see `LICENSE`).

The author also runs a Swift 1.5 Flash-Next 180B MoE through a separate engine (Strata). That setup
isn't included here; the skill still mentions it as an optional second model and works fine
without it.

## Setup

### 1. exllamav3 environment

Reference versions: Python 3.11, torch 2.10.0+cu128, **exllamav3 1.5.1**
(`exllamav3-1.5.1+cu128.torch2.10.0` prebuilt wheel), fastapi 0.141.1, uvicorn 0.53.0,
transformers 5.17.0. With [uv](https://docs.astral.sh/uv/), from the `server/` folder:

```powershell
uv venv exl3_env --python 3.11
uv pip install --python exl3_env\Scripts\python.exe torch==2.10.0 --index-url https://download.pytorch.org/whl/cu128
uv pip install --python exl3_env\Scripts\python.exe "https://github.com/turboderp-org/exllamav3/releases/download/v1.5.1/exllamav3-1.5.1+cu128.torch2.10.0-cp311-cp311-win_amd64.whl"
uv pip install --python exl3_env\Scripts\python.exe -r requirements.txt
```

Download the models:

```powershell
hf download tiktits/Swift-1.5-Qwen3.8-27B-Uncensored-EXL3-3.75bpw --local-dir "$env:USERPROFILE\models\Swift-1.5-Qwen3.8-27B-Uncensored-EXL3-3.75bpw"
# and put the DFlash2 EXL3 draft model in "$env:USERPROFILE\models\Qwen3.8-27B-DFlash2-EXL3-5.0bpw"
```

### 2. Apply the batching patch

With DFlash2 drafting, exllamav3 1.5.1 crashes as soon as two requests overlap: both die with a
`.view()` error on a non-contiguous slice. The patch adds `.contiguous()` to the `state[:, 1:]`
and `logits[:, 1:]` slices passed to `walk_block` in `exllamav3/architecture/dflash2.py`.

```powershell
cd server\exl3_env\Lib\site-packages
git apply <repo>\patches\dflash2-contiguous.patch
```

It's a one-line change, so you can also make it by hand. Reinstalling or upgrading exllamav3
drops it; check whether newer versions still need it before applying.

### 3. Launch the server

Run `server\launch-27b.bat`. It uses `EXL3_PYTHON`, `MODEL_DIR` and `DRAFT_DIR` if set, otherwise
the defaults at the top of the file (the venv next to the script and `%USERPROFILE%\models\...`).
Key flags: `-ambs 2` (two concurrent requests, the throughput sweet spot), `-cs 131072 -cq 4,4`
(131k context, 4-bit KV cache). The API is at `http://127.0.0.1:8080/v1` and model id
`qwen3.8-27b`. The server serves the llama.cpp web UI at `/` if you drop its static build into
`server/webui/` (optional).

The server has **no authentication** and will fetch image URLs or read local image paths sent in
requests, so it binds to `127.0.0.1` by default. Only set `HOST=0.0.0.0` on a network you trust.

Quick check:

```powershell
Invoke-RestMethod http://127.0.0.1:8080/v1/models
```

### 4. Install omp and add the model

Install oh-my-pi (Windows: `irm https://omp.sh/install.ps1 | iex`, or `bun install -g @oh-my-pi/pi-coding-agent`;
see its README for other options). Tested with **omp 18.2.11**.

Merge `omp/models.yml` into `%USERPROFILE%\.omp\agent\models.yml`. Optionally copy
`omp/config.yml` to `%USERPROFILE%\.omp\agent\config.yml` so every omp role uses the local model
and omp's own subagent fan-out is off. The reference machine also points omp's shell at Git Bash in
`%USERPROFILE%\.omp\agent\settings.json`: `{ "shellPath": "C:\\Program Files\\Git\\bin\\bash.exe" }`.

### 5. Run outside T3 Code (optional CLI wrapper)

If you aren't using T3 Code's built-in `delegate_task` + `pi` provider, run the local worker through
`skill/subagent-delegate/scripts/delegate-run.mjs` (Node 18+ and `omp` on `PATH`):

```bash
W="skill/subagent-delegate/scripts/delegate-run.mjs"
node "$W" --cwd <project> --brief <problem-brief.md> --task <label> --plan
node "$W" --cwd <project> --brief <go-or-revisions.md> --task <label> --go --files "src/a.js,tests/a.test.js"
```

See `skill/subagent-delegate/references/cli-fallback.md` for full options and compaction tuning.

## Tips

- **`--cwd` is required.** `omp` moves itself to a temp dir when started from `$HOME`.
- **Plan before editing.** Spend orchestrator judgment on the read-only plan pass (spot-check load-bearing claims, reject band-aids, verify proof quality) rather than pre-reading the whole codebase.
- **Tools:** `read,grep,glob,edit,write,bash` for code-writing tasks (`edit` is find/replace);
  `read,grep,glob` for read-only plan and analysis passes. Never grant write access outside the project.
- **Treat worker output as an untrusted draft.** Always run `audit-diff.mjs`, re-run the tests yourself (confirming red-before-green on bug fixes), and read the diff—tests first.
- `omp` prints a "Working..." status line to stderr; PowerShell displays it as a `NativeCommandError`.
  It is harmless—check the exit code and stdout.

## Throughput (RTX 3090, thinking off)

Measured with `bench/conc.py` (`python conc.py <prose|code> 1 2 3`), 700-token responses:

| Concurrent requests | Coding tok/s total | Prose tok/s total |
|---|---|---|
| 1 | 115–121 | ~51 |
| 2 (`-ambs 2`, recommended) | 178–198 | ~88 |
| 3 (`-ambs 3`, 24.1/24.6 GB VRAM) | 166–174 | ~75 |

Real coding jobs run at about 130 tok/s single. Code is faster than prose, most likely because
DFlash2's drafts get accepted more often on predictable text. A third slot fits in VRAM but lowers total throughput.

## GPU settings under a 300 W cap (RTX 3090, 27B)

`bench/gpu_sweep.py` ran the same benchmark under ten MSI Afterburner settings. Each one is a curve that goes
flat from the given voltage, with memory at +999 MHz unless noted, and the power limit at 71% (298 W).
A "typical job" is the average real request this setup gets: 2,877 new prompt tokens in, 1,226 out.
Board power and memory temperature come from GPU-Z (`bench/gpuz_join.py`). Everything else comes from `bench/report.py`.

| Setting | Clock under load | Code tok/s | Read 16K tok/s | Typical job | GPU energy per job | Board W avg / 1 s peak | Memory °C max |
|---|---|---|---|---|---|---|---|
| **750 mV @ 1620** | 1,650 | 158 | 946 | **10.8 s (-12%)** | **3.02 kJ (0%)** | 279 / 302 | 100 |
| 850 mV @ 1800 | 1,710 | 159 | 924 | 10.8 s (-12%) | 3.22 kJ (+6%) | 296 / 313 | 104 |
| 825 mV @ 1755 | 1,740 | 153 | 918 | 11.2 s (-10%) | 3.30 kJ (+9%) | 293 / 306 | 102 |
| 787 mV @ 1680 | 1,695 | 146 | 895 | 11.6 s (-6%) | 3.29 kJ (+9%) | 287 / 305 | 102 |
| stock curve | 1,635 | 148 | 821 | 11.8 s (-4%) | 3.53 kJ (+17%) | 296 / 310 | 102 |
| 700 mV @ 1455, memory +500 | 1,500 | 140 | 831 | 12.2 s (-1%) | 3.00 kJ (-1%) | 243 / 268 | 98 |
| 700 mV @ 1455 (baseline) | 1,485 | 140 | 798 | 12.3 s | 3.03 kJ | 233 / 273 | 94 |
| 900 mV @ 1875 | 1,665 | 132 | 911 | 12.4 s (+1%) | 3.70 kJ (+22%) | 291 / 316 | 104 |
| 700 mV @ 1455, memory +0 | 1,500 | 138 | 790 | 12.5 s (+1%) | 3.01 kJ (-1%) | 239 / 277 | 100 |
| 700 mV @ 1350 | 1,380 | 126 | 818 | 13.3 s (+8%) | 3.14 kJ (+4%) | 238 / 268 | 96 |

- **750 mV @ 1620 MHz is the sweet spot.** It does a job 12% faster than 700 mV @ 1455 and uses the same
  GPU energy per job. Counting the rest of the PC, it uses slightly less.
- **Above about 790 mV the power limit decides the clock.** The driver reports "SW Power Cap" there, so more
  voltage only lowers the clock. 900 mV ran slower than 750 mV and cost 22% more energy per job.
  The stock curve is the worst trade: 4% faster than the baseline for 17% more energy.
- **The memory overclock barely matters for this model.** Memory at +0, +500 and +999 came out within the
  run-to-run noise of about ±5%. Under CUDA the card stays in the P2 state, where memory runs a little below its gaming clock.
  A repeat at 750 mV @ 1620 (`gpu_sweep.py 27b-mem`: three passes each, order rotated) found the same.
  +999 was about 2% faster than +0, drew about 5 W more, and ran the memory about 1 °C hotter.
  A game was running during that repeat, so its absolute speeds are about 15% low. The comparison between settings still holds.
  Memory heat comes from the traffic itself, so lowering the memory clock barely cools it.
- **The power limit is an average.** At settings that hit the cap, GPU-Z's one-second board power reached 302–316 W
  even with the limit at 298 W. If you need a hard ceiling, set the limit lower.
- **Watch the memory temperature.** GDDR6X on a 3090 reached 100–104 °C at the higher settings. It throttles at 110 °C.
  Fan curves follow the core temperature, which stays around 70 °C here, so the fans don't respond to memory heat.
  Readings depend on run order, because the memory heats up and cools down slowly.

### Compared with a bigger model on the same card

The same benchmark against Swift 1.5 Flash-Next 180B (IQ2_XS, MoE, part of it on the CPU). It ran at 750 mV @ 1635,
and the 27B at 700 mV @ 1455:

| Test | 27B (EXL3 + DFlash2) | Flash-Next 180B IQ2_XS |
|---|---|---|
| Read a 2K / 16K / 64K prompt | 665 / 798 / 589 tok/s | 735 / 1,848 / 2,157 tok/s |
| Write code / prose | 124 / 53 tok/s | 104 / 69 tok/s |
| Write code after a 32K prompt | 90 tok/s | 85 tok/s |
| Agent turn (16K cached + 2K new) | 3.2 s to first token, then 105 tok/s | 2.3 s, then 106 tok/s |
| 2 requests at once | 156 tok/s total | 101 tok/s total |

The 180B reads long prompts 2–4x faster. The 27B writes code faster and handles parallel jobs better.

## Does it actually save Claude tokens?

**Method.** Count the characters Qwen wrote into the project (code diffs plus drafted files).
Subtract the characters Claude wrote in briefs to get that output. Design docs don't count, because
Claude writes those either way. Convert at about 3.5 chars per token for code and about 4 for prose.

**Measured** after the first stretch of a real project (a JavaScript browser game prototype):

- Qwen wrote about 72k characters (~20k tokens): ~30k of feature code and game content across
  several tasks, ~17.5k and ~15.8k in two CSS files, and ~8.9k in a content draft (names, dialogue
  lines).
- Claude wrote 8 briefs, about 21k characters (~5.5k tokens).
- **Net: about 14–15k Claude output tokens saved, a return of about 3.5×.** Output tokens cost
  about 5× input tokens, and reviewing a diff mostly costs input (reading), not output.

**Measured across five projects** (about 35 jobs over six days, mostly on the 27B, recounted with the fixed wrapper):

| Project | Qwen wrote | Claude's briefs | Net saved | Return |
|---|---|---|---|---|
| JavaScript browser game prototype (the one above, later) | 161.8k chars | 67.5k | ~27k tokens | 2.4× |
| Browser evolution sim, 2D → 3D → voxel | 98.1k | 40.7k | ~16k | 2.4× |
| Python data analyzer with a test suite | 123.2k | 52.8k | ~20k | 2.3× |
| Python emulator-automation bot | 29.4k | 17.3k | ~3.5k | 1.7× |
| Python server console module | 26.7k | 17.0k | ~3k | 1.6× |
| **Total** | **~439k** | **~195k** | **~70k tokens** | **~2.25×** |

For the first ~30 jobs, the recaps given during those sessions added up to about 110k against a
recounted ~62k. That was a counting bug (see the lessons below), not Qwen doing worse.

**Caveats.**

- In Qwen's favour: Claude would also have spent thinking tokens writing that code itself, and
  those aren't counted.
- Against Qwen: reruns (one run spent its whole budget thinking and produced nothing) and
  follow-up fixes Claude had to make.

**Lessons.**

- Big, mechanical output pays best. The CSS and content drafts returned about 10×.
- A small task whose brief is about as long as its diff saves nothing, e.g. a 2.7k-char brief for a
  ~3k-char diff. It's only worth delegating if Claude can do other work in parallel meanwhile.
- Keep a ledger: one CSV line per Qwen job with task, brief chars, diff chars and reruns.
  `ledger.example.csv` has the header (`date,task,brief_chars,diff_chars,reruns,notes`).
- Count only the job's own files. A plain before/after diff of the whole folder credits a job with
  whatever a parallel job (or Claude) changed meanwhile, and a file with no "before" copy counts in
  full. That inflated our early recaps by about 1.8×. `qwen-run.mjs` now keeps a before-copy of every
  text file and credits only `--files`, so always pass `--files`.
- Qwen's most common bug is deleting lines it wasn't asked to touch: imports, a data field, a
  `<style>` line, a fallback `return`. It happened 6 times in about 30 jobs, and several would have
  crashed the program. The runner-up is adding a new version of a function and leaving the old one
  below it. The wrapper now flags both (`REMOVED-CODE`, `DUPLICATE-DEF`), but still read the diff:
  it can't see a deleted field or `return`.
- What needs the least fixing: UI, CSS and written content. What needs the most: logic the brief
  doesn't spell out (performance, error paths, simulation numbers) and Qwen's own test fixtures.
