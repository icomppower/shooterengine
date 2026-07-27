/**
 * Static-world collision: vertical capsules against yaw-rotated boxes.
 *
 * Chosen over a physics library because the world is entirely boxes and the sim
 * must run headless and bit-identically under `node --test`. Everything here is
 * pure arithmetic on plain numbers — no WASM, no async init, no float mode that
 * differs between browser and node.
 *
 * A box may carry yaw, so colliders are OBBs with a vertical axis. Every query
 * rotates into the box's local frame, solves the axis-aligned case, and rotates
 * the answer back. That keeps one AABB solver instead of two code paths.
 */

import { clamp, type V3 } from './math.js';

export interface Collider {
  /** Centre. */
  readonly cx: number; readonly cy: number; readonly cz: number;
  /** Half-extents in the box's own frame. */
  readonly hx: number; readonly hy: number; readonly hz: number;
  readonly sin: number;
  readonly cos: number;
  readonly yawed: boolean;
}

export function makeCollider(at: V3, size: V3, yawDeg = 0): Collider {
  const y = (yawDeg * Math.PI) / 180;
  return {
    cx: at.x, cy: at.y, cz: at.z,
    hx: Math.abs(size.x) / 2, hy: Math.abs(size.y) / 2, hz: Math.abs(size.z) / 2,
    sin: Math.sin(y), cos: Math.cos(y),
    yawed: Math.abs(yawDeg % 360) > 1e-6,
  };
}

/** World point -> box-local offset from the box centre. */
function toLocal(c: Collider, x: number, z: number): { lx: number; lz: number } {
  const dx = x - c.cx, dz = z - c.cz;
  if (!c.yawed) return { lx: dx, lz: dz };
  return { lx: dx * c.cos + dz * c.sin, lz: -dx * c.sin + dz * c.cos };
}

/** Box-local vector -> world vector. */
function toWorldVec(c: Collider, lx: number, lz: number): { x: number; z: number } {
  if (!c.yawed) return { x: lx, z: lz };
  return { x: lx * c.cos - lz * c.sin, z: lx * c.sin + lz * c.cos };
}

export interface Capsule {
  /** Position is the capsule's FOOT, not its centre. Everything downstream
   *  reasons about "where the feet are", so storing the centre only invites
   *  off-by-half-height bugs. */
  x: number; y: number; z: number;
  radius: number;
  height: number;
}

export interface Hit {
  /** Outward normal, pointing from the box toward the capsule. */
  nx: number; ny: number; nz: number;
  depth: number;
}

/**
 * Deepest overlap between a vertical capsule and one box, or null if separate.
 */
export function capsuleVsBox(cap: Capsule, c: Collider): Hit | null {
  const r = cap.radius;
  // Capsule spine endpoints, inset by the radius at both caps.
  const ay = cap.y + r;
  const by = cap.y + cap.height - r;
  if (by < ay) return null; // Degenerate: height < 2r. Treated as no-collide.

  const { lx, lz } = toLocal(c, cap.x, cap.z);

  const minY = c.cy - c.hy, maxY = c.cy + c.hy;
  // Point on the spine closest to the box's vertical span.
  let sy: number;
  if (by < minY) sy = by;
  else if (ay > maxY) sy = ay;
  else sy = clamp((Math.max(ay, minY) + Math.min(by, maxY)) * 0.5, ay, by);

  // Closest point on the box (local frame) to that spine point.
  const px = clamp(lx, -c.hx, c.hx);
  const py = clamp(sy - c.cy, -c.hy, c.hy);
  const pz = clamp(lz, -c.hz, c.hz);

  let dx = lx - px, dy = sy - c.cy - py, dz = lz - pz;
  let d2 = dx * dx + dy * dy + dz * dz;

  if (d2 > r * r) return null;

  if (d2 > 1e-12) {
    const d = Math.sqrt(d2);
    const w = toWorldVec(c, dx / d, dz / d);
    return { nx: w.x, ny: dy / d, nz: w.z, depth: r - d };
  }

  // Spine point is inside the box. Escape along the axis of least penetration.
  const ex = c.hx - Math.abs(lx);
  const ey = c.hy - Math.abs(sy - c.cy);
  const ez = c.hz - Math.abs(lz);
  if (ey <= ex && ey <= ez) {
    const s = sy - c.cy >= 0 ? 1 : -1;
    return { nx: 0, ny: s, nz: 0, depth: ey + r };
  }
  if (ex <= ez) {
    const s = lx >= 0 ? 1 : -1;
    const w = toWorldVec(c, s, 0);
    return { nx: w.x, ny: 0, nz: w.z, depth: ex + r };
  }
  const s = lz >= 0 ? 1 : -1;
  const w = toWorldVec(c, 0, s);
  return { nx: w.x, ny: 0, nz: w.z, depth: ez + r };
}

