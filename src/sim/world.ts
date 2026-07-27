/**
 * Simulation state and its construction.
 *
 * Nothing in src/sim imports three.js or touches the DOM. The render layer reads
 * this state and draws it; it never writes back. That one-way rule is what lets
 * a full match run in node with no browser.
 */

import type { GameData, EnemyDecl, WeaponDecl } from '../types.js';
import { makeCollider, capsuleVsBox, type Collider, type Capsule } from './collision.js';
import { Rng } from './rng.js';
import { v3, type V3 } from './math.js';

/**
 * 'won' is terminal and distinct from 'dead'. A wave-survival game with no
 * victory state is not a game, it is a treadmill — the run can only ever end in
 * failure, so there is nothing to be good AT.
 */
export type Phase = 'ready' | 'wave' | 'break' | 'dead' | 'won';

export interface PlayerState {
  cap: Capsule;
  vel: V3;
  yaw: number;
  pitch: number;
  health: number;
  maxHealth: number;
  grounded: boolean;
  crouching: boolean;
  eyeHeight: number;
  /** Counts down; player takes no damage while positive. */
  invuln: number;
  /** Drives view bob. Advances with distance travelled, not with time, so
   *  standing still does not bob. */
  bobPhase: number;
  /** Multipliers accumulated from upgrade cards. */
  mods: Mods;
  alive: boolean;
}

export interface Mods {
  damage: number;
  fireRate: number;
  magSize: number;
  reloadTime: number;
  spread: number;
  moveSpeed: number;
  headMultiplier: number;
}

export const freshMods = (): Mods => ({
  damage: 1, fireRate: 1, magSize: 1, reloadTime: 1, spread: 1, moveSpeed: 1, headMultiplier: 1,
});

export interface WeaponState {
  key: string;
  decl: WeaponDecl;
  ammo: number;
  reserve: number;
  /** Seconds until the next shot is permitted. */
  cooldown: number;
  reloading: number;
  /** Current extra spread from sustained fire, in degrees. */
  bloom: number;
  /** Recoil kick applied to pitch, recovered over time. */
  kick: number;
  /** Viewmodel recoil, purely cosmetic. */
  viewKick: number;
  wantsFire: boolean;
  firedThisFrame: boolean;
}

export interface EnemyState {
  id: number;
  type: string;
  decl: EnemyDecl;
  cap: Capsule;
  vel: V3;
  hp: number;
  maxHp: number;
  yaw: number;
  speed: number;
  scale: number;
  hue: number;
  /** Seconds until this enemy may attack again. */
  cooldown: number;
  /** >0 means an attack is committed and will land when it reaches 0. */
  windup: number;
  /** Advances with movement; drives the gait animation. */
  gaitPhase: number;
  /** Brief stagger on being shot. Reads as impact without a hit animation. */
  stagger: number;
  /** Death timer for the corpse fade; the enemy is removed at 0. */
  dying: number;
  alive: boolean;
  /** Flanker brain: which side it is currently arcing toward. */
  flankSide: number;
  flankTimer: number;
  /** Seconds spent wanting to move but not actually moving. Drives unsticking. */
  stuckTimer: number;
  /** While positive, the enemy is wall-following instead of charging. */
  unstickTimer: number;
  unstickSide: number;
  lastX: number;
  lastZ: number;
}

export interface ProjectileState {
  id: number;
  pos: V3;
  vel: V3;
  radius: number;
  damage: number;
  gravity: number;
  material: string;
  /** Archetype that fired it, for damage attribution. */
  source: string;
  life: number;
  alive: boolean;
}

export interface WaveState {
  index: number;
  phase: Phase;
  /** Enemies still to spawn this wave, as a flat queue of type keys. */
  queue: string[];
  spawnTimer: number;
  breakTimer: number;
  /** Cards currently offered. Empty outside the break phase. */
  offered: string[];
  taken: Record<string, number>;
  killsThisWave: number;
  totalKills: number;
}

