#!/usr/bin/env node
// delegate-run.mjs — model-agnostic CLI wrapper for running one coding job on a local model via omp.
// Use when orchestrating outside T3 Code (inside T3 Code, prefer native delegate_task + audit-diff.mjs).
// Node 18+, ES module, zero npm dependencies.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync, mkdtempSync, existsSync, statSync, readdirSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

const HOUSE_RULES = `Worker house rules:
- Your context is limited and older tool output can be dropped when it fills up. Work incrementally: finish and save one piece before reading much more.
- Read at most 3 files per turn. Prefer targeted line ranges over reading whole long files.
- Use \`write\` only to create a file that does not exist yet. To change an existing file, including one you created earlier in this job, use \`edit\`. Never rewrite a whole existing file from memory.
- Only create or change the approved files listed below (or, after a plan, the files your approved plan named). Do not touch anything else.
- Never delete existing code the task does not ask you to change. That includes imports, definitions, fallbacks, and template tags such as <style>, <script>, or <link>. If something seems dead, leave it and note it in your summary.
- When you replace a function or block with a new version, remove the old copy so only one version exists.
- You own the exploration: read what you need before editing. Run the given tests/checks and keep iterating until the done criteria pass.
- Never edit the delegation ledger CSV: the wrapper and orchestrator maintain it.
- When done, reply with a concise summary of what changed, anything deleted, and the exact verification commands and results.
`;

const PLAN_STEP = `
---
This first pass is read-only. Explore the code and do not edit anything yet. Reply with:
1. Root cause / findings: where the problem lives and why it happens.
2. Plan & file list: how you plan to fix it and the exact files you would create or modify.
3. Proof plan: how you will prove it works (tests, commands, screenshots, numbers).
Keep it concise. You will be approved or redirected in this same session.
`;

// ---------- arg parsing ----------

function usage() {
  console.error(`usage: node delegate-run.mjs --cwd <dir> --brief <file> --task <label> [options]
  --cwd <dir>         project folder the worker runs in (required)
  --brief <file>      file holding the task prompt (required)
  --task <label>      short label for the ledger, session, and diff files (required)
  --files <list>      comma-separated paths (relative to --cwd) the job may touch
  --tools <list>      tools passed to omp (default read,grep,glob,edit,write,bash)
  --thinking <lvl>    low|medium|high (default medium)
  --max-time <dur>    Ns|Nm|Nh (default 40m)
  --model <id>        omp model id (default: auto-detect from --api-url)
  --api-url <url>     OpenAI-compatible base URL (default: $WORKER_API_URL or http://127.0.0.1:8080/v1)
  --provider <name>   omp provider prefix for auto-detected models (default: $WORKER_OMP_PROVIDER or llamacpp)
  --omp-config <file> optional omp overlay config file (default: $WORKER_OMP_CONFIG if set)
  --ledger <file>     CSV to append to (default <cwd>/.delegate/ledger.csv, or <cwd>/qwen/ledger.csv if present)
  --no-ledger         never append to the ledger
  --reruns <n>        reruns column value (default 0)
  --plan              read-only first pass: explore and reply with findings + plan; session is saved
  --go                continue the --plan session of the same --task; --brief holds approval or changes
  --dry-run           print the omp command line and snapshot count, then exit`);
}

