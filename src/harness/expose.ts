/**
 * `window.__game` — the seam every automated check goes through.
 *
 * The capture, perf, and pixel-diff tools all drive the game from here rather
 * than by synthesising input events. That is what makes a screenshot
 * reproducible: the harness asks for an exact number of fixed sim steps and an
 * exact camera, so two runs of the same seed produce the same frame.
 *
 * Kept deliberately small. Anything the tools need should be added here rather
 * than reached for by poking at internals, because internals move.
 */

import type { GameData } from '../types.js';
import type { GameHandle } from '../index.js';
import type { Input } from '../sim/world.js';

export type HarnessInput = Input;

export interface HarnessApi {
  /** Advance N fixed sim steps, then render once. */
  step(n: number): void;
  /**
   * Advance N steps with scripted input applied to each.
   *
   * The perf gate depends on this. An idle player produces the cheapest frame
   * in the game; the frame that decides whether this ships at 60fps is the one
   * where the player is firing into a swarm with muzzle light, tracers, decals,
   * and blood particles all live. Measuring anything else is measuring nothing.
   */
  drive(n: number, input: Partial<HarnessInput>): void;
  /** Freeze the run loop so nothing advances between a pose and a screenshot. */
  pause(): void;
  resume(): void;
  restart(): void;
  /** Place the camera explicitly. Overrides player position until the next step. */
  poseCamera(x: number, y: number, z: number, yaw: number, pitch: number): void;
  /** Teleport the player, which also moves the camera on the next render. */
  placePlayer(x: number, y: number, z: number, yaw: number, pitch: number): void;
  /** Spawn enemies on demand, for shots that need a crowd without waiting. */
  spawn(type: string, count: number, radius?: number): void;
  /** Compact numeric state for headless assertions. */
  state(): Record<string, number | string>;
  /** Rolling frame-time samples in ms, for the perf probe. */
  frameTimes(): number[];
  /** True once the first frame has been presented and shaders are warm. */
  ready(): boolean;
  triangles(): number;
}

declare global {
  interface Window {
    __game?: HarnessApi;
    __gameData?: GameData;
  }
}

export function installHarness(handle: GameHandle, data: GameData): void {
  const samples: number[] = [];
  let ready = false;
  let last = performance.now();

  // Sampling from rAF rather than from inside the render call measures the whole
  // frame including presentation, which is what actually determines whether the
  // game feels like 60fps.
  const sample = (): void => {
    const now = performance.now();
    const dt = now - last;
    last = now;
    if (dt > 0 && dt < 1000) {
      samples.push(dt);
      if (samples.length > 1200) samples.shift();
    }
    if (!ready && samples.length > 3) ready = true;
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);

  window.__gameData = data;
  window.__game = {
    step(n: number) { handle.stepFrames(n); },
    drive(n: number, input: Partial<Input>) { handle.stepFrames(n, input); },
    pause() { handle.pause(); },
    resume() { handle.resume(); },
    restart() { handle.restart(); samples.length = 0; },

    poseCamera(x, y, z, yaw, pitch) {
      const s = handle.sim;
      s.player.cap.x = x;
      s.player.cap.y = y - s.player.eyeHeight;
      s.player.cap.z = z;
      s.player.yaw = yaw;
      s.player.pitch = pitch;
      handle.stepFrames(0);
    },

    placePlayer(x, y, z, yaw, pitch) {
      const s = handle.sim;
      s.player.cap.x = x;
      s.player.cap.y = y;
      s.player.cap.z = z;
      s.player.yaw = yaw;
      s.player.pitch = pitch;
      s.player.vel.x = s.player.vel.y = s.player.vel.z = 0;
    },

    spawn(type: string, count: number, radius = 8) {
      const s = handle.sim;
      const decl = data.enemies[type];
      if (!decl) return;
      for (let i = 0; i < count; i++) {
        // Deterministic ring placement, not random — a capture that spawns a
        // crowd must produce the same crowd every time or pixel diff is noise.
        const a = (i / count) * Math.PI * 2;
        const r = radius * (0.55 + ((i * 37) % 100) / 220);
        s.enemies.push({
          id: s.nextId++,
          type,
          decl,
          cap: {
            x: s.player.cap.x + Math.cos(a) * r,
            y: s.player.cap.y,
            z: s.player.cap.z + Math.sin(a) * r,
            radius: decl.radius,
            height: decl.height,
          },
          vel: { x: 0, y: 0, z: 0 },
          hp: decl.hp,
          maxHp: decl.hp,
          yaw: a + Math.PI,
          speed: decl.speed,
          scale: 1,
          hue: 0,
          cooldown: 0,
          windup: -1,
          gaitPhase: (i * 0.7) % (Math.PI * 2),
          stagger: 0,
          dying: 0,
          alive: true,
          flankSide: i % 2 === 0 ? 1 : -1,
          flankTimer: 2,
          stuckTimer: 0,
          unstickTimer: 0,
          unstickSide: i % 2 === 0 ? 1 : -1,
          lastX: s.player.cap.x + Math.cos(a) * r,
          lastZ: s.player.cap.z + Math.sin(a) * r,
        });
      }
    },

    state() {
      const s = handle.sim;
      return {
        frame: s.frame,
        time: Number(s.time.toFixed(4)),
        phase: s.wave.phase,
        wave: s.wave.index,
        kills: s.wave.totalKills,
        enemies: s.enemies.filter((e) => e.alive).length,
        health: Number(s.player.health.toFixed(2)),
        ammo: s.weapon.ammo,
        reserve: s.weapon.reserve,
        px: Number(s.player.cap.x.toFixed(4)),
        py: Number(s.player.cap.y.toFixed(4)),
        pz: Number(s.player.cap.z.toFixed(4)),
        yaw: Number(s.player.yaw.toFixed(4)),
      };
    },

    frameTimes() { return [...samples]; },
    ready() { return ready; },
    triangles() { return handle.renderer.triangles; },
  };
}
