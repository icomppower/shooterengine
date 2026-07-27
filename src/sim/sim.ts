/**
 * The sim orchestrator: a fixed-timestep step function over SimState.
 *
 * Fixed timestep is not negotiable here. The capture harness replays a seed and
 * pixel-diffs the result, so a variable dt would make every screenshot differ
 * from the last and the whole gate ladder would report noise as regressions.
 */

import { stepPlayer } from './controller.js';
import { stepWeapon } from './weapons.js';
import { stepEnemies, stepProjectiles } from './enemies.js';
import { stepWaves } from './waves.js';
import { freshInput, type Input, type SimState, type SimEvent } from './world.js';

/** 120Hz. Fine enough that fast zombies never tunnel through the player. */
export const FIXED_DT = 1 / 120;
/** Never simulate more than this much wall time in one frame. A tab that was
 *  backgrounded for a minute must not try to catch up sixty seconds of sim. */
const MAX_CATCHUP = 0.25;

export interface Stepper {
  /** Feed real elapsed seconds; runs zero or more fixed steps. */
  advance(elapsed: number, input: Input): SimEvent[];
  /** Interpolation factor between the last two sim states, 0..1. */
  alpha(): number;
}

export function createStepper(s: SimState): Stepper {
  let accumulator = 0;

  return {
    advance(elapsed: number, input: Input): SimEvent[] {
      s.events.length = 0;
      accumulator += Math.min(elapsed, MAX_CATCHUP);

      // Mouse deltas arrive per real frame, not per sim step. Applying the full
      // delta on every substep would multiply sensitivity by the substep count,
      // so it is divided across the steps this frame will run.
      const steps = Math.floor(accumulator / FIXED_DT);
      if (steps > 0) {
        const perStep: Input = {
          ...input,
          dYaw: input.dYaw / steps,
          dPitch: input.dPitch / steps,
        };

        for (let i = 0; i < steps; i++) {
          // Edge-triggered inputs must only fire on the first substep, or one
          // click becomes N clicks at high frame rates.
          const stepInput: Input = i === 0 ? perStep : { ...perStep, jump: false, pickCard: -1 };
          stepOnce(s, stepInput, FIXED_DT);
          accumulator -= FIXED_DT;
        }
      }

      return s.events;
    },

    alpha(): number {
      return accumulator / FIXED_DT;
    },
  };
}

export function stepOnce(s: SimState, input: Input, dt: number): void {
  s.time += dt;
  s.frame++;

  stepWaves(s, input, dt);
  stepPlayer(s, input, dt);
  stepWeapon(s, input, dt);
  stepEnemies(s, dt);
  stepProjectiles(s, dt);
}

/**
 * Run the sim headless for `seconds` with a scripted input function.
 *
 * This is the backbone of the test suite and of any balance harness: a whole
 * match runs in milliseconds with no renderer attached.
 */
export function runHeadless(
  s: SimState,
  seconds: number,
  script?: (s: SimState, t: number) => Partial<Input>,
): SimEvent[] {
  const all: SimEvent[] = [];
  const steps = Math.round(seconds / FIXED_DT);

  for (let i = 0; i < steps; i++) {
    const input = { ...freshInput(), ...(script ? script(s, s.time) : {}) };
    s.events.length = 0;
    stepOnce(s, input, FIXED_DT);
    for (const e of s.events) all.push(e);
    if (s.wave.phase === 'dead' || s.wave.phase === 'won') break;
  }

  return all;
}