function parseArgs(argv) {
  const opts = {
    cwd: null,
    brief: null,
    task: null,
    files: null,
    tools: "read,grep,glob,edit,write,bash",
    thinking: "medium",
    maxTime: "40m",
    model: null,
    apiUrl: process.env.WORKER_API_URL || "http://127.0.0.1:8080/v1",
    provider: process.env.WORKER_OMP_PROVIDER || "llamacpp",
    ompConfig: process.env.WORKER_OMP_CONFIG || null,
    ledger: null,
    noLedger: false,
    reruns: "0",
    dryRun: false,
    plan: false,
    go: false,
  };
  const boolean = { "--no-ledger": "noLedger", "--dry-run": "dryRun", "--plan": "plan", "--go": "go" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { usage(); process.exit(0); }
    if (!a.startsWith("--")) { console.error(`unknown argument: ${a}`); usage(); process.exit(2); }
    if (a in boolean) { opts[boolean[a]] = true; continue; }
    const name = a.slice(2);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) { console.error(`missing value for ${a}`); usage(); process.exit(2); }
    switch (name) {
      case "cwd": opts.cwd = value; break;
      case "brief": opts.brief = value; break;
      case "task": opts.task = value; break;
      case "files": opts.files = value; break;
      case "tools": opts.tools = value; break;
      case "thinking": opts.thinking = value; break;
      case "max-time": opts.maxTime = value; break;
      case "model": opts.model = value; break;
      case "api-url": opts.apiUrl = value; break;
      case "provider": opts.provider = value; break;
      case "omp-config": opts.ompConfig = value; break;
      case "ledger": opts.ledger = value; break;
      case "reruns": opts.reruns = value; break;
      default: console.error(`unknown option: --${name}`); usage(); process.exit(2);
    }
  }
  for (const req of ["cwd", "brief", "task"]) {
    if (!opts[req]) { console.error(`missing required option: --${req}`); usage(); process.exit(2); }
  }
  if (opts.plan && opts.go) { console.error("--plan and --go are separate runs"); process.exit(2); }
  if (opts.plan) { opts.tools = "read,grep,glob"; opts.noLedger = true; }
  return opts;
}

// ---------- helpers ----------

function parseDuration(s) {
  const m = /^(\d+)([smh])$/.exec(s);
  if (!m) { console.error(`bad --max-time: ${s} (use Ns, Nm, or Nh)`); process.exit(2); }
  const n = Number(m[1]);
  return m[2] === "s" ? n : m[2] === "m" ? n * 60 : n * 3600;
}

