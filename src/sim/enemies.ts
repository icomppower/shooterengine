/**
 * Enemy steering, swarm separation, and melee resolution.
 *
 * There is no navmesh. The arena is a single connected space, so enemies steer
 * straight at the player, slide along walls when blocked, and push out of each
 * other. That is enough for a defend-a-space loop and it keeps 60+ enemies
 * inside the frame budget, which a pathfinder would not.
 *
 * Brains are engine code selected by name from data — a game file picks
 * 'charger', it cannot define one.
 */

import { dist2, normalize, v3, type V3 } from './math.js';
import { moveCapsule } from './collision.js';
import { damagePlayer, playerEye } from './controller.js';
import type { EnemyState, SimState } from './world.js';
import type { EnemyDecl } from '../types.js';

/** Cap on separation work per frame. O(n^2) over a 60-strong swarm is 3600
 *  pair checks, which is fine; a spatial hash is premature until it isn't. */
const SEPARATION_RANGE = 2.2;

export function spawnEnemy(s: SimState, type: string, at: V3): EnemyState | null {
  const decl: EnemyDecl | undefined = s.data.enemies[type];
  if (!decl) return null;

  const scaleRange = decl.appearance.scaleRange ?? [1, 1];
  const scale = s.rng.range(scaleRange[0], scaleRange[1]);
  const hpMul = waveHpMultiplier(s);

  const e: EnemyState = {
    id: s.nextId++,
    type,
    decl,
    cap: { x: at.x, y: at.y, z: at.z, radius: decl.radius * scale, height: decl.height * scale },
    vel: v3(),
    hp: decl.hp * hpMul,
    maxHp: decl.hp * hpMul,
    yaw: 0,
    speed: decl.speed * s.rng.jitter(decl.speedJitter ?? 0) * waveSpeedMultiplier(s),
    scale,
    hue: (s.rng.next() * 2 - 1) * (decl.appearance.hueJitter ?? 0),
    cooldown: 0,
    windup: -1,
    gaitPhase: s.rng.next() * Math.PI * 2,
    stagger: 0,
    dying: 0,
    alive: true,
    flankSide: s.rng.next() < 0.5 ? -1 : 1,
    flankTimer: s.rng.range(1, 3),
    stuckTimer: 0,
    unstickTimer: 0,
    unstickSide: s.rng.next() < 0.5 ? -1 : 1,
    lastX: at.x,
    lastZ: at.z,
  };

  s.enemies.push(e);
  s.events.push({ t: 'enemySpawn', enemy: e.id, at });
  return e;
}

/** Endless scaling past the end of the declared wave table. */
function scalingExponent(s: SimState): number {
  const declared = s.data.waves.length;
  return Math.max(0, s.wave.index - declared);
}

export function waveHpMultiplier(s: SimState): number {
  const sc = s.data.endlessScaling;
  return sc ? Math.pow(sc.hpMul, scalingExponent(s)) : 1;
}

export function waveSpeedMultiplier(s: SimState): number {
  const sc = s.data.endlessScaling;
  return sc ? Math.pow(sc.speedMul, scalingExponent(s)) : 1;
}

