#!/usr/bin/env node
/**
 * Deterministic screenshot capture, driven entirely through `window.__game`
 * (see src/harness/expose.ts) — never by synthesising mouse/keyboard events.
 * That's what makes a capture reproducible: the harness is told an exact
 * seed, an exact number of fixed sim steps, and an exact camera pose, so two
 * runs of the same shot list produce the same frame.
 *
 * Usage:
 *   node tools/capture.mjs [--shots <file.mjs>] [--round <name>] [--full] [--base-url <url>] [--port <n>]
 *
 *   --shots     Module exporting a default array of shots (see shots.default.mjs
 *               for the shape). Defaults to the engine's own dev-box shot list.
 *   --round     Output subfolder name under .harness/shots/. Defaults to an
 *               ISO-ish timestamp so successive runs never collide.
 *   --full      Capture at full resolution instead of the half-res default.
 *   --base-url  Point at an already-running dev server instead of spawning one.
 *   --port      Port to spawn vite on if --base-url is not given. Default 3040.
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startDevServer } from './support/devserver.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS_DIR = path.join(ROOT, '.harness', 'shots');

// Must match src/sim/sim.ts's FIXED_DT (120Hz fixed timestep, chosen there so
// fast enemies never tunnel the player — see that file's header comment).
// tools/ stays plain JS with no build step against src/, so this is a literal
// constant rather than an import; the sim test suite (tests/*.test.mjs)
// imports the real FIXED_DT and would catch the two ever drifting apart via
// any test that reasons about step counts over wall-clock seconds.
const FIXED_DT = 1 / 120;

const FULL_VIEWPORT = { width: 1280, height: 720 };
// Half-resolution is the default deliberately, not just for speed: it is a
// stronger test than a full-res one, not a weaker one, because if a material
// or lighting defect is still visible after downsampling it was never subtle.
// Full-res is for the one snapshot that actually ships to the critic.
const HALF_VIEWPORT = { width: 640, height: 360 };

function parseArgs(argv) {
  const out = { shots: null, round: null, full: false, baseUrl: null, port: 3040 };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--shots') out.shots = argv[++i];
    else if (argv[i] === '--round') out.round = argv[++i];
    else if (argv[i] === '--full') out.full = true;
    else if (argv[i] === '--base-url') out.baseUrl = argv[++i];
    else if (argv[i] === '--port') out.port = Number(argv[++i]);
  }
  return out;
}

async function loadShots(shotsPath) {
  const target = shotsPath ? path.resolve(shotsPath) : path.join(ROOT, 'tools', 'shots.default.mjs');
  const mod = await import(pathToFileURL(target).href);
  const shots = mod.default ?? mod.shots;
  if (!Array.isArray(shots) || shots.length === 0) {
    throw new Error(`capture: ${target} did not export a non-empty default array of shots`);
  }
  return shots;
}

/**
 * Capture one shot list against a running dev server. Exported so gate.mjs
 * (or a game repo's own script) can call it directly instead of shelling out.
 */
export async function runCapture({ shots, round, full = false, baseUrl }) {
  const viewport = full ? FULL_VIEWPORT : HALF_VIEWPORT;
  const outDir = path.join(SHOTS_DIR, round);
  mkdirSync(outDir, { recursive: true });

  const browser = await chromium.launch();
  const results = [];

  try {
    for (const shot of shots) {
      // A FRESH PAGE PER SHOT, ALWAYS. Do not hoist the context/page creation
      // out of this loop to "save time" — particle pools, decal buffers, and
      // exposure/tonemap adaptation state all live at the module or WebGL
      // scene level in the renderer, and only a full page reload is
      // guaranteed to reset every one of them. A shared page means shot N's
      // leftover muzzle-flash decals or exposure ramp bleed into shot N+1,
      // and the capture stops being a function of (seed, script) alone —
      // which silently poisons every pixel-diff run downstream. This is a
      // documented trap, not a missed optimisation.
      const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
      page.on('pageerror', (err) => consoleErrors.push(String(err)));

      try {
        const seed = shot.seed ?? 1;
        await page.goto(`${baseUrl}/?auto=1&seed=${seed}`, { waitUntil: 'load' });
        await page.waitForFunction(() => Boolean(window.__game && window.__game.ready()), { timeout: 20000 });

        // runGame() keeps its own requestAnimationFrame loop advancing the sim
        // on real wall-clock dt (see src/index.ts's `frame()`) even while this
        // harness drives it with window.__game.step(). That loop is already
        // running before we can react to `ready()` (ready itself requires a
        // few presented rAF frames), so by the time we call pause() the sim
        // has accumulated a variable, real-time-dependent head start — pausing
        // alone was measured to still leave shots non-bit-identical across
        // runs. restart() resets both the sim AND the fixed-step accumulator
        // (see createStepper in src/sim/sim.ts) to a clean zero, so pausing
        // and immediately restarting discards that warmup drift entirely.
        // restart() re-reads the same seed the page was loaded with, so this
        // does not change what's being captured.
        await page.evaluate(() => { window.__game.pause(); window.__game.restart(); });

        if (shot.spawn) {
          const { type, count, radius } = shot.spawn;
          await page.evaluate(({ type, count, radius }) => window.__game.spawn(type, count, radius),
            { type, count, radius });
        }

        const steps = Math.round((shot.advanceSeconds ?? 0) / FIXED_DT);
        if (steps > 0) await page.evaluate((n) => window.__game.step(n), steps);

        if (shot.camera) {
          const { x, y, z, yawDeg = 0, pitchDeg = 0 } = shot.camera;
          await page.evaluate(
            ({ x, y, z, yaw, pitch }) => window.__game.poseCamera(x, y, z, yaw, pitch),
            { x, y, z, yaw: (yawDeg * Math.PI) / 180, pitch: (pitchDeg * Math.PI) / 180 },
          );
        }

        const outPath = path.join(outDir, `${shot.name}.png`);
        await page.screenshot({ path: outPath });
        results.push({ name: shot.name, ok: true, path: outPath, consoleErrors: [...consoleErrors] });
      } catch (err) {
        results.push({ name: shot.name, ok: false, error: err.message, consoleErrors: [...consoleErrors] });
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }

  return { outDir, results };
}

function printSummary(results) {
  for (const r of results) {
    const status = r.ok ? 'ok  ' : 'FAIL';
    console.log(`  ${status}  ${r.name}${r.error ? `  — ${r.error}` : ''}`);
    if (r.consoleErrors.length > 0) {
      for (const e of r.consoleErrors) console.log(`        console error: ${e}`);
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = parseArgs(process.argv.slice(2));
  const round = args.round ?? new Date().toISOString().replace(/[:.]/g, '-');

  (async () => {
    const shots = await loadShots(args.shots);
    const server = args.baseUrl ? { url: args.baseUrl, stop() {} } : await startDevServer(args.port);

    console.log(`capture: round '${round}', ${shots.length} shot(s), ${args.full ? 'full' : 'half'}-res, server ${server.url}`);
    try {
      const { outDir, results } = await runCapture({ shots, round, full: args.full, baseUrl: server.url });
      printSummary(results);
      writeFileSync(path.join(outDir, '_manifest.json'), JSON.stringify({ round, full: args.full, results }, null, 2));

      const anyFail = results.some((r) => !r.ok);
      console.log(anyFail ? `\ncapture: FAIL — see above` : `\ncapture: wrote ${results.length} shot(s) to ${outDir}`);
      process.exitCode = anyFail ? 1 : 0;
    } finally {
      server.stop();
    }
  })().catch((err) => {
    console.error('capture: fatal error:', err);
    process.exitCode = 1;
  });
}
