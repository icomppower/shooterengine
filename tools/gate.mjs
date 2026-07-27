#!/usr/bin/env node
/**
 * The gate ladder. Runs cheap, mechanical checks in strictly increasing cost
 * order and stops at the FIRST failure — the entire point is to make the
 * (expensive) vision-model critic rare, so nothing below it should ever run
 * against a build that would have failed a cheaper check anyway.
 *
 *   1. tsc --noEmit + headless tests + boot with zero console errors
 *   2. perf probe (p95 >= 60fps hard gate)
 *   3. capture + pixel diff vs baseline
 *
 * Prints a compact summary table, not a wall of logs: each tool's own CLI
 * chatter is suppressed here because gate.mjs calls the *exported* functions
 * (runCapture / runPerfProbe / runPixelDiff) rather than shelling out to
 * their CLIs — those functions are silent by design and only return data.
 * Full diagnostic output is only printed for the step that actually failed.
 *
 * Exit codes distinguish which rung of the ladder failed:
 *   0 = GATE PASS            1 = gate 1 (build/test/boot) failed
 *   2 = gate 2 (perf) failed  3 = gate 3 (pixel diff) failed
 *   4 = infrastructure error (couldn't launch a browser / dev server, etc.)
 */
import { spawn } from 'node:child_process';
import { readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { startDevServer } from './support/devserver.mjs';
import { runPerfProbe } from './perf.mjs';
import { runCapture } from './capture.mjs';
import { runPixelDiff } from './pixeldiff.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '';
    proc.stdout.on('data', (d) => { out += d.toString(); });
    proc.stderr.on('data', (d) => { out += d.toString(); });
    proc.on('error', (err) => resolve({ code: -1, out: `${out}\n${err.message}` }));
    proc.on('close', (code) => resolve({ code, out }));
  });
}

async function stepTypecheck() {
  const tsc = path.join(ROOT, 'node_modules', '.bin', 'tsc');
  const { code, out } = await run(tsc, ['--noEmit']);
  return { name: 'typecheck', ok: code === 0, detail: code === 0 ? '' : 'tsc errors', output: out };
}

async function stepUnitTests() {
  const testsDir = path.join(ROOT, 'tests');
  const files = existsSync(testsDir)
    ? readdirSync(testsDir).filter((f) => f.endsWith('.test.mjs')).map((f) => path.join('tests', f))
    : [];
  if (files.length === 0) return { name: 'tests', ok: false, detail: 'no test files found', output: '' };

  const register = path.join(ROOT, 'tests', 'support', 'register.mjs');
  const { code, out } = await run(process.execPath, ['--import', register, '--test', ...files]);

  const m = out.match(/[ℹ#]\s*pass (\d+)/);
  const f = out.match(/[ℹ#]\s*fail (\d+)/);
  const detail = m && f ? `${m[1]} passed, ${f[1]} failed` : (code === 0 ? 'passed' : 'failed');
  return { name: 'tests', ok: code === 0, detail, output: out };
}

async function stepBootConsoleErrors(baseUrl) {
  let browser;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(msg.text()); });
    page.on('pageerror', (err) => errors.push(String(err)));

    await page.goto(`${baseUrl}/?auto=1`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__game && window.__game.ready()), { timeout: 20000 });

    return {
      name: 'boot (console errors)',
      ok: errors.length === 0,
      detail: errors.length === 0 ? '' : `${errors.length} console error(s)`,
      output: errors.join('\n'),
    };
  } catch (err) {
    return { name: 'boot (console errors)', ok: false, detail: 'boot failed', output: String(err) };
  } finally {
    if (browser) await browser.close();
  }
}

async function stepPerf(baseUrl) {
  try {
    const r = await runPerfProbe({ baseUrl });
    const fps95 = (1000 / r.p95).toFixed(1);
    return {
      name: 'perf (p95 fps)',
      ok: r.ok,
      detail: `p95=${fps95}fps, worst=${r.worst.toFixed(0)}ms, ${r.stalls.length} stall(s)>100ms`,
      output: JSON.stringify(r, null, 2),
    };
  } catch (err) {
    return { name: 'perf (p95 fps)', ok: false, detail: 'probe crashed', output: String(err) };
  }
}

async function stepCaptureAndDiff(baseUrl) {
  try {
    const shotsMod = await import('./shots.default.mjs');
    const shots = shotsMod.default;
    const round = `gate-${Date.now()}`;
    const { results } = await runCapture({ shots, round, full: false, baseUrl });

    const captureFail = results.filter((r) => !r.ok);
    if (captureFail.length > 0) {
      return {
        name: 'capture', ok: false,
        detail: `${captureFail.length}/${results.length} shot(s) failed to render`,
        output: JSON.stringify(results, null, 2),
      };
    }

    const diff = runPixelDiff({ round, threshold: 0.1 });
    return {
      name: 'pixeldiff',
      ok: diff.ok,
      detail: diff.ok ? `${results.length} shot(s) within threshold` : 'one or more shots exceeded threshold (see table above)',
      output: '',
    };
  } catch (err) {
    return { name: 'capture+pixeldiff', ok: false, detail: 'crashed', output: String(err) };
  }
}

function printTable(rows) {
  const cols = ['gate', 'step', 'status', 'detail'];
  const cells = rows.map((r) => [String(r.gate), r.name, r.ok ? 'PASS' : 'FAIL', r.detail ?? '']);
  const widths = cols.map((c, i) => Math.max(c.length, ...cells.map((row) => row[i].length)));
  const line = (row) => row.map((c, i) => c.padEnd(widths[i])).join('  ');
  console.log(line(cols));
  console.log(line(widths.map((w) => '-'.repeat(w))));
  for (const row of cells) console.log(line(row));
}

async function main() {
  const rows = [];
  let server;

  try {
    server = await startDevServer();
  } catch (err) {
    console.error('gate: could not start the dev server:', err.message);
    process.exit(4);
  }

  try {
    // --- Gate 1: build correctness ---
    for (const step of [stepTypecheck, stepUnitTests]) {
      const r = await step();
      rows.push({ gate: 1, ...r });
      if (!r.ok) { printTable(rows); console.log(`\n${r.output}`); process.exit(1); }
    }
    const boot = await stepBootConsoleErrors(server.url);
    rows.push({ gate: 1, ...boot });
    if (!boot.ok) { printTable(rows); console.log(`\n${boot.output}`); process.exit(1); }

    // --- Gate 2: perf ---
    const perf = await stepPerf(server.url);
    rows.push({ gate: 2, ...perf });
    if (!perf.ok) { printTable(rows); console.log(`\nperf detail:\n${perf.output}`); process.exit(2); }

    // --- Gate 3: capture + pixel diff ---
    const diff = await stepCaptureAndDiff(server.url);
    rows.push({ gate: 3, ...diff });
    if (!diff.ok) { printTable(rows); console.log(`\n${diff.output}`); process.exit(3); }

    printTable(rows);
    console.log('\nGATE PASS — ready for critic');
    process.exit(0);
  } finally {
    server.stop();
  }
}

main().catch((err) => {
  console.error('gate: fatal error:', err);
  process.exit(4);
});
