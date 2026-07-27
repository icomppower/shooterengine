/**
 * Wave state machine: spawn queue draining, the wave->break transition gate,
 * the break->wave gate (card must be taken first), and endless scaling.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startWave, takeCard, waveAt } from '../src/sim/waves.js';
import { aliveCount, waveHpMultiplier, waveSpeedMultiplier } from '../src/sim/enemies.js';
import { freshSim, stepN, FIXED_DT } from './support/fixture.mjs';

test('wave advances only once the queue is empty AND all enemies are dead', () => {
  const s = freshSim(1);
  startWave(s, 0);
  const decl = s.data.waves[0]; // { spawns: {grunt:4}, spawnInterval:0.6, maxAlive:5, ... }

  // Run long enough to drain the whole spawn queue (4 * 0.6s plus margin),
  // but nobody is being shot, so all 4 grunts should be alive and the queue
  // empty.
  stepN(s, Math.round(4 * decl.spawnInterval / FIXED_DT) + 60, () => ({}));

  assert.equal(s.wave.queue.length, 0, 'spawn queue should be drained');
  assert.equal(aliveCount(s), 4, 'all 4 grunts should have spawned and be alive');
  assert.equal(s.wave.phase, 'wave', 'must NOT advance while enemies are still alive');

  // Now kill them all directly (bypassing aim) and step one more tick.
  for (const e of s.enemies) { e.alive = false; e.hp = 0; e.dying = 0; }
  stepN(s, 1, () => ({}));

  assert.equal(s.wave.phase, 'break', 'should advance to break once the last enemy dies');
});

test('break phase does not advance while a card is still offered, even after breakTimer expires', () => {
  const s = freshSim(1);
  startWave(s, 0);
  s.wave.queue = []; // force the queue-empty branch without waiting out spawns
  stepN(s, 1, () => ({})); // queue empty + aliveCount 0 -> flips to 'break', offers cards

  assert.equal(s.wave.phase, 'break');
  assert.ok(s.wave.offered.length > 0, 'fixture declares upgrade cards, so break should offer some');

  const breakTime = s.data.waves[0].breakTime;
  stepN(s, Math.round((breakTime + 5) / FIXED_DT), () => ({})); // way past breakTimer, card never picked

  assert.equal(s.wave.phase, 'break', 'must not leave break while a card is still on offer');
  assert.equal(s.wave.index, 0);

  // Take a card now; the break should end on (or very shortly after) the
  // next tick since breakTimer is already <= 0.
  takeCard(s, s.wave.offered[0]);
  stepN(s, 1, () => ({}));

  assert.equal(s.wave.phase, 'wave');
  assert.equal(s.wave.index, 1);
});

test('endless scaling produces monotonically harder waves past the declared table', () => {
  const s = freshSim(1);
  const declaredLen = s.data.waves.length;

  let prevCount = -Infinity;
  let prevMaxAlive = -Infinity;
  let prevInterval = Infinity;

  for (let i = declaredLen; i < declaredLen + 8; i++) {
    const w = waveAt(s, i);
    const totalSpawns = Object.values(w.spawns).reduce((a, b) => a + b, 0);

    assert.ok(totalSpawns >= prevCount, `wave ${i} spawn count regressed: ${totalSpawns} < ${prevCount}`);
    assert.ok(w.maxAlive >= prevMaxAlive, `wave ${i} maxAlive regressed`);
    assert.ok(w.spawnInterval <= prevInterval + 1e-9, `wave ${i} spawnInterval got easier (longer)`);

    prevCount = totalSpawns;
    prevMaxAlive = w.maxAlive;
    prevInterval = w.spawnInterval;
  }

  // HP and speed scaling are derived from wave.index directly, not waveAt().
  let prevHpMul = -Infinity;
  let prevSpeedMul = -Infinity;
  for (let i = declaredLen; i < declaredLen + 8; i++) {
    s.wave.index = i;
    const hpMul = waveHpMultiplier(s);
    const speedMul = waveSpeedMultiplier(s);
    assert.ok(hpMul > prevHpMul, `hp multiplier did not increase at wave ${i}`);
    assert.ok(speedMul > prevSpeedMul, `speed multiplier did not increase at wave ${i}`);
    prevHpMul = hpMul;
    prevSpeedMul = speedMul;
  }
});