/** Everything the render, audio, and HUD layers react to. Drained every frame. */
export type SimEvent =
  | { t: 'shot'; weapon: string; from: V3; dir: V3; spreadDeg: number }
  | { t: 'impact'; at: V3; nx: number; ny: number; nz: number; surface: 'world' | 'enemy' }
  | { t: 'hit'; enemy: number; damage: number; head: boolean; at: V3 }
  | { t: 'kill'; enemy: number; type: string; at: V3 }
  | { t: 'dryFire'; weapon: string }
  | { t: 'reloadStart'; weapon: string }
  | { t: 'reloadEnd'; weapon: string }
  | { t: 'weaponSwitch'; weapon: string; slot: number }
  | { t: 'playerHurt'; amount: number; fromDir: V3; source: string }
  | { t: 'playerDied' }
  | { t: 'runWon'; waves: number; kills: number; time: number }
  | { t: 'waveStart'; index: number }
  | { t: 'waveEnd'; index: number }
  | { t: 'enemySpawn'; enemy: number; at: V3 }
  | { t: 'enemyAttack'; enemy: number; at: V3 }
  | { t: 'cardsOffered'; ids: string[] }
  | { t: 'cardTaken'; id: string };

export interface Input {
  forward: number;
  right: number;
  jump: boolean;
  crouch: boolean;
  fire: boolean;
  reload: boolean;
  /** Mouse delta in radians, consumed and zeroed each step. */
  dYaw: number;
  dPitch: number;
  /** Index of the upgrade card the player picked this frame, or -1. */
  pickCard: number;
  /** Weapon slot to switch to this frame, or -1. */
  switchSlot: number;
}

export const freshInput = (): Input => ({
  forward: 0, right: 0, jump: false, crouch: false, fire: false, reload: false,
  dYaw: 0, dPitch: 0, pickCard: -1, switchSlot: -1,
});

export interface SimState {
  data: GameData;
  rng: Rng;
  world: Collider[];
  player: PlayerState;
  /** Every slot in the loadout. These objects persist for the whole run, which
   *  is what makes per-slot ammo survive a switch. */
  slots: WeaponState[];
  slotIndex: number;
  /** The active slot. Always `slots[slotIndex]` — kept as a direct reference so
   *  render, HUD, and audio can read `s.weapon` without knowing about slots. */
  weapon: WeaponState;
  enemies: EnemyState[];
  projectiles: ProjectileState[];
  wave: WaveState;
  events: SimEvent[];
  time: number;
  /** Monotonic, used for ids and for the harness to confirm the sim advanced. */
  frame: number;
  nextId: number;
  /** Set once when the run ends, so the HUD can show a summary. */
  runTime: number;
}

const toV3 = (a: readonly [number, number, number]): V3 => v3(a[0], a[1], a[2]);

export function buildWorld(data: GameData): Collider[] {
  const out: Collider[] = [];
  const protos = data.environment.propProtos ?? {};

  for (const g of data.environment.geometry) {
    if (g.kind === 'box') {
      if (g.solid === false) continue;
      out.push(makeCollider(toV3(g.at), toV3(g.size), g.yaw ?? 0));
      continue;
    }
    const proto = protos[g.proto];
    if (!proto) continue;
    const s = g.scale ?? 1;
    const yaw = ((g.yaw ?? 0) * Math.PI) / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    for (const part of proto.parts) {
      if (part.solid === false) continue;
      // Rotate the part's local offset into world space before placing it.
      const px = part.at[0] * s, py = part.at[1] * s, pz = part.at[2] * s;
      const wx = g.at[0] + px * cy - pz * sy;
      const wz = g.at[2] + px * sy + pz * cy;
      out.push(makeCollider(
        v3(wx, g.at[1] + py, wz),
        v3(part.size[0] * s, part.size[1] * s, part.size[2] * s),
        (g.yaw ?? 0) + (part.yaw ?? 0),
      ));
    }
  }

  // Arena walls, so nothing can leave the declared bounds even if the map has a
  // gap. Cheap insurance against a data file that forgot a corner.
  const b = data.environment.bounds;
  const w = 2, h = 40;
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const sx = b.max[0] - b.min[0], sz = b.max[2] - b.min[2];
  const midY = b.min[1] + h / 2;
  out.push(makeCollider(v3(b.min[0] - w / 2, midY, cz), v3(w, h, sz + w * 2)));
  out.push(makeCollider(v3(b.max[0] + w / 2, midY, cz), v3(w, h, sz + w * 2)));
  out.push(makeCollider(v3(cx, midY, b.min[2] - w / 2), v3(sx + w * 2, h, w)));
  out.push(makeCollider(v3(cx, midY, b.max[2] + w / 2), v3(sx + w * 2, h, w)));

  return out;
}

