/**
 * Starts the vite dev server for capture/perf/gate, or reuses one that's
 * already up. Shared by capture.mjs, perf.mjs, and gate.mjs so the
 * "spawn it, poll until it answers, know how to tear it down" logic — plus
 * the "don't kill a server I didn't start" courtesy — lives in one place.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));

async function isUp(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(800) });
    return res.status < 500;
  } catch {
    return false;
  }
}

/**
 * Returns { url, stop() }. If a server is already answering on `port`, it is
 * reused and `stop()` is a no-op — the tools should never kill a dev server
 * a human left running for their own use.
 */
export async function startDevServer(port = 3040) {
  const url = `http://localhost:${port}`;

  if (await isUp(url)) {
    return { url, stop() {}, external: true };
  }

  const bin = path.join(ROOT, 'node_modules', '.bin', 'vite');
  const proc = spawn(bin, ['--port', String(port), '--strictPort'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let out = '';
  proc.stdout.on('data', (d) => { out += d.toString(); });
  proc.stderr.on('data', (d) => { out += d.toString(); });
  let spawnError = null;
  proc.on('error', (err) => { spawnError = err; });

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (spawnError) throw new Error(`devserver: failed to launch vite: ${spawnError.message}`);
    if (await isUp(url)) return { url, stop: () => proc.kill(), external: false };
    await new Promise((r) => setTimeout(r, 200));
  }

  proc.kill();
  throw new Error(`devserver: vite did not become ready on ${url} within 20s.\n${out}`);
}