export interface MoveResult {
  grounded: boolean;
  /** True if a wall stopped horizontal motion — used to kill accumulated speed. */
  blockedX: boolean;
  blockedZ: boolean;
  /** True if the capsule's head hit something, so upward velocity should die. */
  ceiling: boolean;
  steppedUp: boolean;
}

const GROUND_NY = 0.7; // ~45deg. Anything flatter than this counts as floor.

/**
 * Resolve a capsule out of the world in place, iterating a few times because one
 * push can shove the capsule into a neighbouring box (corners, crate stacks).
 */
function resolvePenetration(cap: Capsule, world: readonly Collider[], out: MoveResult): void {
  for (let iter = 0; iter < 4; iter++) {
    let worst: Hit | null = null;
    for (const c of world) {
      const h = capsuleVsBox(cap, c);
      if (h && (!worst || h.depth > worst.depth)) worst = h;
    }
    if (!worst) return;

    // A hair of extra push stops the capsule from re-colliding next frame at
    // exactly zero distance, which otherwise chatters on flat ground.
    const push = worst.depth + 1e-4;
    cap.x += worst.nx * push;
    cap.y += worst.ny * push;
    cap.z += worst.nz * push;

    if (worst.ny > GROUND_NY) out.grounded = true;
    else if (worst.ny < -GROUND_NY) out.ceiling = true;
    else {
      if (Math.abs(worst.nx) > 0.3) out.blockedX = true;
      if (Math.abs(worst.nz) > 0.3) out.blockedZ = true;
    }
  }
}

function overlapsAny(cap: Capsule, world: readonly Collider[]): boolean {
  for (const c of world) if (capsuleVsBox(cap, c)) return true;
  return false;
}

/**
 * Move a capsule by `dx,dy,dz` against the world, with step-up.
 *
 * Horizontal and vertical are resolved separately: doing them together lets a
 * wall push feed into the ground check and makes the player climb sheer faces.
 */
