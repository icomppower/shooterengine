/**
 * Shared test fixture: a minimal but complete GameData object plus small
 * helpers for driving the sim from tests.
 *
 * There is no shipped game under games/ yet (src/render, src/runtime,
 * src/harness are all still empty), so the test suite declares its own tiny
 * arena rather than loading real content. The numbers below (weapon damage,
 * enemy hp, wave sizes) are chosen so a scripted "competent" player reliably
 * clears several waves inside the match test's time budget — they are test
 * tuning, not balance recommendations for a real game.
 */
import { createSim } from '../../src/sim/world.js';
// Top-level await is fine here: node --test loads each test file as its own
// ESM module graph, so this resolves once per test file before any test body runs.
export const { stepOnce, runHeadless, FIXED_DT } = await import('../../src/sim/sim.js');

/** Floor spans the whole arena; buildWorld() adds the four perimeter walls
 *  on top of this from environment.bounds, so this fixture only needs to
 *  declare the floor plus the special-purpose geometry used by collision
 *  tests (a step-up kerb and a too-tall wall). */
export function makeGameData(overrides = {}) {
  const base = {
    id: 'fixture',
    title: 'Fixture Arena',
    player: {
      maxHealth: 100,
      moveSpeed: 6,
      crouchSpeed: 3,
      acceleration: 12,
      friction: 9,
      jumpSpeed: 7,
      gravity: 20,
      eyeHeight: 1.6,
      crouchEyeHeight: 1.0,
      radius: 0.4,
      height: 1.8,
      stepOffset: 0.4,
      maxSlopeDeg: 45,
      hitInvuln: 0.5,
      startWeapon: 'rifle',
      fovDeg: 90,
    },
    environment: {
      bounds: { min: [-20, 0, -20], max: [20, 0, 20] },
      materials: { floor: { color: '#888888' }, box: { color: '#775544' } },
      geometry: [
        // Floor: top surface sits exactly at y=0, matching playerSpawn below.
        { kind: 'box', at: [0, -0.5, 0], size: [40, 1, 40], material: 'floor' },
      ],
      lighting: {
        ambient: '#ffffff', ambientIntensity: 1,
        sun: '#ffffff', sunIntensity: 1, sunDir: [0, -1, 0],
        fogColor: '#000000', fogDensity: 0,
        skyColor: '#000000', exposure: 1,
      },
      playerSpawn: [0, 0, 0],
      playerSpawnYaw: 0,
      spawnPoints: [
        [15, 0, 15], [-15, 0, 15], [15, 0, -15], [-15, 0, -15],
      ],
    },
    weapons: {
      rifle: {
        name: 'Rifle',
        damage: 34,
        headMultiplier: 3,
        rpm: 600,
        auto: true,
        magSize: 30,
        reserveAmmo: 300,
        reloadTime: 1.5,
        spreadDeg: 1.5,
        spreadPerShot: 0.6,
        spreadMax: 6,
        spreadDecay: 4,
        pellets: 1,
        range: 60,
        kickDeg: 0.5,
        viewmodel: { parts: [], offset: [0, 0, 0] },
        audio: { fire: 'fire', reload: 'reload', empty: 'empty' },
      },
    },
    enemies: {
      grunt: {
        name: 'Grunt',
        brain: 'charger',
        hp: 40,
        speed: 3.2,
        radius: 0.4,
        height: 1.8,
        headHeight: 1.6,
        headRadius: 0.3,
        damage: 8,
        attackRange: 1.2,
        attackCooldown: 1.0,
        attackWindup: 0.3,
        separation: 1,
        appearance: { parts: [], gait: 'shamble' },
      },
    },
    waves: [
      { spawns: { grunt: 4 }, spawnInterval: 0.6, maxAlive: 5, breakTime: 2, ammoRefill: 1 },
      { spawns: { grunt: 6 }, spawnInterval: 0.5, maxAlive: 6, breakTime: 2, ammoRefill: 1 },
      { spawns: { grunt: 8 }, spawnInterval: 0.4, maxAlive: 7, breakTime: 2, ammoRefill: 1 },
    ],
    endlessScaling: { hpMul: 1.15, countMul: 1.1, speedMul: 1.05 },
    upgrades: [
      { id: 'dmg', title: 'Damage', body: '', effects: [{ stat: 'damage', mul: 1.2 }] },
      { id: 'mag', title: 'Mag', body: '', effects: [{ stat: 'magSize', mul: 1.25 }] },
      { id: 'hp', title: 'Health', body: '', effects: [{ stat: 'maxHealth', add: 20 }] },
    ],
    upgradeChoices: 3,
    sounds: {},
    hud: {
      strings: {},
      accent: '#ffffff',
      danger: '#ff0000',
      crosshair: { gap: 4, length: 6, thickness: 2, color: '#ffffff' },
    },
  };

  return deepMerge(base, overrides);
}

