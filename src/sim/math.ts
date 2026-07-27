/** Plain mutable 3-vector. The sim never imports three.js — this is why. */
export interface V3 {
  x: number;
  y: number;
  z: number;
}

export const v3 = (x = 0, y = 0, z = 0): V3 => ({ x, y, z });
export const copy = (a: V3): V3 => ({ x: a.x, y: a.y, z: a.z });
export const set = (o: V3, x: number, y: number, z: number): V3 => { o.x = x; o.y = y; o.z = z; return o; };
export const addTo = (o: V3, a: V3): V3 => { o.x += a.x; o.y += a.y; o.z += a.z; return o; };
export const scaleTo = (o: V3, s: number): V3 => { o.x *= s; o.y *= s; o.z *= s; return o; };

export const len = (a: V3): number => Math.hypot(a.x, a.y, a.z);
export const dist = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** Horizontal distance. Used everywhere enemies are concerned — they never fly. */
export const dist2 = (a: V3, b: V3): number => Math.hypot(a.x - b.x, a.z - b.z);
export const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;

export function normalize(a: V3): V3 {
  const l = Math.hypot(a.x, a.y, a.z);
  if (l < 1e-9) return v3(0, 0, 0);
  return { x: a.x / l, y: a.y / l, z: a.z / l };
}

export const clamp = (x: number, lo: number, hi: number): number => (x < lo ? lo : x > hi ? hi : x);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const DEG = Math.PI / 180;

/** Frame-rate-independent exponential approach. `rate` is the fraction closed per second. */
export const damp = (a: number, b: number, rate: number, dt: number): number =>
  b + (a - b) * Math.exp(-rate * dt);

/** Yaw/pitch (radians) to a unit forward vector. Matches three.js camera convention:
 *  yaw 0 looks down -Z, and pitch is positive looking up. */
export function forwardFrom(yaw: number, pitch: number): V3 {
  const cp = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cp, y: Math.sin(pitch), z: -Math.cos(yaw) * cp };
}