/**
 * Report spawn points that are embedded in level geometry.
 *
 * This is a silent, expensive failure mode. An enemy spawned inside a wall gets
 * ejected by collision resolution — often to the far side of it — and then
 * spends the whole run stranded outside the room. The wave never clears, and
 * nothing in the game says why: the player just waits for enemies that are
 * standing in a car park.
 *
 * Cheap to check at load, so it is checked at load rather than trusted.
 */
export function validateSpawns(data: GameData, world: readonly Collider[]): string[] {
  const problems: string[] = [];
  const biggest = Object.values(data.enemies)
    .reduce((r, e) => Math.max(r, e.radius), 0.4);

  const probe = (x: number, y: number, z: number, radius: number, height: number): boolean => {
    const cap: Capsule = { x, y, z, radius, height };
    for (const c of world) if (capsuleVsBox(cap, c)) return true;
    return false;
  };

  data.environment.spawnPoints.forEach((p, i) => {
    if (probe(p[0], p[1], p[2], biggest, 1.8)) {
      problems.push(`spawnPoints[${i}] (${p[0]}, ${p[1]}, ${p[2]}) is inside level geometry`);
    }
  });

  const ps = data.environment.playerSpawn;
  if (probe(ps[0], ps[1], ps[2], data.player.radius, data.player.height)) {
    problems.push(`playerSpawn (${ps[0]}, ${ps[1]}, ${ps[2]}) is inside level geometry`);
  }

  return problems;
}

export function makeWeaponState(data: GameData, key: string, mods: Mods): WeaponState {
  const decl = data.weapons[key];
  if (!decl) throw new Error(`shooterengine: unknown weapon '${key}'`);
  const mag = Math.round(decl.magSize * mods.magSize);
  return {
    key, decl,
    ammo: mag,
    reserve: decl.reserveAmmo,
    cooldown: 0, reloading: 0, bloom: 0, kick: 0, viewKick: 0,
    wantsFire: false, firedThisFrame: false,
  };
}

export function createSim(data: GameData, seed = 1): SimState {
  const p = data.player;
  const spawn = toV3(data.environment.playerSpawn);
  const mods = freshMods();

  const player: PlayerState = {
    cap: { x: spawn.x, y: spawn.y, z: spawn.z, radius: p.radius, height: p.height },
    vel: v3(),
    yaw: ((data.environment.playerSpawnYaw ?? 0) * Math.PI) / 180,
    pitch: 0,
    health: p.maxHealth,
    maxHealth: p.maxHealth,
    grounded: false,
    crouching: false,
    eyeHeight: p.eyeHeight,
    invuln: 0,
    bobPhase: 0,
    mods,
    alive: true,
  };

  const world = buildWorld(data);
  for (const problem of validateSpawns(data, world)) {
    console.warn(`shooterengine: ${problem}`);
  }

  const loadout = p.loadout && p.loadout.length > 0 ? p.loadout : [p.startWeapon];
  const slots = loadout.map((key) => makeWeaponState(data, key, mods));
  const startIndex = Math.max(0, loadout.indexOf(p.startWeapon));

  return {
    data,
    rng: new Rng(seed),
    world,
    player,
    slots,
    slotIndex: startIndex,
    weapon: slots[startIndex],
    enemies: [],
    projectiles: [],
    wave: {
      index: 0, phase: 'ready', queue: [], spawnTimer: 0, breakTimer: 0,
      offered: [], taken: {}, killsThisWave: 0, totalKills: 0,
    },
    events: [],
    time: 0,
    frame: 0,
    nextId: 1,
    runTime: 0,
  };
}

/** Eye position in world space, including crouch. Bob is a render concern. */
export function eyePos(s: SimState): V3 {
  return v3(s.player.cap.x, s.player.cap.y + s.player.eyeHeight, s.player.cap.z);
}