function fmtDur(totalSec) {
  const sec = Math.max(0, Math.round(totalSec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

const fmtNum = (n) => n.toLocaleString("en-US");
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const normRel = (p) => p.replace(/\\/g, "/").replace(/^\.\//, "");
const isTestFile = (rel) => /(^|\/)(tests?|__tests__|spec)\/|(\.|_)(test|spec)\.[^./]+$/i.test(rel);

function csvField(v) {
  const s = String(v);
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------- step 1: model detection ----------

async function detectModel(apiUrl, provider) {
  const modelsUrl = `${apiUrl.replace(/\/+$/, "")}/models`;
  let res;
  try {
    res = await fetch(modelsUrl, { signal: AbortSignal.timeout(5000) });
  } catch {
    console.error(`no model server reachable at ${modelsUrl}`);
    process.exit(3);
  }
  let body;
  try { body = await res.json(); } catch { body = null; }
  const data = Array.isArray(body?.data) ? body.data : [];
  if (data.length === 0) {
    console.error(`no models reported by ${modelsUrl}`);
    process.exit(3);
  }
  if (process.env.WORKER_DEFAULT_MODEL) return process.env.WORKER_DEFAULT_MODEL;
  const rawId = String(data[0].id || "default");
  return rawId.includes("/") ? rawId : `${provider}/${rawId}`;
}

// ---------- step 2: snapshot ----------

const SKIP_DIRS = new Set(["node_modules", ".git", ".delegate", "qwen", "__pycache__", "venv", ".venv", "site-packages"]);
const SKIP_EXT = new Set((
  "png jpg jpeg gif webp bmp tga tif tiff psd ico exr hdr dds ktx ktx2 basis " +
  "wav mp3 ogg flac m4a aac opus mp4 webm mov avi mkv " +
  "glb gltf bin fbx obj mtl dae blend vox ply stl usdz " +
  "tflite pb binarypb onnx hyb zip 7z rar gz tgz bz2 xz tar " +
  "ttf otf woff woff2 pdf exe dll so dylib pyd pyc " +
  "safetensors gguf pt pth ckpt npy npz pkl h5 db sqlite sqlite3 ldb log"
).split(" "));
const MAX_FILES = 20000;
const KEEP_BYTES = 512 * 1024;
const isBrowserProfile = (dir) => existsSync(path.join(dir, "Local State")) || existsSync(path.join(dir, "prefs.js"));

function snapshot(cwd, keep = false, mustHave = []) {
  const map = new Map();
  map.capped = false;
  const add = (full, rel) => {
    const st = statSync(full);
    const buf = readFileSync(full);
    map.set(rel, {
      size: st.size,
      mtimeMs: st.mtimeMs,
      sha1: crypto.createHash("sha1").update(buf).digest("hex"),
      buf: keep && st.size <= KEEP_BYTES ? buf : null,
    });
  };
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (map.size >= MAX_FILES) {
        if (!map.capped) console.error(`warning: snapshot stopped at ${MAX_FILES} files; only --files are compared`);
        map.capped = true;
        return;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".") || isBrowserProfile(full)) continue;
        walk(full);
      } else if (entry.isFile()) {
        if (SKIP_EXT.has(path.extname(entry.name).slice(1).toLowerCase())) continue;
        add(full, path.relative(cwd, full).split(path.sep).join("/"));
      }
    }
  };
  walk(cwd);
  for (const rel of mustHave) {
    const full = path.join(cwd, rel);
    if (!map.has(rel) && existsSync(full) && statSync(full).isFile()) add(full, rel);
  }
  return map;
}

// ---------- step 4: run omp ----------

function runOmp(args, cwd) {
  return new Promise((resolve, reject) => {
    // stdin must be closed: with an open pipe, omp -p waits for piped input forever
    const child = spawn("omp", args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    const started = performance.now();
    const timer = setInterval(() => {
      const elapsed = (performance.now() - started) / 1000;
      console.error(`  ... running ${fmtDur(elapsed)}, stdout ${fmtNum(stdout.length)} chars`);
    }, 30000);
    child.stdout.on("data", (c) => { stdout += c; });
    child.stderr.on("data", (c) => { stderr += c; });
    child.on("error", (err) => { clearInterval(timer); reject(err); });
    child.on("close", (code) => {
      clearInterval(timer);
      resolve({ code: code ?? -1, stdout, stderr, elapsedSec: (performance.now() - started) / 1000 });
    });
  });
}

// ---------- main ----------

const opts = parseArgs(process.argv.slice(2));
const cwd = path.resolve(opts.cwd);
const briefPath = path.resolve(opts.brief);
const maxTimeSec = parseDuration(opts.maxTime);
const files = opts.files ? opts.files.split(",").map((s) => normRel(s.trim())).filter(Boolean) : [];

const defaultLedger = existsSync(path.join(cwd, ".delegate", "ledger.csv"))
  ? path.join(cwd, ".delegate", "ledger.csv")
  : existsSync(path.join(cwd, "qwen", "ledger.csv"))
    ? path.join(cwd, "qwen", "ledger.csv")
    : path.join(cwd, ".delegate", "ledger.csv");
const ledgerPath = path.resolve(opts.ledger ?? defaultLedger);

if (!existsSync(cwd)) { console.error(`cwd not found: ${cwd}`); process.exit(2); }
if (!existsSync(briefPath)) { console.error(`brief not found: ${briefPath}`); process.exit(2); }

const runsDir = process.env.DELEGATE_RUNS_DIR || path.join(os.tmpdir(), "delegate-runs");
const sessionDir = path.join(runsDir, "sessions", `${path.basename(cwd)}-${opts.task}`.replace(/[^\w.-]+/g, "-"));
if (opts.go && !existsSync(sessionDir)) { console.error(`no --plan session for this task: ${sessionDir}`); process.exit(2); }
if (opts.plan && !opts.dryRun) { rmSync(sessionDir, { recursive: true, force: true }); mkdirSync(sessionDir, { recursive: true }); }

const model = opts.model ?? await detectModel(opts.apiUrl, opts.provider);
const briefText = readFileSync(briefPath, "utf8");

const tmp = mkdtempSync(path.join(os.tmpdir(), "delegate-run-"));
const snapDir = path.join(tmp, "snap");
const before = snapshot(cwd, true, files);
const emptyFile = path.join(tmp, ".empty");
writeFileSync(emptyFile, "");

// step 3: prompt file
let prompt = `[worker-job: ${opts.task} @ ${path.basename(cwd)}]\n`;
if (!opts.go) prompt += HOUSE_RULES;
if (files.length > 0) prompt += `- Approved files you may create or modify: ${files.join(", ")}.\n`;
prompt += "\n" + briefText;
if (opts.plan) prompt += PLAN_STEP;
const promptPath = path.join(tmp, "prompt.md");
writeFileSync(promptPath, prompt);

// step 4: omp command line
const ompArgs = [
  "-p",
  ...(opts.plan ? ["--session-dir", sessionDir] : opts.go ? ["--session-dir", sessionDir, "--continue"] : ["--no-session"]),
  "--model", model,
  "--thinking", opts.thinking,
  "--tools", opts.tools,
  "--cwd", cwd,
  "--max-time", opts.maxTime,
  `@${promptPath}`,
];
if (opts.ompConfig && existsSync(opts.ompConfig)) ompArgs.unshift("--config", opts.ompConfig);

if (opts.dryRun) {
  console.log(`omp ${ompArgs.join(" ")}`);
  console.log(`snapshot: ${fmtNum(before.size)} files`);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(0);
}

const activeDir = path.join(runsDir, "active");
const activePath = path.join(activeDir, `${process.pid}.json`);
const clearActive = () => { try { rmSync(activePath, { force: true }); } catch {} };
try {
  mkdirSync(activeDir, { recursive: true });
  writeFileSync(activePath, JSON.stringify({
    task: opts.task, project: path.basename(cwd), model, files,
    started: Date.now(), maxTimeSec, pid: process.pid,
  }));
} catch {}
process.on("exit", clearActive);
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, () => { clearActive(); process.exit(130); });

let run;
try {
  run = await runOmp(ompArgs, cwd);
} catch (err) {
  console.error(`failed to start omp: ${err.message}`);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(4);
} finally {
  clearActive();
}
const { code, stdout, stderr, elapsedSec } = run;
if (code !== 0 && stderr.trim()) console.error(stderr.trim());

if (opts.plan) {
  console.log(stdout.trim() || "EMPTY-ANSWER");
  console.log(`\nplan session saved: ${sessionDir}\nnext: same command with --go (and --files from the plan), --brief = "go" or your revisions`);
  rmSync(tmp, { recursive: true, force: true });
  process.exit(code === 0 && stdout.trim() ? 0 : 1);
}

// step 5: second snapshot + compare
const after = snapshot(cwd, false, files);
const capped = before.capped || after.capped;
const compared = (rel) => !capped || files.includes(rel);
const changed = [], added = [], removed = [];
for (const [rel, info] of after) {
  if (!compared(rel)) continue;
  const prev = before.get(rel);
  if (!prev) added.push(rel);
  else if (prev.sha1 !== info.sha1) changed.push(rel);
}
for (const rel of before.keys()) if (compared(rel) && !after.has(rel)) removed.push(rel);
const outOfScope = files.length > 0
  ? [...changed, ...added, ...removed].filter((rel) => !files.includes(rel))
  : [];

// step 6: diff + guardrails
mkdirSync(runsDir, { recursive: true });
const diffName = `${stamp()}-${slug(opts.task)}.diff`;
const diffPath = path.join(runsDir, diffName);
const outPath = path.join(runsDir, diffName.replace(/\.diff$/, ".out.txt"));
const inScope = (rel) => files.length === 0 || files.includes(rel);

const KEY_LINE = /^\s*(import\s|from\s+\S+\s+import\s|(export\s+)?(default\s+)?(async\s+)?(def|class|function|fn|func|struct|interface|type)\s+\w|(export\s+)?(const|let|var)\s+\w+\s*=\s*(require\(|await import\()|<(style|script|link)\b)/;
const ASSERT_LINE = /^\s*(assert\b|expect\s*\(|assert\w+\s*\(|self\.assert\w+\s*\(|pytest\.raises\s*\(|t\.(Error|Fatal|Fail))/;

function defNames(text, rel) {
  let re = null;
  if (/\.py$/.test(rel)) re = /^(?:async\s+)?(?:def|class)\s+(\w+)/gm;
  else if (/\.(m?js|cjs|jsx?|tsx?|html?)$/.test(rel)) re = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*\(/gm;
  else if (/\.go$/.test(rel)) re = /^func\s+(\w+)\s*\(/gm;
  else if (/\.rs$/.test(rel)) re = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*[<(]/gm;
  const counts = new Map();
  if (!re) return counts;
  for (const m of text.matchAll(re)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return counts;
}

let diffText = "";
const addedChars = new Map();
const removedKey = [];
const removedAssertions = [];
const duplicates = [];

for (const rel of [...changed, ...added, ...removed]) {
  const prev = before.get(rel);
  let oldSide = emptyFile;
  if (prev?.buf) {
    oldSide = path.join(snapDir, rel);
    mkdirSync(path.dirname(oldSide), { recursive: true });
    writeFileSync(oldSide, prev.buf);
  }
  const newSide = existsSync(path.join(cwd, rel)) ? path.join(cwd, rel) : emptyFile;
  const r = spawnSync("git", ["diff", "--no-index", "--no-color", "--", oldSide, newSide], { encoding: "utf8" });
  const text = r.stdout ?? "";
  diffText += text;
  let n = 0;
  const plus = new Set(), minus = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) { n += line.length; plus.add(line.slice(1).trim()); }
    else if (line.startsWith("-") && !line.startsWith("---")) minus.push(line.slice(1));
  }
  addedChars.set(rel, n);
  if (!inScope(rel) || !prev?.buf) continue;
  for (const line of minus) {
    const trimmed = line.trim();
    if (KEY_LINE.test(line) && !plus.has(trimmed)) removedKey.push(`${rel}: ${trimmed.slice(0, 120)}`);
    if (isTestFile(rel) && ASSERT_LINE.test(line) && !plus.has(trimmed)) removedAssertions.push(`${rel}: ${trimmed.slice(0, 120)}`);
  }
  if (existsSync(newSide) && newSide !== emptyFile) {
    const oldDefs = defNames(prev.buf.toString("utf8"), rel);
    for (const [name, count] of defNames(readFileSync(newSide, "utf8"), rel)) {
      if (count > 1 && count > (oldDefs.get(name) ?? 0)) duplicates.push(`${rel}: ${name} x${count}`);
    }
  }
}
for (const rel of added.filter(inScope)) {
  for (const [name, count] of defNames(readFileSync(path.join(cwd, rel), "utf8"), rel)) {
    if (count > 1) duplicates.push(`${rel}: ${name} x${count}`);
  }
}

writeFileSync(diffPath, diffText);
writeFileSync(outPath, stdout);
let diffChars = 0, otherChars = 0;
for (const [rel, n] of addedChars) {
  if (inScope(rel)) diffChars += n; else otherChars += n;
}

// step 7: flags
const flags = [];
if (stdout.trim() === "") flags.push("EMPTY-ANSWER");
if (elapsedSec >= maxTimeSec - 5) flags.push("TIMEOUT");
if (code !== 0) flags.push(`EXIT-${code}`);
const toolList = opts.tools.split(",").map((s) => s.trim());
if ((toolList.includes("edit") || toolList.includes("write")) && changed.length + added.length + removed.length === 0) {
  flags.push("NO-CHANGES");
}
if (outOfScope.length > 0) {
  const shown = outOfScope.slice(0, 5).join(";");
  flags.push(`OUT-OF-SCOPE:${shown}${outOfScope.length > 5 ? ";..." : ""}`);
}
const missing = files.filter((rel) => !changed.includes(rel) && !added.includes(rel));
if (missing.length > 0) flags.push(`MISSING:${missing.slice(0, 5).join(";")}${missing.length > 5 ? ";..." : ""}`);
if (removedKey.length > 0) flags.push(`REMOVED-CODE:${removedKey.length}`);
if (removedAssertions.length > 0) flags.push(`TEST-ASSERTION-REMOVED:${removedAssertions.length}`);
if (capped) flags.push(`SNAPSHOT-CAPPED:${MAX_FILES}`);
if (duplicates.length > 0) flags.push(`DUPLICATE-DEF:${duplicates.map((d) => d.replace(/ x\d+$/, "")).slice(0, 3).join(";")}`);

// step 8: ledger
let ledgerLine;
if (opts.noLedger) {
  ledgerLine = "disabled";
} else if (!existsSync(ledgerPath)) {
  ledgerLine = `skipped, no ledger file at ${ledgerPath}`;
} else {
  const notes = `${model.split("/").pop()} ${opts.thinking} ${fmtDur(elapsedSec)} ${fmtNum(changed.length + added.length + removed.length)} files` +
    (files.length === 0 ? " NO-FILES-LIST" : "") +
    (otherChars > 0 ? ` (+${otherChars} chars outside scope)` : "") +
    (flags.length > 0 ? ` FLAGS ${flags.join(";")}` : "");
  const row = [
    stamp().slice(0, 8).replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3"),
    opts.task,
    String(briefText.length),
    String(diffChars),
    opts.reruns,
    notes,
  ].map(csvField).join(",");
  const prev = readFileSync(ledgerPath, "utf8");
  appendFileSync(ledgerPath, (prev && !prev.endsWith("\n") ? "\n" : "") + row + "\n");
  ledgerLine = `appended to ${ledgerPath}`;
}

// step 9: summary
const listLine = (arr) => arr.length === 0 ? "-" : arr.map((rel) => `${rel} (+${fmtNum(addedChars.get(rel) ?? 0)})`).join(", ");
console.log(`delegate-run: ${opts.task}`);
console.log(`  model     ${model}, thinking ${opts.thinking}`);
console.log(`  time      ${fmtDur(elapsedSec)}, exit ${code}`);
console.log(`  answer    ${fmtNum(stdout.length)} chars`);
console.log(`  changed   ${listLine(changed)}`);
console.log(`  added     ${listLine(added)}`);
console.log(`  removed   ${listLine(removed)}`);
console.log(`  diff      ${fmtNum(diffChars)} added chars in approved files` +
  (otherChars > 0 ? ` (+${fmtNum(otherChars)} outside scope)` : "") + ` -> ${diffPath}`);
console.log(`  ledger    ${ledgerLine}`);
console.log(`  FLAGS     ${flags.length === 0 ? "none" : flags.join("; ")}`);
if (removedKey.length > 0) {
  console.log("--- removed imports/definitions (verify each was intentional) ---");
  for (const r of removedKey) console.log(`  ${r}`);
}
if (duplicates.length > 0) {
  console.log("--- duplicated definitions (old copy left behind?) ---");
  for (const d of duplicates) console.log(`  ${d}`);
}
if (removedAssertions.length > 0) {
  console.log("--- removed test assertions (check for weakened tests) ---");
  for (const r of removedAssertions) console.log(`  ${r}`);
}
console.log("--- answer ---");
console.log(stdout);

rmSync(tmp, { recursive: true, force: true });
process.exit(flags.length > 0 ? 1 : 0);