/** Desired horizontal heading for one enemy, before separation. */
function brainDirection(s: SimState, e: EnemyState, dt: number): { x: number; z: number } {
  const p = s.player.cap;
  const dx = p.x - e.cap.x;
  const dz = p.z - e.cap.z;
  const d = Math.hypot(dx, dz) || 1;
  const tx = dx / d, tz = dz / d;

  switch (e.decl.brain) {
    case 'charger':
      // Straight line, full commitment. The pressure enemy.
      return { x: tx, z: tz };

    case 'shambler': {
      // Wanders off-axis on a slow sine so a crowd does not converge into a
      // single-file queue. The wobble is per-instance via gaitPhase.
      const wob = Math.sin(s.time * 0.7 + e.gaitPhase) * 0.35;
      return normalizedXZ(tx - tz * wob, tz + tx * wob);
    }

    case 'flanker': {
      // Arcs toward the player's side rather than their face. Flipping sides on
      // a timer is what makes it feel like it is working an angle.
      e.flankTimer -= dt;
      if (e.flankTimer <= 0) {
        e.flankSide *= -1;
        e.flankTimer = s.rng.range(1.5, 3.5);
      }
      // Commit to the straight line once close, or it orbits forever.
      const arc = d > 6 ? 0.85 : 0.15;
      return normalizedXZ(tx - tz * e.flankSide * arc, tz + tx * e.flankSide * arc);
    }

    case 'lobber': {
      // Holds a standoff ring and throws. Backs off if the player closes.
      const want = e.decl.attackRange * 0.8;
      const sign = d > want + 1 ? 1 : d < want - 1 ? -1 : 0;
      const strafe = Math.sin(s.time * 0.5 + e.gaitPhase) * 0.6;
      return normalizedXZ(tx * sign - tz * strafe, tz * sign + tx * strafe);
    }
  }
}

function normalizedXZ(x: number, z: number): { x: number; z: number } {
  const l = Math.hypot(x, z) || 1;
  return { x: x / l, z: z / l };
}

