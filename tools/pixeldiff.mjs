#!/usr/bin/env node
/**
 * Compare a captured shot set (tools/capture.mjs output) against
 * .harness/baseline/. This is gate 3 of the ladder in tools/gate.mjs — the
 * last, cheapest-per-shot mechanical check before spending the vision critic.
 *
 * Usage:
 *   node tools/pixeldiff.mjs [--round <name>] [--threshold <percent>] [--accept]
 *
 *   --round      Which .harness/shots/<round>/ to compare. Defaults to the
 *                most-recently-modified round directory.
 *   --threshold  Changed-pixel percentage above which a shot fails. Default 0.1.
 *   --accept     Instead of comparing, copy the round's shots over the
 *                baseline (creating it on first run). Exits 0 always.
 *
 * Exit code: 0 if every shot is within threshold (or --accept ran), 1 if any
 * shot exceeds threshold or a baseline/current image is missing.
 */
import { readdirSync, statSync, mkdirSync, copyFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS_DIR = path.join(ROOT, '.harness', 'shots');
const BASELINE_DIR = path.join(ROOT, '.harness', 'baseline');

/** Per-channel (0..255) difference above which a pixel counts as "changed".
 *  Not 0, so lossless-but-not-bit-identical re-encodes (which do happen even
 *  with deterministic rendering, e.g. driver-level dithering) don't register
 *  as noise on every single pixel. */
const PIXEL_CHANNEL_THRESHOLD = 12;

function parseArgs(argv) {
  const out = { round: null, threshold: 0.1, accept: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--round') out.round = argv[++i];
    else if (argv[i] === '--threshold') out.threshold = Number(argv[++i]);
    else if (argv[i] === '--accept') out.accept = true;
  }
  return out;
}

function latestRound() {
  if (!existsSync(SHOTS_DIR)) return null;
  const dirs = readdirSync(SHOTS_DIR).filter((d) => statSync(path.join(SHOTS_DIR, d)).isDirectory());
  if (dirs.length === 0) return null;
  dirs.sort((a, b) => statSync(path.join(SHOTS_DIR, b)).mtimeMs - statSync(path.join(SHOTS_DIR, a)).mtimeMs);
  return dirs[0];
}

function readPng(filePath) {
  return PNG.sync.read(readFileSync(filePath));
}

/** Returns { changed, total, pct }. Images must be the same dimensions —
 *  a size mismatch is reported as 100% changed rather than thrown, since a
 *  resolution regression (e.g. --full accidentally on) is exactly the kind
 *  of thing this gate exists to catch. */
function diffImages(a, b) {
  if (a.width !== b.width || a.height !== b.height) {
    return { changed: a.width * a.height, total: a.width * a.height, pct: 100, sizeMismatch: true };
  }
  const total = a.width * a.height;
  let changed = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    const dr = Math.abs(a.data[i] - b.data[i]);
    const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
    const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
    const da = Math.abs(a.data[i + 3] - b.data[i + 3]);
    if (dr > PIXEL_CHANNEL_THRESHOLD || dg > PIXEL_CHANNEL_THRESHOLD || db > PIXEL_CHANNEL_THRESHOLD || da > PIXEL_CHANNEL_THRESHOLD) {
      changed++;
    }
  }
  return { changed, total, pct: (changed / total) * 100, sizeMismatch: false };
}

function printTable(rows) {
  const cols = ['shot', 'changed%', 'status'];
  const widths = cols.map((c, i) => Math.max(c.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ');
  console.log(line(cols));
  console.log(line(widths.map((w) => '-'.repeat(w))));
  for (const r of rows) console.log(line(r));
}

export function runPixelDiff({ round, threshold, accept } = {}) {
  const chosenRound = round ?? latestRound();
  if (!chosenRound) {
    console.error(`pixeldiff: no shots found under ${SHOTS_DIR}. Run tools/capture.mjs first.`);
    return { ok: false, exitCode: 1 };
  }

  const roundDir = path.join(SHOTS_DIR, chosenRound);
  const shotFiles = readdirSync(roundDir).filter((f) => f.endsWith('.png'));
  if (shotFiles.length === 0) {
    console.error(`pixeldiff: round '${chosenRound}' has no .png shots.`);
    return { ok: false, exitCode: 1 };
  }

  if (accept) {
    mkdirSync(BASELINE_DIR, { recursive: true });
    for (const f of shotFiles) copyFileSync(path.join(roundDir, f), path.join(BASELINE_DIR, f));
    console.log(`pixeldiff: accepted ${shotFiles.length} shot(s) from round '${chosenRound}' as the new baseline.`);
    return { ok: true, exitCode: 0 };
  }

  const rows = [];
  let anyFail = false;

  for (const f of shotFiles) {
    const name = f.replace(/\.png$/, '');
    const baselinePath = path.join(BASELINE_DIR, f);
    if (!existsSync(baselinePath)) {
      rows.push([name, 'n/a', 'NO BASELINE']);
      anyFail = true;
      continue;
    }
    const current = readPng(path.join(roundDir, f));
    const baseline = readPng(baselinePath);
    const { pct, sizeMismatch } = diffImages(current, baseline);
    const status = pct > threshold ? 'FAIL' : 'pass';
    if (status === 'FAIL') anyFail = true;
    rows.push([name, pct.toFixed(3) + (sizeMismatch ? ' (size!)' : ''), status]);
  }

  printTable(rows);
  console.log(anyFail ? `\npixeldiff: FAIL (threshold ${threshold}%)` : `\npixeldiff: PASS (threshold ${threshold}%)`);
  return { ok: !anyFail, exitCode: anyFail ? 1 : 0 };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  const result = runPixelDiff(args);
  process.exit(result.exitCode);
}
