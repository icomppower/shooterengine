/**
 * Collision: capsule-vs-box movement (src/sim/collision.ts) plus the full
 * player controller loop for the arena-bounds test, where the thing under
 * test is buildWorld()'s perimeter-wall insurance rather than the low-level
 * solver.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeCollider, moveCapsule } from '../src/sim/collision.js';
import { freshSim, stepN, FIXED_DT } from './support/fixture.mjs';

// ---------------------------------------------------------------------------
// Arena bounds
// ---------------------------------------------------------------------------

const DIRECTIONS = [
  { name: 'N', forward: 1, right: 0 },
  { name: 'S', forward: -1, right: 0 },
  { name: 'E', forward: 0, right: 1 },
  { name: 'W', forward: 0, right: -1 },
  { name: 'NE', forward: 1, right: 1 },
  { name: 'NW', forward: 1, right: -1 },
  { name: 'SE', forward: -1, right: 1 },
  { name: 'SW', forward: -1, right: -1 },
];

for (const dir of DIRECTIONS) {
  test(`player cannot escape arena bounds after 30s running ${dir.name}`, () => {
    const s = freshSim(1);
    const { min, max } = s.data.environment.bounds;
    stepN(s, Math.round(30 / FIXED_DT), () => ({ forward: dir.forward, right: dir.right }));

    // Generous tolerance (0.5m, a quarter of the 2m wall thickness) — this is
    // an escape check, not a precise contact-point check.
    assert.ok(s.player.cap.x >= min[0] - 0.5 && s.player.cap.x <= max[0] + 0.5,
      `x=${s.player.cap.x} escaped [${min[0]}, ${max[0]}]`);
    assert.ok(s.player.cap.z >= min[2] - 0.5 && s.player.cap.z <= max[2] + 0.5,
      `z=${s.player.cap.z} escaped [${min[2]}, ${max[2]}]`);
  });
}

// ---------------------------------------------------------------------------
// Thin-wall tunneling
// ---------------------------------------------------------------------------

test('capsule cannot tunnel a thin wall in one large step at max speed', () => {
  const wall = makeCollider({ x: 5, y: 1, z: 0 }, { x: 0.1, y: 4, z: 10 }); // thin along x
  const cap = { x: 0, y: 0, z: 0, radius: 0.4, height: 1.8 };

  // A single huge horizontal step (as if a bugged frame applied 50m/s*dt with
  // no substepping) that would land at x=50, clean through the wall, if the
  // solver did not substep by radius*0.5 internally.
  const res = moveCapsule(cap, 50, 0, 0, [wall], 0);

  assert.ok(res.blockedX, 'expected the move to report blockedX');
  assert.ok(cap.x < 5 - 0.05, `capsule tunnelled through: ended at x=${cap.x}`);
});

// ---------------------------------------------------------------------------
// Step-up
// ---------------------------------------------------------------------------

test('step-up climbs a 0.3m kerb but not a 2m wall, with the same stepOffset', () => {
  const floor = makeCollider({ x: 0, y: -0.5, z: 0 }, { x: 40, y: 1, z: 40 });
  const kerb = makeCollider({ x: 2, y: 0.15, z: 0 }, { x: 2, y: 0.3, z: 4 });
  const wall = makeCollider({ x: 2, y: 1.0, z: 0 }, { x: 2, y: 2.0, z: 4 });
  const stepOffset = 0.4; // taller than the kerb, shorter than the wall

  // Walk toward the kerb in small increments, as a real per-frame move would.
  const capKerb = { x: 0, y: 0, z: 0, radius: 0.4, height: 1.8 };
  for (let i = 0; i < 60; i++) moveCapsule(capKerb, 0.05, -0.05, 0, [floor, kerb], stepOffset);
  assert.ok(capKerb.y >= 0.28, `expected to have climbed the kerb, y=${capKerb.y}`);
  assert.ok(capKerb.x > 1.0, `expected to have advanced past the kerb's near face, x=${capKerb.x}`);

  // Same approach, same stepOffset, but a 2m wall in place of the kerb.
  const capWall = { x: 0, y: 0, z: 0, radius: 0.4, height: 1.8 };
  for (let i = 0; i < 60; i++) moveCapsule(capWall, 0.05, -0.05, 0, [floor, wall], stepOffset);
  assert.ok(capWall.y < 0.1, `should not have climbed the wall, y=${capWall.y}`);
  assert.ok(capWall.x < 1.05, `should be blocked at the wall's near face, x=${capWall.x}`);
});

// ---------------------------------------------------------------------------
// Grounded stability
// ---------------------------------------------------------------------------

test('player lands and stays grounded rather than oscillating', () => {
  const s = freshSim(1, { environment: { playerSpawn: [0, 0.5, 0] } });
  const groundedHistory = [];

  // 3s: enough to fall ~0.5m and settle, then hold still.
  stepN(s, Math.round(3 / FIXED_DT), () => {
    groundedHistory.push(s.player.grounded);
    return {};
  });

  const firstGroundedIdx = groundedHistory.findIndex(Boolean);
  assert.ok(firstGroundedIdx >= 0, 'player never touched the ground');
  assert.ok(firstGroundedIdx < Math.round(1 / FIXED_DT), 'took over a second to land');

  // Once grounded on flat, static ground with zero input, it must never flip
  // back to airborne — that flip is exactly what an oscillation bug looks like.
  const tail = groundedHistory.slice(firstGroundedIdx);
  assert.ok(tail.every(Boolean), 'grounded flickered false after first landing');
});