export function stepEnemies(s: SimState, dt: number): void {
  const player = s.player;
  const eye = playerEye(s);

  for (const e of s.enemies) {
    if (!e.alive) {
      e.dying -= dt;
      continue;
    }

    if (e.stagger > 0) e.stagger -= dt;

    const d = dist2(
      { x: e.cap.x, y: 0, z: e.cap.z },
      { x: player.cap.x, y: 0, z: player.cap.z },
    );
    const reach = e.decl.attackRange + e.cap.radius + player.cap.radius;

    // --- Attack windup ---
    // The hit is committed at windup start and lands when the timer expires, so
    // backing out of range mid-swing still saves the player. That readable
    // dodge window is the whole reason fast zombies are survivable.
    if (e.windup >= 0) {
      e.windup -= dt;
      if (e.windup <= 0) {
        e.windup = -1;
        e.cooldown = e.decl.attackCooldown;
        if (e.decl.brain === 'lobber' && e.decl.projectile) {
          throwProjectile(s, e, eye);
        } else if (d <= reach * 1.35 && player.alive) {
          damagePlayer(s, e.decl.damage, normalize(v3(
            e.cap.x - player.cap.x, 0, e.cap.z - player.cap.z,
          )), e.type);
          s.events.push({ t: 'enemyAttack', enemy: e.id, at: v3(e.cap.x, e.cap.y, e.cap.z) });
        }
      }
      // Rooted during the swing. Moving through a windup makes it unreadable.
      applyGravity(s, e, dt, 0, 0);
      faceTarget(e, player.cap.x, player.cap.z, dt);
      continue;
    }

    if (e.cooldown > 0) e.cooldown -= dt;

    const inRange = e.decl.brain === 'lobber' ? d <= e.decl.attackRange : d <= reach;
    if (inRange && e.cooldown <= 0 && player.alive) {
      e.windup = e.decl.attackWindup;
      applyGravity(s, e, dt, 0, 0);
      continue;
    }

    // --- Stuck detection ---
    //
    // There is no navmesh: enemies steer straight at the player and slide along
    // whatever they hit. That is cheap and works in open space, but it
    // DEADLOCKS in concave geometry — an enemy wedged in an inside corner
    // pushes into the corner forever, the wave never clears, and the run stalls
    // with no visible cause. Every stall observed in this game traced back to
    // an enemy that could not reach the player.
    //
    // The fix is the classic one for steering without pathfinding: notice you
    // are not making progress, and wall-follow for a moment instead of
    // charging. It is not a route planner and does not need to be — it only
    // has to break the symmetry that holds the enemy in the corner.
    // Progress is measured as GROUND GAINED ON THE PLAYER, not as distance
    // travelled. An enemy skating along the face of the loading dock moves at
    // full speed forever while getting no closer, so a displacement test calls
    // it healthy and the wave never ends. Measuring the gap instead catches
    // both failure modes — wedged in a corner, and sliding along a wall.
    //
    // Both distances are taken to the player's CURRENT position, so the
    // player's own movement cancels out and legitimately kiting away never
    // reads as an enemy being stuck.
    const prevGap = Math.hypot(e.lastX - player.cap.x, e.lastZ - player.cap.z);
    const gained = prevGap - d;
    e.lastX = e.cap.x;
    e.lastZ = e.cap.z;

    // Lobbers hold a standoff ring by design; closing is not their job.
    const holdingStation = e.decl.brain === 'lobber' && d <= e.decl.attackRange;

    if (!holdingStation && gained < e.speed * dt * 0.2) e.stuckTimer += dt;
    else e.stuckTimer = Math.max(0, e.stuckTimer - dt * 2);

    // A longer fuse than a displacement test needs: flankers arc deliberately
    // and separation jostling stalls an enemy for a moment in any dense crowd.
    // Only a sustained failure to close is a real problem.
    if (e.stuckTimer > 2.5 && e.unstickTimer <= 0) {
      e.unstickTimer = 1.3;
      e.unstickSide *= -1;
      e.stuckTimer = 0;
    }
    if (e.unstickTimer > 0) e.unstickTimer -= dt;

    // Last resort. If wall-following has not freed it after several attempts,
    // the enemy is somewhere the steering simply cannot solve — outside the
    // room through a geometry gap, or in a pocket with no exit. Returning it to
    // a spawn point guarantees the wave can always end, which matters far more
    // than where any individual zombie happens to be standing.
    if (e.stuckTimer > 11) {
      const pts = s.data.environment.spawnPoints;
      if (pts.length > 0) {
        const pt = s.rng.pick(pts);
        e.cap.x = pt[0]; e.cap.y = pt[1]; e.cap.z = pt[2];
        e.vel.x = e.vel.y = e.vel.z = 0;
      }
      e.stuckTimer = 0;
      e.unstickTimer = 0;
    }

    // --- Steering ---
    const want = brainDirection(s, e, dt);
    let mx = want.x, mz = want.z;

    if (e.unstickTimer > 0) {
      // Steer along the wall rather than into it: rotate the desired heading
      // ~80 degrees toward the chosen side.
      const a = e.unstickSide * 1.4;
      const ca = Math.cos(a), sa = Math.sin(a);
      const rx = mx * ca - mz * sa;
      const rz = mx * sa + mz * ca;
      mx = rx; mz = rz;
    }

    // --- Separation ---
    let sx = 0, sz = 0;
    for (const o of s.enemies) {
      if (o === e || !o.alive) continue;
      const ox = e.cap.x - o.cap.x;
      const oz = e.cap.z - o.cap.z;
      const od = Math.hypot(ox, oz);
      if (od > SEPARATION_RANGE || od < 1e-4) continue;
      const push = (1 - od / SEPARATION_RANGE) / od;
      sx += ox * push;
      sz += oz * push;
    }
    mx += sx * e.decl.separation;
    mz += sz * e.decl.separation;

    const ml = Math.hypot(mx, mz);
    if (ml > 1e-6) { mx /= ml; mz /= ml; }

    const stagFactor = e.stagger > 0 ? 0.35 : 1;
    const speed = e.speed * stagFactor;

    applyGravity(s, e, dt, mx * speed, mz * speed);
    faceTarget(e, player.cap.x, player.cap.z, dt);
    e.gaitPhase += speed * dt * (e.decl.appearance.gaitSpeed ?? 1) * 2.2;
  }

  // Reap corpses once their fade has run out.
  for (let i = s.enemies.length - 1; i >= 0; i--) {
    if (!s.enemies[i].alive && s.enemies[i].dying <= 0) s.enemies.splice(i, 1);
  }
}