export function moveCapsule(
  cap: Capsule,
  dx: number, dy: number, dz: number,
  world: readonly Collider[],
  stepOffset: number,
): MoveResult {
  const out: MoveResult = { grounded: false, blockedX: false, blockedZ: false, ceiling: false, steppedUp: false };

  // --- Vertical ---
  cap.y += dy;
  resolvePenetration(cap, world, out);

  // --- Horizontal, substepped so fast movement cannot tunnel a thin wall ---
  const hlen = Math.hypot(dx, dz);
  if (hlen > 1e-9) {
    const steps = Math.max(1, Math.ceil(hlen / (cap.radius * 0.5)));
    const sx = dx / steps, sz = dz / steps;

    for (let i = 0; i < steps; i++) {
      const beforeX = cap.x, beforeZ = cap.z, beforeY = cap.y;
      cap.x += sx;
      cap.z += sz;

      if (!overlapsAny(cap, world)) continue;

      // Blocked. Try stepping up over it before giving up — this is what makes
      // kerbs, sandbags, and stair treads walkable without authoring ramps.
      let stepped = false;
      if (stepOffset > 0) {
        const probe: Capsule = { x: cap.x, y: beforeY + stepOffset, z: cap.z, radius: cap.radius, height: cap.height };
        if (!overlapsAny(probe, world)) {
          // Settle back down onto whatever we just climbed onto.
          let drop = 0;
          const settle: Capsule = { ...probe };
          while (drop < stepOffset) {
            settle.y = probe.y - (drop + 0.02);
            if (overlapsAny(settle, world)) break;
            drop += 0.02;
          }
          cap.y = probe.y - Math.max(0, drop - 0.02);
          stepped = true;
          out.steppedUp = true;
          out.grounded = true;
        }
      }

      if (!stepped) {
        cap.x = beforeX;
        cap.z = beforeZ;
        const sub: MoveResult = { grounded: false, blockedX: false, blockedZ: false, ceiling: false, steppedUp: false };

        // Slide: retry each axis alone so a glancing wall does not stop motion dead.
        cap.x += sx;
        if (overlapsAny(cap, world)) { cap.x = beforeX; sub.blockedX = true; }
        cap.z += sz;
        if (overlapsAny(cap, world)) { cap.z = beforeZ; sub.blockedZ = true; }

        out.blockedX ||= sub.blockedX;
        out.blockedZ ||= sub.blockedZ;
      }
    }
  }

  resolvePenetration(cap, world, out);

  // Ground probe: a capsule resting exactly on a surface is not penetrating it,
  // so without this the player is airborne on alternate frames and cannot jump.
  if (!out.grounded) {
    const probe: Capsule = { x: cap.x, y: cap.y - 0.06, z: cap.z, radius: cap.radius, height: cap.height };
    if (overlapsAny(probe, world)) out.grounded = true;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Raycasting — hitscan weapons and enemy line-of-sight
// ---------------------------------------------------------------------------

/** Ray vs OBB. Returns distance along the ray, or -1. */
export function rayVsBox(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  c: Collider, maxDist: number,
): number {
  const o = toLocal(c, ox, oz);
  const d = c.yawed
    ? { lx: dx * c.cos + dz * c.sin, lz: -dx * c.sin + dz * c.cos }
    : { lx: dx, lz: dz };

  let tmin = 0, tmax = maxDist;

  // Slab test, one axis at a time.
  const slab = (org: number, dir: number, h: number): boolean => {
    if (Math.abs(dir) < 1e-9) return org >= -h && org <= h;
    const inv = 1 / dir;
    let t1 = (-h - org) * inv;
    let t2 = (h - org) * inv;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    return tmax >= tmin;
  };

  if (!slab(o.lx, d.lx, c.hx)) return -1;
  if (!slab(oy - c.cy, dy, c.hy)) return -1;
  if (!slab(o.lz, d.lz, c.hz)) return -1;
  return tmin;
}

/** Ray vs sphere. Returns distance along the ray, or -1. */
export function rayVsSphere(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  sx: number, sy: number, sz: number, r: number, maxDist: number,
): number {
  const mx = ox - sx, my = oy - sy, mz = oz - sz;
  const b = mx * dx + my * dy + mz * dz;
  const cc = mx * mx + my * my + mz * mz - r * r;
  if (cc > 0 && b > 0) return -1;
  const disc = b * b - cc;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  const tt = t < 0 ? 0 : t;
  return tt <= maxDist ? tt : -1;
}

/**
 * Ray vs vertical capsule. Solves the infinite-cylinder case, then falls back to
 * the end caps — the caps matter more than they look, because a generous body
 * capsule is most of the aim forgiveness budget.
 */
export function rayVsCapsule(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  cx: number, baseY: number, cz: number, r: number, height: number, maxDist: number,
): number {
  const topY = baseY + height - r;
  const botY = baseY + r;

  const px = ox - cx, pz = oz - cz;
  const a = dx * dx + dz * dz;
  let best = -1;

  if (a > 1e-9) {
    const b = 2 * (px * dx + pz * dz);
    const cc = px * px + pz * pz - r * r;
    const disc = b * b - 4 * a * cc;
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      for (const t of [(-b - sq) / (2 * a), (-b + sq) / (2 * a)]) {
        if (t < 0 || t > maxDist) continue;
        const hy = oy + dy * t;
        if (hy >= botY && hy <= topY) { best = best < 0 ? t : Math.min(best, t); break; }
      }
    }
  }

  for (const capY of [botY, topY]) {
    const t = rayVsSphere(ox, oy, oz, dx, dy, dz, cx, capY, cz, r, maxDist);
    if (t >= 0 && (best < 0 || t < best)) best = t;
  }
  return best;
}

/** First world hit along a ray, or `maxDist` if the ray reaches clear air. */
export function raycastWorld(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  world: readonly Collider[], maxDist: number,
): number {
  let best = maxDist;
  for (const c of world) {
    const t = rayVsBox(ox, oy, oz, dx, dy, dz, c, best);
    if (t >= 0 && t < best) best = t;
  }
  return best;
}
