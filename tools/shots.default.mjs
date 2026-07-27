/**
 * Built-in shot list, used when `capture.mjs` is run without `--shots`.
 * Exercises the engine's own smoke-test game (games/dev) so `npm run capture`
 * works out of the box with no game-repo-specific configuration.
 *
 * A real consuming game should pass its own list via `--shots <file.mjs>`,
 * a module exporting a default array of the same shape:
 *   { name, seed?, advanceSeconds?, spawn?: {type,count,radius?}, camera?: {x,y,z,yawDeg?,pitchDeg?} }
 */
export default [
  {
    name: 'spawn-empty-arena',
    seed: 1,
    advanceSeconds: 0.25,
    camera: { x: 0, y: 1.8, z: 10, yawDeg: 0, pitchDeg: -5 },
  },
  {
    name: 'crowd-ring',
    seed: 1,
    spawn: { type: 'runner', count: 6, radius: 6 },
    advanceSeconds: 0.1,
    camera: { x: 0, y: 2.0, z: 9, yawDeg: 0, pitchDeg: -12 },
  },
  {
    name: 'settled-2s',
    seed: 7,
    advanceSeconds: 2.0,
    camera: { x: 3, y: 1.7, z: 3, yawDeg: 135, pitchDeg: 0 },
  },
];