function deepMerge(a, b) {
  if (Array.isArray(a) || Array.isArray(b) || typeof b !== 'object' || b === null) return b ?? a;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = deepMerge(a[k], b[k]);
  return out;
}

export function freshSim(seed = 1, overrides = {}) {
  return createSim(makeGameData(overrides), seed);
}

/** Step the sim `n` fixed ticks, calling `inputFn(s, simTime)` before each step
 *  to build that tick's input, and `afterFn(s, simTime)` after it — after is
 *  the hook to use for inspecting `s.events`, since those are cleared at the
 *  start of the tick and only populated once stepOnce() has run. */
export function stepN(s, n, inputFn, afterFn) {
  for (let i = 0; i < n; i++) {
    s.events.length = 0;
    const input = { forward: 0, right: 0, jump: false, crouch: false, fire: false, reload: false, dYaw: 0, dPitch: 0, pickCard: -1, ...(inputFn ? inputFn(s, s.time) : {}) };
    stepOnce(s, input, FIXED_DT);
    if (afterFn) afterFn(s, s.time);
  }
}

/** Directly push an EnemyState into the sim, bypassing spawnEnemy()'s RNG
 *  (scale/hue jitter, speed jitter) so aim/damage tests are exact. */
export function placeEnemy(s, type, at, declOverrides = {}) {
  const decl = { ...s.data.enemies[type], ...declOverrides };
  const e = {
    id: s.nextId++,
    type,
    decl,
    cap: { x: at[0], y: at[1], z: at[2], radius: decl.radius, height: decl.height },
    vel: { x: 0, y: 0, z: 0 },
    hp: decl.hp,
    maxHp: decl.hp,
    yaw: 0,
    speed: decl.speed,
    scale: 1,
    hue: 0,
    cooldown: 0,
    windup: -1,
    gaitPhase: 0,
    stagger: 0,
    dying: 0,
    alive: true,
    flankSide: 1,
    flankTimer: 2,
  };
  s.enemies.push(e);
  return e;
}

/** FNV-1a 32-bit over a string, returned as an 8-hex-digit string. Good
 *  enough to catch determinism regressions; this is not a security hash. */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Canonical, order-stable snapshot of the state fields that matter for a
 *  determinism check. Enemies are sorted by id since spawn order is stable
 *  but array compaction (corpse reaping) is not something we want to lean on. */
export function snapshotHash(s) {
  const enemies = [...s.enemies]
    .sort((a, b) => a.id - b.id)
    .map((e) => [e.id, e.type, r3(e.cap.x), r3(e.cap.y), r3(e.cap.z), r3(e.hp), e.alive]);

  const obj = {
    time: r3(s.time),
    frame: s.frame,
    player: [r3(s.player.cap.x), r3(s.player.cap.y), r3(s.player.cap.z), r3(s.player.health), s.player.alive],
    weapon: [s.weapon.ammo, s.weapon.reserve, r3(s.weapon.bloom)],
    waveIndex: s.wave.index,
    wavePhase: s.wave.phase,
    totalKills: s.wave.totalKills,
    enemyCount: s.enemies.length,
    enemies,
  };
  return fnv1a(JSON.stringify(obj));
}

/** Round to 3 decimals so the hash is stable across bit-identical float paths
 *  (which this sim guarantees) without also being sensitive to formatting. */
function r3(x) {
  return Math.round(x * 1000) / 1000;
}
