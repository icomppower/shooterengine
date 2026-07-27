#!/usr/bin/env node
/**
 * Frame-time probe: p50/p95/p99 with the camera MOVING and enemies ALIVE, at
 * real device pixel ratio.
 *
 * A static-camera benchmark is not a perf test. It under-renders (nothing new
 * enters the frustum, so draw calls and shader permutations stay whatever was
 * already warm) and it is exactly the shape of benchmark that hid a real
 * regression in the reference project this harness is modelled on: 34
 * shaders compiling lazily mid-frame caused 728-1236ms stalls while a static
 * benchmark still read 94fps, because the static camera never looked at
 * anything that needed one of those shaders. So this probe drives the camera
 * around a sweep and spawns a mixed crowd of every declared enemy type before
 * measuring, specifically to provoke first-use shader/material compiles
 * inside the measurement window instead of before it.
 *
 * The sim is driven by the game's own real requestAnimationFrame loop here —
 * unlike capture.mjs, which pauses it and steps by hand for determinism, perf
 * needs actual wall-clock frame pacing, since frame time IS the thing under
 * test.
 *
 * Usage:
 *   node tools/perf.mjs [--seed <n>] [--duration <ms>] [--dpr <n>] [--base-url <url>] [--port <n>]
 *
 *   --duration  Measurement window in ms. Default 15000. Kept well under the
 *               ~1200-sample rolling buffer in src/harness/expose.ts (at
 *               60fps, 15s is ~900 frames) so nothing gets evicted before we
 *               read it.
 *   --dpr       Device pixel ratio to render at. Default 2 (typical Retina
 *               laptop) — there is no "real" physical display in headless
 *               Playwright, so this is the closest stand-in for "real DPR"
 *               the brief asks for. Override for a specific target device.
 */
import { chromium } from 'playwright';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startDevServer } from './support/devserver.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const VIEWPORT = { width: 1280, height: 720 };
const STALL_MS = 100;
const HARD_FAIL_FPS = 60;

function parseArgs(argv) {
  const out = { seed: 1, duration: 15000, dpr: 2, baseUrl: null, port: 3040, gpu: true };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--seed') out.seed = Number(argv[++i]);
    else if (argv[i] === '--duration') out.duration = Number(argv[++i]);
    else if (argv[i] === '--dpr') out.dpr = Number(argv[++i]);
    else if (argv[i] === '--base-url') out.baseUrl = argv[++i];
    else if (argv[i] === '--port') out.port = Number(argv[++i]);
    // Opt out of the real GPU. Produces a number that CANNOT be compared to
    // the 60fps bar — see runPerfProbe.
    else if (argv[i] === '--headless') out.gpu = false;
  }
  return out;
}

function percentile(sortedAsc, p) {
  if (sortedAsc.length === 0) return NaN;
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, Math.ceil((p / 100) * sortedAsc.length) - 1));
  return sortedAsc[idx];
}

/**
 * Runs the probe against a live dev server and returns the raw measurement
 * plus the pass/fail verdict, without printing — exported so gate.mjs can
 * call it directly and fold the verdict into its own summary table.
 */
