/**
 * Weapons: mag/reserve bookkeeping, dry fire, bloom, and headshot damage.
 *
 * stepWeapon() refuses to fire while wave.phase is 'ready' or 'break' (see
 * src/sim/weapons.ts), so every test here force-sets phase to 'wave' rather
 * than driving the wave state machine — that machine has its own test file.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepWeapon, startReload } from '../src/sim/weapons.js';
import { freshSim, stepN, placeEnemy, FIXED_DT } from './support/fixture.mjs';

function readySim(seed = 1) {
  const s = freshSim(seed);
  s.wave.phase = 'wave';
  // stepWaves() runs every tick regardless of what the test cares about; with
  // an empty queue and zero enemies alive it would immediately decide the
  // wave is over and flip to 'break' (which also grants the wave's ammo
  // refill) — silently invalidating every weapon assertion below, since
  // stepWeapon() refuses to fire outside phase 'wave'. Keeping the queue
  // non-empty with a spawn timer that never fires sidesteps that entirely.
  s.wave.queue = ['grunt'];
  s.wave.spawnTimer = 9999;
  return s;
}

test('mag decrements one round per shot', () => {
  const s = readySim();
  const startAmmo = s.weapon.ammo;
  stepN(s, 1, () => ({ fire: true }));
  assert.equal(s.weapon.ammo, startAmmo - 1);
});

test('reload refills from reserve and no further than reserve allows', () => {
  const s = readySim();
  s.weapon.ammo = 5;
  s.weapon.reserve = 100;
  const mag = s.weapon.decl.magSize;

  startReload(s);
  assert.ok(s.weapon.reloading > 0, 'reload should be in progress');
  stepN(s, Math.round((s.weapon.decl.reloadTime + 0.1) / FIXED_DT), () => ({}));

  assert.equal(s.weapon.ammo, mag, 'should refill to a full mag when reserve is plentiful');
  assert.equal(s.weapon.reserve, 100 - (mag - 5));
});

test('reload is capped by reserve when reserve is smaller than the deficit', () => {
  const s = readySim();
  s.weapon.ammo = 5;
  s.weapon.reserve = 3; // less than the 25-round deficit for a 30-round mag
  startReload(s);
  stepN(s, Math.round((s.weapon.decl.reloadTime + 0.1) / FIXED_DT), () => ({}));

  assert.equal(s.weapon.ammo, 8, 'ammo should only grow by the available reserve');
  assert.equal(s.weapon.reserve, 0);

  // And a further reload attempt with an empty reserve must be a no-op.
  const ammoBefore = s.weapon.ammo;
  startReload(s);
  assert.equal(s.weapon.reloading, 0, 'startReload should refuse with reserve<=0');
  assert.equal(s.weapon.ammo, ammoBefore);
});

test('dry fire does not consume ammo (and cannot go negative)', () => {
  const s = readySim();
  s.weapon.ammo = 0;
  s.weapon.reserve = 0; // also block the auto-reload-on-empty path

  let sawDryFire = false;
  stepN(s, 5, () => ({ fire: true }), () => {
    sawDryFire ||= s.events.some((e) => e.t === 'dryFire');
  });

  assert.equal(s.weapon.ammo, 0);
  assert.ok(sawDryFire, 'expected a dryFire event');
});

test('bloom grows on sustained fire and decays once fire stops', () => {
  const s = readySim();
  s.weapon.reserve = 10000; // never interrupt firing with a reload

  // Hold the trigger for 1s on a 600rpm (10/s) automatic weapon.
  stepN(s, Math.round(1 / FIXED_DT), () => ({ fire: true }));
  const bloomAfterFiring = s.weapon.bloom;
  assert.ok(bloomAfterFiring > 0, 'bloom should have grown while firing');

  // Release the trigger and let it decay.
  stepN(s, Math.round(1 / FIXED_DT), () => ({ fire: false }));
  assert.ok(s.weapon.bloom < bloomAfterFiring, 'bloom should decay once fire stops');
});

test('bloom is clamped at spreadMax under continuous fire', () => {
  const s = readySim();
  s.weapon.reserve = 100000;
  stepN(s, Math.round(10 / FIXED_DT), () => ({ fire: true }));
  assert.ok(s.weapon.bloom <= s.weapon.decl.spreadMax + 1e-9);
});

// ---------------------------------------------------------------------------
// Headshot multiplier
// ---------------------------------------------------------------------------

test('a headshot deals headMultiplier times the body-shot damage', () => {
  // Body shot: enemy's head sphere parked far above the player's eye line, so
  // the flat-pitch ray hits the body cylinder instead.
  const sBody = readySim();
  const enemyBody = placeEnemy(sBody, 'grunt', [0, 0, -5], { headHeight: 3.0, headRadius: 0.3 });
  stepN(sBody, 1, () => ({ fire: true }));
  const bodyDamage = enemyBody.maxHp - enemyBody.hp;
  assert.ok(bodyDamage > 0, 'expected the body shot to land');
  assert.equal(bodyDamage, sBody.data.weapons.rifle.damage, 'no falloff, so this should be exact');

  // Headshot: head sphere centred exactly on the player's eye line.
  const sHead = readySim();
  const enemyHead = placeEnemy(sHead, 'grunt', [0, 0, -5], { headHeight: 1.6, headRadius: 0.3 });
  stepN(sHead, 1, () => ({ fire: true }));
  const headDamage = enemyHead.maxHp - enemyHead.hp;

  const decl = sHead.data.weapons.rifle;
  assert.equal(headDamage, bodyDamage * decl.headMultiplier);
});
