/**
 * Hitscan weapons, magazines, and hit resolution.
 *
 * Aim forgiveness lives here and is deliberately a SUBSET of the options the
 * brief listed — generous hitboxes, a spread cone, and no damage falloff.
 * Aim magnetism is intentionally absent: stacked with the other three it makes
 * the crosshair feel like it is dragging through syrup. If it is ever added,
 * the spread cone should shrink to compensate.
 */

import { clamp, DEG, forwardFrom, normalize, v3, type V3 } from './math.js';
import { rayVsCapsule, rayVsSphere, raycastWorld } from './collision.js';
import { playerEye } from './controller.js';
import type { Input, SimState } from './world.js';
import { makeWeaponState } from './world.js';

/** Effective spread half-angle in degrees, including bloom and upgrades. */
export function currentSpread(s: SimState): number {
  const w = s.weapon;
  return (w.decl.spreadDeg + w.bloom) * s.player.mods.spread;
}

/** Rotate `dir` by a random offset inside a cone of `halfAngleDeg`. */
function coneSample(s: SimState, dir: V3, halfAngleDeg: number): V3 {
  if (halfAngleDeg <= 1e-6) return dir;
  // Build a basis around dir. Any up vector works so long as it is not parallel.
  const up = Math.abs(dir.y) > 0.99 ? v3(1, 0, 0) : v3(0, 1, 0);
  const rx = normalize(v3(
    up.y * dir.z - up.z * dir.y,
    up.z * dir.x - up.x * dir.z,
    up.x * dir.y - up.y * dir.x,
  ));
  const ry = v3(
    dir.y * rx.z - dir.z * rx.y,
    dir.z * rx.x - dir.x * rx.z,
    dir.x * rx.y - dir.y * rx.x,
  );

  // sqrt keeps the distribution uniform over the disc instead of clustering
  // at the centre, which is what makes a shotgun pattern read as a pattern.
  const a = s.rng.next() * Math.PI * 2;
  const r = Math.tan(halfAngleDeg * DEG) * Math.sqrt(s.rng.next());
  const ox = Math.cos(a) * r, oy = Math.sin(a) * r;

  return normalize(v3(
    dir.x + rx.x * ox + ry.x * oy,
    dir.y + rx.y * ox + ry.y * oy,
    dir.z + rx.z * ox + ry.z * oy,
  ));
}

export function startReload(s: SimState): void {
  const w = s.weapon;
  const mag = Math.round(w.decl.magSize * s.player.mods.magSize);
  const hasStock = w.decl.infiniteReserve || w.reserve > 0;
  if (w.reloading > 0 || w.ammo >= mag || !hasStock) return;
  w.reloading = w.decl.reloadTime * s.player.mods.reloadTime;
  s.events.push({ t: 'reloadStart', weapon: w.key });
}

function finishReload(s: SimState): void {
  const w = s.weapon;
  const mag = Math.round(w.decl.magSize * s.player.mods.magSize);
  const need = mag - w.ammo;
  const take = w.decl.infiniteReserve ? need : Math.min(need, w.reserve);
  w.ammo += take;
  if (!w.decl.infiniteReserve) w.reserve -= take;
  w.reloading = 0;
  s.events.push({ t: 'reloadEnd', weapon: w.key });
}

/** True if this slot could still put a round downrange, now or after a reload. */
function slotHasAmmo(s: SimState, i: number): boolean {
  const w = s.slots[i];
  return w.ammo > 0 || w.decl.infiniteReserve === true || w.reserve > 0;
}

/** Switch slots, keeping each slot's own ammo. A switch is not a reload. */
export function switchSlot(s: SimState, index: number): void {
  if (index < 0 || index >= s.slots.length || index === s.slotIndex) return;
  // Abandon any reload in progress; resuming it on return would need per-slot
  // reload bookkeeping that buys nothing for this genre.
  s.weapon.reloading = 0;
  s.weapon.wantsFire = false;
  s.slotIndex = index;
  s.weapon = s.slots[index];
  // Switching costs the same as a short reload, so swapping is a real decision
  // under swarm pressure rather than a free instant.
  s.weapon.cooldown = Math.max(s.weapon.cooldown, 0.35);
  s.events.push({ t: 'weaponSwitch', weapon: s.weapon.key, slot: index });
}

interface PelletHit {
  dist: number;
  enemy: number;
  head: boolean;
  at: V3;
}

/** Nearest thing this pellet touches: an enemy, the world, or nothing. */
function tracePellet(s: SimState, from: V3, dir: V3, range: number): PelletHit {
  const worldDist = raycastWorld(from.x, from.y, from.z, dir.x, dir.y, dir.z, s.world, range);

  let best = worldDist;
  let hitEnemy = -1;
  let head = false;

  for (const e of s.enemies) {
    if (!e.alive) continue;
    const sc = e.scale;

    // Head first: a head hit inside the body capsule must win, and the head
    // sphere is deliberately wide enough to overlap the shoulders.
    const hy = e.cap.y + e.decl.headHeight * sc;
    const th = rayVsSphere(
      from.x, from.y, from.z, dir.x, dir.y, dir.z,
      e.cap.x, hy, e.cap.z, e.decl.headRadius * sc, best,
    );
    if (th >= 0 && th < best) { best = th; hitEnemy = e.id; head = true; continue; }

    const tb = rayVsCapsule(
      from.x, from.y, from.z, dir.x, dir.y, dir.z,
      e.cap.x, e.cap.y, e.cap.z, e.cap.radius, e.cap.height, best,
    );
    if (tb >= 0 && tb < best) { best = tb; hitEnemy = e.id; head = false; }
  }

  return {
    dist: best,
    enemy: hitEnemy,
    head,
    at: v3(from.x + dir.x * best, from.y + dir.y * best, from.z + dir.z * best),
  };
}