function applyGravity(s: SimState, e: EnemyState, dt: number, vx: number, vz: number): void {
  e.vel.y -= s.data.player.gravity * dt;
  e.vel.y = Math.max(e.vel.y, -60);
  e.vel.x = vx;
  e.vel.z = vz;

  const res = moveCapsule(
    e.cap,
    vx * dt, e.vel.y * dt, vz * dt,
    s.world,
    // Enemies get a taller step than the player so a swarm does not pile up on
    // low cover; a zombie stuck on a sandbag reads as broken, not as tactics.
    s.data.player.stepOffset * 1.5,
  );

  if (res.grounded && e.vel.y < 0) e.vel.y = 0;
}

function faceTarget(e: EnemyState, tx: number, tz: number, dt: number): void {
  const want = Math.atan2(tx - e.cap.x, tz - e.cap.z);
  let diff = want - e.yaw;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  e.yaw += diff * Math.min(1, dt * 9);
}

function throwProjectile(s: SimState, e: EnemyState, target: V3): void {
  const pr = e.decl.projectile;
  if (!pr) return;

  const ox = e.cap.x;
  const oy = e.cap.y + e.decl.headHeight * e.scale;
  const oz = e.cap.z;

  const dx = target.x - ox, dy = target.y - oy, dz = target.z - oz;
  const flat = Math.hypot(dx, dz) || 1;
  const t = flat / pr.speed;
  // Lead the arc so the lob actually lands rather than falling short.
  const vy = dy / t + 0.5 * pr.gravity * t;

  s.projectiles.push({
    id: s.nextId++,
    pos: v3(ox, oy, oz),
    vel: v3((dx / flat) * pr.speed, vy, (dz / flat) * pr.speed),
    radius: pr.radius,
    damage: pr.damage,
    gravity: pr.gravity,
    material: pr.material,
    source: e.type,
    life: 6,
    alive: true,
  });
  s.events.push({ t: 'enemyAttack', enemy: e.id, at: v3(ox, oy, oz) });
}

export function stepProjectiles(s: SimState, dt: number): void {
  const p = s.player;

  for (const pr of s.projectiles) {
    if (!pr.alive) continue;

    pr.life -= dt;
    pr.vel.y -= pr.gravity * dt;
    pr.pos.x += pr.vel.x * dt;
    pr.pos.y += pr.vel.y * dt;
    pr.pos.z += pr.vel.z * dt;

    // Player hit: sphere against the player's capsule, approximated by a
    // horizontal distance plus a vertical span test.
    const hd = Math.hypot(pr.pos.x - p.cap.x, pr.pos.z - p.cap.z);
    if (
      p.alive &&
      hd < pr.radius + p.cap.radius &&
      pr.pos.y > p.cap.y &&
      pr.pos.y < p.cap.y + p.cap.height
    ) {
      damagePlayer(s, pr.damage, normalize(v3(pr.vel.x, 0, pr.vel.z)), pr.source);
      pr.alive = false;
      s.events.push({ t: 'impact', at: v3(pr.pos.x, pr.pos.y, pr.pos.z), nx: 0, ny: 1, nz: 0, surface: 'world' });
      continue;
    }

    // World hit, using the collision capsule as a cheap sphere probe.
    const probe = { x: pr.pos.x, y: pr.pos.y - pr.radius, z: pr.pos.z, radius: pr.radius, height: pr.radius * 2 };
    const before = { x: probe.x, y: probe.y, z: probe.z };
    moveCapsule(probe, 0, 0, 0, s.world, 0);
    const moved = Math.abs(probe.x - before.x) + Math.abs(probe.y - before.y) + Math.abs(probe.z - before.z);

    if (moved > 1e-4 || pr.life <= 0) {
      pr.alive = false;
      s.events.push({ t: 'impact', at: v3(pr.pos.x, pr.pos.y, pr.pos.z), nx: 0, ny: 1, nz: 0, surface: 'world' });
    }
  }

  for (let i = s.projectiles.length - 1; i >= 0; i--) {
    if (!s.projectiles[i].alive) s.projectiles.splice(i, 1);
  }
}

export const aliveCount = (s: SimState): number => s.enemies.reduce((n, e) => n + (e.alive ? 1 : 0), 0);