export async function runPerfProbe({ seed = 1, duration = 15000, dpr = 2, baseUrl, gpu = true }) {
  // Headless Chromium falls back to SwiftShader, which software-rasterises every
  // pixel — the same scene that runs at 84fps on the GPU reads ~10fps there.
  // A perf gate measured that way fails 100% of builds forever and the ladder
  // never reaches the critic, so the probe runs HEADED by default and only
  // drops to headless when explicitly asked (CI with no display).
  //
  // If a headless number is ever needed, treat it as a relative trend against a
  // headless baseline. Never compare it to the 60fps bar.
  const browser = await chromium.launch(
    gpu
      ? { headless: false, args: ['--hide-scrollbars', '--mute-audio'] }
      : { args: ['--mute-audio'] },
  );
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: dpr });
  const page = await context.newPage();
  const consoleErrors = [];
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => consoleErrors.push(String(err)));

  try {
    await page.goto(`${baseUrl}/?auto=1&seed=${seed}`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__game && window.__game.ready()), { timeout: 20000 });

    // Spawn one of every declared enemy type (not just one) so every enemy
    // material/geometry combination the game ships gets its first real draw
    // call inside the measured window, per the shader-compile trap above.
    const enemyTypes = await page.evaluate(() => Object.keys(window.__gameData?.enemies ?? {}));
    for (const type of enemyTypes) {
      await page.evaluate((t) => window.__game.spawn(t, 5, 9), type);
    }

    // Sweep the camera around a circuit for the whole measurement window via
    // an in-page rAF loop, so it rides on the SAME rAF cadence the real game
    // loop presents on (an externally-driven camera move, e.g. one poseCamera
    // call per Playwright round-trip, would be paced by IPC latency instead
    // of real frame timing and would misrepresent both the movement and the
    // measurement).
    const raw = await page.evaluate(({ durationMs }) => new Promise((resolve) => {
      const g = window.__game;
      const start = performance.now();
      const radius = 9;
      function tick() {
        const t = (performance.now() - start) / 1000;
        const angle = t * 0.5;
        g.placePlayer(Math.cos(angle) * radius, 1.7, Math.sin(angle) * radius, angle + Math.PI, Math.sin(t * 0.3) * 0.2);
        if (performance.now() - start < durationMs) requestAnimationFrame(tick);
        else resolve(g.frameTimes());
      }
      requestAnimationFrame(tick);
    }), { durationMs: duration });

    const triangles = await page.evaluate(() => window.__game.triangles());

    const samples = raw.filter((x) => typeof x === 'number' && x > 0);
    const sorted = [...samples].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const p99 = percentile(sorted, 99);
    const worst = sorted.length > 0 ? sorted[sorted.length - 1] : NaN;
    const worstIdx = raw.indexOf(worst);
    const stalls = raw.map((ms, i) => ({ ms, i })).filter((s) => s.ms > STALL_MS);

    // Best-effort attribution: frameTimes() only carries per-frame durations,
    // not causes, so this is a heuristic based on WHEN the stall happened —
    // early in the sampled window (near page load / first spawn) points at
    // pipeline or shader compilation; later points at runtime cost (AI,
    // physics, GC). Good enough to point a human at the right suspect.
    const earlyCutoff = Math.min(raw.length, 30);
    const attribute = (i) => (i >= 0 && i < earlyCutoff
      ? 'likely shader/pipeline compilation (early in the sampled window)'
      : 'runtime stall (investigate AI/physics/GC around this frame)');

    const p95Fps = 1000 / p95;
    const pass = p95Fps >= HARD_FAIL_FPS;

    return {
      ok: pass,
      seed, duration, dpr, triangles, enemyTypeCount: enemyTypes.length,
      sampleCount: samples.length,
      p50, p95, p99, worst, worstAttribution: attribute(worstIdx),
      stalls: stalls.map((s) => ({ ms: s.ms, attribution: attribute(s.i) })),
      consoleErrors,
    };
  } finally {
    await context.close();
    await browser.close();
  }
}

function printReport(r) {
  const fps = (ms) => (ms > 0 ? (1000 / ms).toFixed(1) : 'n/a');
  console.log(`perf: seed=${r.seed} duration=${r.duration}ms dpr=${r.dpr} samples=${r.sampleCount} enemyTypes=${r.enemyTypeCount} triangles=${r.triangles}`);
  console.log('');
  console.log(`  p50   ${r.p50.toFixed(2)}ms  (${fps(r.p50)}fps)`);
  console.log(`  p95   ${r.p95.toFixed(2)}ms  (${fps(r.p95)}fps)  <- hard gate: must be >= ${HARD_FAIL_FPS}fps`);
  console.log(`  p99   ${r.p99.toFixed(2)}ms  (${fps(r.p99)}fps)`);
  console.log(`  worst ${r.worst.toFixed(2)}ms  (${fps(r.worst)}fps)  — ${r.worstAttribution}`);

  if (r.stalls.length > 0) {
    console.log(`\n  ⚠ ${r.stalls.length} frame(s) over ${STALL_MS}ms:`);
    for (const s of r.stalls.slice(0, 20)) console.log(`      ${s.ms.toFixed(1)}ms — ${s.attribution}`);
    if (r.stalls.length > 20) console.log(`      ... and ${r.stalls.length - 20} more`);
  }
  if (r.consoleErrors.length > 0) {
    console.log(`\n  console errors during the probe:`);
    for (const e of r.consoleErrors) console.log(`      ${e}`);
  }
  console.log('');
  console.log(r.ok ? `perf: PASS (p95 ${fps(r.p95)}fps >= ${HARD_FAIL_FPS}fps)` : `perf: FAIL (p95 ${fps(r.p95)}fps < ${HARD_FAIL_FPS}fps)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));

  (async () => {
    const server = args.baseUrl ? { url: args.baseUrl, stop() {} } : await startDevServer(args.port);
    try {
      const result = await runPerfProbe({ ...args, baseUrl: server.url });
      printReport(result);
      process.exitCode = result.ok ? 0 : 1;
    } finally {
      server.stop();
    }
  })().catch((err) => {
    console.error('perf: fatal error:', err);
    process.exitCode = 1;
  });
}