export function damageEnemy(s: SimState, id: number, amount: number, head: boolean, at: V3): void {
  const e = s.enemies.find((x) => x.id === id);
  if (!e || !e.alive) return;

  e.hp -= amount;
  e.stagger = Math.min(0.18, e.stagger + 0.09);
  s.events.push({ t: 'hit', enemy: id, damage: amount, head, at });

  if (e.hp <= 0) {
    e.alive = false;
    e.dying = 1.2;
    s.wave.killsThisWave++;
    s.wave.totalKills++;
    s.events.push({ t: 'kill', enemy: id, type: e.type, at: v3(e.cap.x, e.cap.y, e.cap.z) });
  }
}

function fire(s: SimState): void {
  const w = s.weapon;
  const p = s.player;

  if (w.ammo <= 0) {
    w.cooldown = 0.18;
    s.events.push({ t: 'dryFire', weapon: w.key });

    // Auto-reload on an empty trigger pull. Manual R still exists, but making
    // the player discover it mid-swarm is a bad first thirty seconds.
    if (w.decl.infiniteReserve || w.reserve > 0) {
      startReload(s);
      return;
    }

    // Truly dry: fall back to any slot that can still fire. This is the
    // mechanism that makes the soft-lock impossible rather than merely
    // unlikely — a player out of rifle ammo must always retain some way to
    // clear the wave, or the run can neither progress nor end.
    for (let i = 0; i < s.slots.length; i++) {
      if (i !== s.slotIndex && slotHasAmmo(s, i)) { switchSlot(s, i); return; }
    }
    return;
  }

  w.ammo--;
  w.cooldown = 60 / (w.decl.rpm * p.mods.fireRate);
  w.firedThisFrame = true;

  const from = playerEye(s);
  const dir = forwardFrom(p.yaw, p.pitch);
  const spread = currentSpread(s);

  s.events.push({ t: 'shot', weapon: w.key, from, dir, spreadDeg: spread });

  const pellets = w.decl.pellets ?? 1;
  const damage = w.decl.damage * p.mods.damage;

  for (let i = 0; i < pellets; i++) {
    const pd = coneSample(s, dir, spread);
    const hit = tracePellet(s, from, pd, w.decl.range);

    if (hit.enemy >= 0) {
      // No damage falloff, by design — a consistent kill at every range is
      // most of what makes the weapon feel forgiving.
      const mult = hit.head ? w.decl.headMultiplier * p.mods.headMultiplier : 1;
      damageEnemy(s, hit.enemy, damage * mult, hit.head, hit.at);
      s.events.push({ t: 'impact', at: hit.at, nx: -pd.x, ny: -pd.y, nz: -pd.z, surface: 'enemy' });
    } else if (hit.dist < w.decl.range) {
      s.events.push({ t: 'impact', at: hit.at, nx: -pd.x, ny: -pd.y, nz: -pd.z, surface: 'world' });
    }
  }

  w.bloom = Math.min(w.decl.spreadMax, w.bloom + w.decl.spreadPerShot);
  w.kick += w.decl.kickDeg;
  w.viewKick = Math.min(1, w.viewKick + 1);
}

export function stepWeapon(s: SimState, input: Input, dt: number): void {
  const w = s.weapon;
  const p = s.player;
  w.firedThisFrame = false;

  if (w.cooldown > 0) w.cooldown -= dt;
  if (w.reloading > 0) {
    w.reloading -= dt;
    if (w.reloading <= 0) finishReload(s);
  }

  // Bloom decays continuously; this is why burst-firing beats holding the trigger.
  w.bloom = Math.max(0, w.bloom - w.decl.spreadDecay * dt);

  // Recoil recovery pushes the view back down toward where it started.
  if (w.kick > 0) {
    const recover = Math.min(w.kick, 34 * dt);
    w.kick -= recover;
    p.pitch = clamp(p.pitch - recover * DEG, -89 * DEG, 89 * DEG);
  }
  w.viewKick = Math.max(0, w.viewKick - dt * 7);

  if (!p.alive || s.wave.phase === 'break' || s.wave.phase === 'ready' || s.wave.phase === 'won') {
    w.wantsFire = false;
    return;
  }

  if (input.switchSlot >= 0) switchSlot(s, input.switchSlot);
  if (input.reload) startReload(s);

  // Re-read the active slot: a switch above rebinds s.weapon, and `w` is now
  // the slot we just left.
  const active = s.weapon;
  const canFire = active.cooldown <= 0 && active.reloading <= 0;
  const trigger = active.decl.auto ? input.fire : input.fire && !active.wantsFire;
  if (canFire && trigger) fire(s);

  active.wantsFire = input.fire;
}

/** Replace the active slot outright, carrying nothing over. Used by pickups. */
export function equip(s: SimState, key: string): void {
  const next = makeWeaponState(s.data, key, s.player.mods);
  s.slots[s.slotIndex] = next;
  s.weapon = next;
}

/** Recompute derived weapon numbers after an upgrade card changes the mods. */
export function refreshWeaponMods(s: SimState): void {
  const w = s.weapon;
  const mag = Math.round(w.decl.magSize * s.player.mods.magSize);
  if (w.ammo > mag) w.ammo = mag;
}
