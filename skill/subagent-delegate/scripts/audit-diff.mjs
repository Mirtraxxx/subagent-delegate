#!/usr/bin/env node
// audit-diff.mjs — provider-agnostic diff guardrail auditor for delegated worker changes.
// Works on any git repo/worktree (T3 delegate_task, local omp, Codex, Antigravity, Grok).
// Node 18+, ES module, zero npm dependencies.

import { spawnSync } from "node:child_process";
import { readFileSync, appendFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";

function usage() {
  console.error(`usage: node audit-diff.mjs --repo <dir> [options]
  --repo <dir>          git repo or worktree to audit (required)
  --base <ref>          base commit/branch to compare against (default: HEAD)
  --files <list>        comma-separated relative paths the worker was approved to touch
  --json                output machine-readable JSON instead of text summary
  --ledger <file>       optional CSV ledger to append a row to
  --task <label>        task label for ledger/output (default: folder name)
  --model <name>        worker model name for ledger notes
  --brief-chars <n>     brief character count for ledger (default: 0)
  --reruns <n>          reruns count for ledger (default: 0)`);
}

function parseArgs(argv) {
  const opts = {
    repo: null,
    base: "HEAD",
    files: null,
    json: false,
    ledger: null,
    task: null,
    model: "worker",
    briefChars: "0",
    reruns: "0",
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") { opts.json = true; continue; }
    if (a === "--help" || a === "-h") { usage(); process.exit(0); }
    if (!a.startsWith("--")) { console.error(`unknown argument: ${a}`); usage(); process.exit(2); }
    const name = a.slice(2);
    const val = argv[++i];
    if (val === undefined || val.startsWith("--")) { console.error(`missing value for ${a}`); usage(); process.exit(2); }
    switch (name) {
      case "repo": opts.repo = val; break;
      case "base": opts.base = val; break;
      case "files": opts.files = val; break;
      case "ledger": opts.ledger = val; break;
      case "task": opts.task = val; break;
      case "model": opts.model = val; break;
      case "brief-chars": opts.briefChars = val; break;
      case "reruns": opts.reruns = val; break;
      default: console.error(`unknown option: --${name}`); usage(); process.exit(2);
    }
  }
  if (!opts.repo) { console.error("missing required option: --repo"); usage(); process.exit(2); }
  return opts;
}

const SKIP_EXT = new Set((
  "png jpg jpeg gif webp bmp tga tif tiff psd ico exr hdr dds ktx ktx2 basis " +
  "wav mp3 ogg flac m4a aac opus mp4 webm mov avi mkv " +
  "glb gltf bin fbx obj mtl dae blend vox ply stl usdz " +
  "tflite pb binarypb onnx zip 7z rar gz tgz bz2 xz tar " +
  "ttf otf woff woff2 pdf exe dll so dylib pyd pyc " +
  "safetensors gguf pt pth ckpt npy npz pkl h5 db sqlite sqlite3 ldb"
).split(" "));

const isSkippedExt = (rel) => SKIP_EXT.has(path.extname(rel).slice(1).toLowerCase());
const normRel = (p) => p.replace(/\\/g, "/").replace(/^\.\//, "");
const isTestFile = (rel) => /(^|\/)(tests?|__tests__|spec)\/|(\.|_)(test|spec)\.[^./]+$/i.test(rel);

function git(repo, args, allowFail = false) {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    console.error(`git failed: ${r.error.message}`);
    process.exit(2);
  }
  if (r.status !== 0 && !allowFail) {
    console.error(`git ${args.join(" ")} failed:\n${r.stderr || r.stdout}`);
    process.exit(2);
  }
  return r;
}

// Lines whose accidental deletion frequently breaks builds or runtime behavior.
const KEY_LINE = /^\s*(import\s|from\s+\S+\s+import\s|(export\s+)?(default\s+)?(async\s+)?(def|class|function|fn|func|struct|interface|type)\s+\w|(export\s+)?(const|let|var)\s+\w+\s*=\s*(require\(|await import\()|<(style|script|link)\b)/;

// Assertion lines in test files whose deletion without replacement can indicate gamed tests.
const ASSERT_LINE = /^\s*(assert\b|expect\s*\(|assert\w+\s*\(|self\.assert\w+\s*\(|pytest\.raises\s*\(|t\.(Error|Fatal|Fail))/;

// Definitions that should not become duplicated in a single file.
function defNames(text, rel) {
  let re = null;
  if (/\.py$/.test(rel)) {
    re = /^(?:async\s+)?(?:def|class)\s+(\w+)/gm;
  } else if (/\.(m?js|cjs|jsx?|tsx?|html?)$/.test(rel)) {
    re = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*\(/gm;
  } else if (/\.go$/.test(rel)) {
    re = /^func\s+(\w+)\s*\(/gm;
  } else if (/\.rs$/.test(rel)) {
    re = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+(\w+)\s*[<(]/gm;
  }
  const counts = new Map();
  if (!re) return counts;
  for (const m of text.matchAll(re)) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
  return counts;
}

function csvField(v) {
  const s = String(v);
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function todayIso() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---------- main ----------

const opts = parseArgs(process.argv.slice(2));
const repo = path.resolve(opts.repo);
if (!existsSync(repo)) { console.error(`repo not found: ${repo}`); process.exit(2); }

// Confirm valid git repo and base ref
git(repo, ["rev-parse", "--is-inside-work-tree"]);
git(repo, ["rev-parse", "--verify", opts.base]);

const allowed = opts.files ? opts.files.split(",").map((s) => normRel(s.trim())).filter(Boolean) : [];
const allowedSet = new Set(allowed);
const inScope = (rel) => allowed.length === 0 || allowedSet.has(rel);

// Tracked changes (committed since --base + staged + unstaged working tree)
const ns = git(repo, ["diff", "--name-status", "--no-renames", opts.base]).stdout.trim();
const changed = [];
const added = [];
const removed = [];
const seen = new Set();

if (ns) {
  for (const line of ns.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [status, ...rest] = line.split("\t");
    const rel = normRel(rest.join("\t"));
    if (!rel || isSkippedExt(rel)) continue;
    seen.add(rel);
    if (status.startsWith("A")) added.push(rel);
    else if (status.startsWith("D")) removed.push(rel);
    else changed.push(rel);
  }
}

// Untracked non-ignored files
const untrackedOut = git(repo, ["ls-files", "--others", "--exclude-standard"]).stdout.trim();
if (untrackedOut) {
  for (const raw of untrackedOut.split(/\r?\n/)) {
    const rel = normRel(raw.trim());
    if (!rel || seen.has(rel) || isSkippedExt(rel)) continue;
    const full = path.join(repo, rel);
    if (existsSync(full) && statSync(full).isFile()) {
      seen.add(rel);
      added.push(rel);
    }
  }
}

const allTouched = [...changed, ...added, ...removed];
const outOfScope = allowed.length > 0 ? allTouched.filter((rel) => !allowedSet.has(rel)) : [];
const missing = allowed.filter((rel) => !changed.includes(rel) && !added.includes(rel) && !removed.includes(rel));

const addedChars = new Map();
const removedKey = [];
const removedAssertions = [];
const duplicates = [];

// Audit tracked changed/removed/added files via git diff against --base
for (const rel of allTouched) {
  const full = path.join(repo, rel);
  const existsNow = existsSync(full) && statSync(full).isFile();

  // Retrieve old content from --base (if it existed there)
  const oldShow = git(repo, ["show", `${opts.base}:${rel}`], true);
  const oldText = oldShow.status === 0 ? oldShow.stdout : null;
  const newText = existsNow ? readFileSync(full, "utf8") : "";

  if (oldText !== null) {
    const diffRes = git(repo, ["diff", "--no-color", opts.base, "--", rel], true);
    const diffText = diffRes.stdout ?? "";
    let n = 0;
    const plus = new Set();
    const minus = [];
    for (const line of diffText.split(/\r?\n/)) {
      if (line.startsWith("+") && !line.startsWith("+++")) {
        n += line.length;
        plus.add(line.slice(1).trim());
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        minus.push(line.slice(1));
      }
    }
    addedChars.set(rel, n);

    if (inScope(rel)) {
      for (const line of minus) {
        const trimmed = line.trim();
        if (KEY_LINE.test(line) && !plus.has(trimmed)) {
          removedKey.push(`${rel}: ${trimmed.slice(0, 120)}`);
        }
        if (isTestFile(rel) && ASSERT_LINE.test(line) && !plus.has(trimmed)) {
          removedAssertions.push(`${rel}: ${trimmed.slice(0, 120)}`);
        }
      }
      if (existsNow) {
        const oldDefs = defNames(oldText, rel);
        for (const [name, count] of defNames(newText, rel)) {
          if (count > 1 && count > (oldDefs.get(name) ?? 0)) {
            duplicates.push(`${rel}: ${name} x${count}`);
          }
        }
      }
    }
  } else if (existsNow) {
    // Brand-new (untracked or added since --base)
    addedChars.set(rel, newText.length);
    if (inScope(rel)) {
      for (const [name, count] of defNames(newText, rel)) {
        if (count > 1) duplicates.push(`${rel}: ${name} x${count}`);
      }
    }
  }
}

let inScopeChars = 0;
let otherChars = 0;
for (const [rel, n] of addedChars) {
  if (inScope(rel)) inScopeChars += n;
  else otherChars += n;
}

const flags = [];
if (allTouched.length === 0) flags.push("NO-CHANGES");
if (outOfScope.length > 0) {
  flags.push(`OUT-OF-SCOPE:${outOfScope.slice(0, 5).join(";")}${outOfScope.length > 5 ? ";..." : ""}`);
}
if (missing.length > 0) {
  flags.push(`MISSING:${missing.slice(0, 5).join(";")}${missing.length > 5 ? ";..." : ""}`);
}
if (removedKey.length > 0) flags.push(`REMOVED-CODE:${removedKey.length}`);
if (duplicates.length > 0) {
  flags.push(`DUPLICATE-DEF:${duplicates.map((d) => d.replace(/ x\d+$/, "")).slice(0, 3).join(";")}`);
}
if (removedAssertions.length > 0) flags.push(`TEST-ASSERTION-REMOVED:${removedAssertions.length}`);

// Optional ledger append
let ledgerStatus = null;
if (opts.ledger) {
  const ledgerPath = path.resolve(opts.ledger);
  if (existsSync(ledgerPath)) {
    const taskLabel = opts.task ?? path.basename(repo);
    const notes = `${opts.model} ${allTouched.length} files` +
      (allowed.length === 0 ? " NO-FILES-LIST" : "") +
      (otherChars > 0 ? ` (+${otherChars} chars outside scope)` : "") +
      (flags.length > 0 ? ` FLAGS ${flags.join(";")}` : "");
    const row = [todayIso(), taskLabel, String(opts.briefChars), String(inScopeChars), String(opts.reruns), notes]
      .map(csvField)
      .join(",");
    const prev = readFileSync(ledgerPath, "utf8");
    appendFileSync(ledgerPath, (prev && !prev.endsWith("\n") ? "\n" : "") + row + "\n");
    ledgerStatus = `appended to ${ledgerPath}`;
  } else {
    ledgerStatus = `skipped (file not found: ${ledgerPath})`;
  }
}

const result = {
  repo,
  base: opts.base,
  changed,
  added,
  removed,
  inScopeChars,
  otherChars,
  flags,
  removedCode: removedKey,
  duplicateDefs: duplicates,
  removedTestAssertions: removedAssertions,
  ledger: ledgerStatus,
};

if (opts.json) {
  console.log(JSON.stringify(result, null, 2));
} else {
  const fmt = (n) => n.toLocaleString("en-US");
  const listLine = (arr) => arr.length === 0 ? "-" : arr.map((r) => `${r} (+${fmt(addedChars.get(r) ?? 0)})`).join(", ");
  console.log(`audit-diff: ${opts.task ?? path.basename(repo)} (base ${opts.base})`);
  console.log(`  changed  ${listLine(changed)}`);
  console.log(`  added    ${listLine(added)}`);
  console.log(`  removed  ${listLine(removed)}`);
  console.log(`  chars    ${fmt(inScopeChars)} in-scope` + (otherChars > 0 ? ` (+${fmt(otherChars)} outside scope)` : ""));
  if (ledgerStatus) console.log(`  ledger   ${ledgerStatus}`);
  console.log(`  FLAGS    ${flags.length === 0 ? "none" : flags.join("; ")}`);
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
}

process.exit(flags.length > 0 ? 1 : 0);
