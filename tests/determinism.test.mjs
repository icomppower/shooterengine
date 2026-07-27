/**
 * Determinism is the single most important property this engine has: the
 * capture harness pixel-diffs a replayed seed against a baseline PNG, and if
 * two runs of the same seed + same scripted input can diverge, every gate
 * above pixel-diff in the ladder is meaningless noise.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshSim, stepN, snapshotHash, FIXED_DT } from './support/fixture.mjs';

/** A deterministic scripted input: sinusoidal movement/aim plus periodic
 *  firing and card picks. No Math.random, no wall-clock — only `t`. */
function script(_s, t) {
  return {
    forward: Math.sin(t * 0.7),
    right: Math.cos(t * 0.5),
    jump: Math.floor(t * 3) % 7 === 0,
    crouch: Math.floor(t * 2) % 11 === 0,
    fire: Math.floor(t * 4) % 2 === 0,
    dYaw: Math.sin(t * 1.3) * 0.01,
    dPitch: Math.cos(t * 0.9) * 0.005,
    pickCard: Math.floor(t * 10) % 97 === 0 ? 0 : -1,
  };
}

const THIRTY_SECONDS_STEPS = Math.round(30 / FIXED_DT);

test('same seed + same scripted input -> identical state hash after 30s', () => {
  const a = freshSim(1234);
  const b = freshSim(1234);

  stepN(a, THIRTY_SECONDS_STEPS, script);
  stepN(b, THIRTY_SECONDS_STEPS, script);

  assert.equal(a.frame, b.frame, 'frame count should match trivially');
  assert.equal(snapshotHash(a), snapshotHash(b));
});

test('same seed + same scripted input -> identical hash at every 5s checkpoint, not just the end', () => {
  // A single end-of-run hash comparison can pass even if the two runs
  // diverged and reconverged by luck (or hide a divergence that a longer run
  // would have amplified). Checking every checkpoint is the cheap version of
  // "verify sustained agreement across the whole run".
  const a = freshSim(777);
  const b = freshSim(777);
  const stepsPerCheckpoint = Math.round(5 / FIXED_DT);

  for (let cp = 0; cp < 6; cp++) {
    stepN(a, stepsPerCheckpoint, script);
    stepN(b, stepsPerCheckpoint, script);
    assert.equal(snapshotHash(a), snapshotHash(b), `diverged at checkpoint t=${(cp + 1) * 5}s`);
  }
});

test('different seeds produce a different hash (sanity check the hash is not trivially constant)', () => {
  const a = freshSim(1);
  const b = freshSim(2);
  stepN(a, THIRTY_SECONDS_STEPS, script);
  stepN(b, THIRTY_SECONDS_STEPS, script);
  assert.notEqual(snapshotHash(a), snapshotHash(b));
});
