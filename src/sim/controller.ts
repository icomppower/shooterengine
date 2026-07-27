/**
 * Player movement. Part of the controller + physics + hit-resolution unit, which
 * has one owner and is never fanned out — the three fight each other whenever
 * they are edited independently.
 *
 * No sprint and no ADS, per the game brief. Movement is quake-flavoured
 * accelerate/friction rather than a lerp to target velocity, because the
 * backpedal-and-kite loop the game is built around needs momentum to read.
 */

import { clamp, damp, DEG, type V3 } from './math.js';
import { moveCapsule } from './collision.js';
import type { Input, SimState } from './world.js';

const MAX_PITCH = 89 * DEG;

export function stepPlayer(s: SimState, input: Input, dt: number): void {
  const p = s.player;
  const cfg = s.data.player;

  // --- Look ---
  p.yaw -= input.dYaw;
  p.pitch = clamp(p.pitch - input.dPitch, -MAX_PITCH, MAX_PITCH);
  // Keep yaw bounded so it never drifts into float mush over a long run.
  if (p.yaw > Math.PI) p.yaw -= Math.PI * 2;
  else if (p.yaw < -Math.PI) p.yaw += Math.PI * 2;

  if (!p.alive) return;

  // --- Crouch ---
  // Standing back up is refused if something is overhead: the capsule would
  // otherwise grow into a ceiling and get ejected through it.
  const wantCrouch = input.crouch;
  if (wantCrouch !== p.crouching) {
    if (wantCrouch) {
      p.crouching = true;
      p.cap.height = cfg.height * 0.6;
    } else {
      const probe = { ...p.cap, height: cfg.height };
      const before = { x: probe.x, y: probe.y, z: probe.z };
      moveCapsule(probe, 0, 0, 0, s.world, 0);
      // If resolving the taller capsule moved it, there was no room.
      const moved = Math.abs(probe.x - before.x) + Math.abs(probe.y - before.y) + Math.abs(probe.z - before.z);
      if (moved < 1e-3) {
        p.crouching = false;
        p.cap.height = cfg.height;
      }
    }
  }

  const targetEye = p.crouching ? cfg.crouchEyeHeight : cfg.eyeHeight;
  p.eyeHeight = damp(p.eyeHeight, targetEye, 14, dt);

  // --- Wish direction, in the yaw frame ---
  const sinY = Math.sin(p.yaw), cosY = Math.cos(p.yaw);
  // Forward is -Z rotated by yaw, matching forwardFrom() and three.js.
  let wx = -sinY * input.forward + cosY * input.right;
  let wz = -cosY * input.forward - sinY * input.right;
  const wl = Math.hypot(wx, wz);
  if (wl > 1) { wx /= wl; wz /= wl; }

  const speed = (p.crouching ? cfg.crouchSpeed : cfg.moveSpeed) * p.mods.moveSpeed;

  // --- Friction, only on the ground ---
  if (p.grounded) {
    const cur = Math.hypot(p.vel.x, p.vel.z);
    if (cur > 0) {
      const drop = Math.max(cur, 1) * cfg.friction * dt;
      const scale = Math.max(0, cur - drop) / cur;
      p.vel.x *= scale;
      p.vel.z *= scale;
    }
  }

  // --- Accelerate toward the wish direction ---
  if (wl > 1e-6) {
    const current = p.vel.x * wx + p.vel.z * wz;
    const add = clamp(speed - current, 0, cfg.acceleration * speed * dt * (p.grounded ? 1 : 0.25));
    p.vel.x += wx * add;
    p.vel.z += wz * add;
  }

  // --- Gravity and jump ---
  if (p.grounded && input.jump && p.vel.y <= 0.01) {
    p.vel.y = cfg.jumpSpeed;
    p.grounded = false;
  } else {
    p.vel.y -= cfg.gravity * dt;
  }
  // Terminal velocity, so a long fall cannot outrun the substepping.
  p.vel.y = Math.max(p.vel.y, -60);

  // --- Integrate ---
  const res = moveCapsule(
    p.cap,
    p.vel.x * dt, p.vel.y * dt, p.vel.z * dt,
    s.world,
    cfg.stepOffset,
  );

  if (res.blockedX) p.vel.x = 0;
  if (res.blockedZ) p.vel.z = 0;
  if (res.ceiling && p.vel.y > 0) p.vel.y = 0;
  if (res.grounded) {
    if (p.vel.y < 0) p.vel.y = 0;
    p.grounded = true;
  } else {
    p.grounded = false;
  }

  // --- View bob, driven by distance so idling is still ---
  const travelled = Math.hypot(p.vel.x, p.vel.z) * dt;
  if (p.grounded) p.bobPhase += travelled * 3.4;

  if (p.invuln > 0) p.invuln -= dt;
}

/** Where shots originate and where the camera sits. */
export function playerEye(s: SimState): V3 {
  return { x: s.player.cap.x, y: s.player.cap.y + s.player.eyeHeight, z: s.player.cap.z };
}

/**
 * `source` is the archetype key that dealt the damage. Attribution is what
 * turns "the player died at wave 9" into an actionable number — without it,
 * tuning the roster is guesswork about which enemy is actually ending runs.
 * It also lets the death screen name what killed you, which players want.
 */
export function damagePlayer(s: SimState, amount: number, fromDir: V3, source = 'unknown'): void {
  const p = s.player;
  if (!p.alive || p.invuln > 0) return;

  p.health -= amount;
  p.invuln = s.data.player.hitInvuln;
  s.events.push({ t: 'playerHurt', amount, fromDir, source });

  if (p.health <= 0) {
    p.health = 0;
    p.alive = false;
    s.wave.phase = 'dead';
    s.runTime = s.time;
    s.events.push({ t: 'playerDied' });
  }
}
