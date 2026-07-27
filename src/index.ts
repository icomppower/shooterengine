/**
 * Engine entry point.
 *
 * A game is a single `GameData` object. `runGame(GAME)` is the entire public
 * API — everything else in this package is implementation detail that a
 * consuming game repo should never need to import.
 */

import { createSim, freshInput, type Input, type SimState } from './sim/world.js';
import { createStepper, FIXED_DT, runHeadless, stepOnce } from './sim/sim.js';
import { Renderer } from './render/renderer.js';
import { InputManager } from './runtime/input.js';
import { AudioEngine } from './audio/synth.js';
import { Hud } from './hud/hud.js';
import { installHarness } from './harness/expose.js';
import type { GameData, RunOptions } from './types.js';

export type { GameData, RunOptions } from './types.js';
export { createSim, runHeadless, stepOnce, FIXED_DT };
export type { SimState } from './sim/world.js';

export interface GameHandle {
  readonly sim: SimState;
  readonly renderer: Renderer;
  /** Advance exactly N fixed sim steps and render once. Deterministic — this is
   *  what the capture harness drives instead of wall-clock time.
   *
   *  `input` is applied to every step. Without it the harness can only ever
   *  observe an idle player, so the perf probe would never measure the frame
   *  that actually matters: firing into a swarm, with muzzle light, tracers,
   *  decals, and blood all live at once. */
  stepFrames(n: number, input?: Partial<Input>): void;
  pause(): void;
  resume(): void;
  restart(): void;
  dispose(): void;
}

export function runGame(data: GameData, opts: RunOptions = {}): GameHandle {
  const mount = opts.mount ?? document.body;

  const canvas = opts.canvas ?? (() => {
    const c = document.createElement('canvas');
    c.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;display:block;';
    mount.appendChild(c);
    return c;
  })();

  let sim = createSim(data, opts.seed ?? 1);
  let stepper = createStepper(sim);

  const renderer = new Renderer(data, canvas, opts.pixelRatio);
  const audio = new AudioEngine(data);
  const hud = new Hud(mount, data);
  const input = new InputManager(canvas);

  input.onGesture = () => audio.unlock();

  let running = !opts.freeze;
  let last = performance.now();
  let raf = 0;
  let currentWeapon = data.player.startWeapon;

  const syncWeapon = (): void => {
    if (sim.weapon.key !== currentWeapon) {
      currentWeapon = sim.weapon.key;
      renderer.setWeapon(currentWeapon, data);
    }
  };

  const consumeInput = () => {
    input.syncSlots(sim.slots.length, sim.slotIndex);
    const i = input.consume();
    const card = hud.consumeCardPick();
    if (card >= 0) i.pickCard = card;
    return i;
  };

  const present = (dt: number): void => {
    syncWeapon();
    renderer.render(sim, dt);
    hud.update(sim, dt);
    audio.setListener(
      sim.player.cap.x,
      sim.player.cap.y + sim.player.eyeHeight,
      sim.player.cap.z,
      sim.player.yaw,
    );
  };

  const frame = (now: number): void => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min((now - last) / 1000, 0.25);
    last = now;

    if (!running) return;

    const events = stepper.advance(dt, consumeInput());
    audio.handleEvents(events, sim);
    hud.handleEvents(events, sim);

    // Restarting inside the event loop would invalidate `sim` mid-frame, so the
    // death screen waits for an explicit gesture instead.
    present(dt);
  };

  raf = requestAnimationFrame(frame);

  const handle: GameHandle = {
    get sim() { return sim; },
    renderer,

    stepFrames(n: number, scripted?: Partial<Input>) {
      for (let i = 0; i < n; i++) {
        sim.events.length = 0;
        const i0 = { ...freshInput(), ...scripted };
        // Edge-triggered inputs fire only on the first step, matching what the
        // real stepper does — otherwise one scripted jump becomes N jumps.
        if (i > 0) { i0.jump = false; i0.pickCard = -1; }
        stepOnce(sim, i0, FIXED_DT);
        if (sim.events.length) {
          audio.handleEvents(sim.events, sim);
          hud.handleEvents(sim.events, sim);
        }
      }
      present(FIXED_DT);
    },

    pause() { running = false; },
    resume() { last = performance.now(); running = true; },

    restart() {
      sim = createSim(data, opts.seed ?? 1);
      stepper = createStepper(sim);
      currentWeapon = data.player.startWeapon;
      renderer.setWeapon(currentWeapon, data);
      present(0);
    },

    dispose() {
      cancelAnimationFrame(raf);
      input.dispose();
      hud.dispose();
      audio.dispose();
      renderer.dispose();
    },
  };

  // Restart on click from the death screen.
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyN' && sim.wave.phase === 'dead') handle.restart();
  });

  installHarness(handle, data);

  if (opts.autoStart) {
    // Nudge the sim out of 'ready' without needing a real gesture, so a capture
    // run does not sit on the start screen forever.
    const i = freshInput();
    i.forward = 1;
    stepOnce(sim, i, FIXED_DT);
  }

  return handle;
}
