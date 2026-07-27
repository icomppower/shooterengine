/**
 * Builds the static level mesh from declared geometry.
 *
 * Every box sharing a material is merged into one BufferGeometry. A 300-box
 * arena drawn as 300 meshes is 300 draw calls before a single enemy exists,
 * which spends the entire 60fps budget on nothing. Merged, it is one call per
 * material — typically six or seven for a whole map.
 *
 * The cost of merging is that the level cannot be moved or culled per-object.
 * For a single-arena wave-survival game that is not a cost at all.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BoxDecl, GameData } from '../types.js';
import type { MaterialLibrary } from './materials.js';

interface Placed {
  box: BoxDecl;
  /** World-space centre after prop instancing. */
  x: number; y: number; z: number;
  yaw: number;
  scale: number;
}

/** Flatten geometry declarations — including prop prototypes — into world boxes. */
function flatten(data: GameData): Placed[] {
  const out: Placed[] = [];
  const protos = data.environment.propProtos ?? {};

  for (const g of data.environment.geometry) {
    if (g.kind === 'box') {
      out.push({ box: g, x: g.at[0], y: g.at[1], z: g.at[2], yaw: g.yaw ?? 0, scale: 1 });
      continue;
    }

    const proto = protos[g.proto];
    if (!proto) {
      console.warn(`shooterengine: unknown prop proto '${g.proto}'`);
      continue;
    }

    const s = g.scale ?? 1;
    const yawDeg = g.yaw ?? 0;
    const yaw = (yawDeg * Math.PI) / 180;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);

    for (const part of proto.parts) {
      const px = part.at[0] * s, py = part.at[1] * s, pz = part.at[2] * s;
      out.push({
        box: part,
        x: g.at[0] + px * cy - pz * sy,
        y: g.at[1] + py,
        z: g.at[2] + px * sy + pz * cy,
        yaw: yawDeg + (part.yaw ?? 0),
        scale: s,
      });
    }
  }

  return out;
}

export interface LevelMesh {
  group: THREE.Group;
  /** Triangle count, surfaced so the perf gate can attribute a regression. */
  triangles: number;
  dispose(): void;
}

export function buildLevel(data: GameData, mats: MaterialLibrary): LevelMesh {
  const group = new THREE.Group();
  group.name = 'level';

  const byMaterial = new Map<string, THREE.BufferGeometry[]>();
  const placed = flatten(data);
  const matrix = new THREE.Matrix4();
  const euler = new THREE.Euler();
  const quat = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3(1, 1, 1);

  let seed = 1;

  for (const p of placed) {
    const size = p.box.size;
    const geo = new THREE.BoxGeometry(
      Math.abs(size[0]) * p.scale,
      Math.abs(size[1]) * p.scale,
      Math.abs(size[2]) * p.scale,
    );

    const decl = data.environment.materials[p.box.material];
    if (decl?.grain) mats.applyGrain(geo, decl.grain, seed++);

    // Scale UVs by world size so a 20m wall and a 1m crate share a texture
    // without the crate's pattern being stretched twenty times over.
    scaleUvsToWorld(geo, size, p.scale, decl?.textureScale ?? 2);

    euler.set(0, (p.yaw * Math.PI) / 180, 0);
    quat.setFromEuler(euler);
    pos.set(p.x, p.y, p.z);
    matrix.compose(pos, quat, scl);
    geo.applyMatrix4(matrix);

    const list = byMaterial.get(p.box.material) ?? [];
    list.push(geo);
    byMaterial.set(p.box.material, list);
  }

  let triangles = 0;
  const disposables: THREE.BufferGeometry[] = [];

  for (const [matName, geos] of byMaterial) {
    const merged = mergeGeometries(geos, false);
    for (const g of geos) g.dispose();
    if (!merged) continue;

    merged.computeBoundingSphere();
    const mesh = new THREE.Mesh(merged, mats.get(matName));
    mesh.name = `level:${matName}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    // The level never moves; skipping the per-frame matrix update is free.
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();

    group.add(mesh);
    disposables.push(merged);
    triangles += (merged.index ? merged.index.count : merged.attributes.position.count) / 3;
  }

  return {
    group,
    triangles,
    dispose() {
      for (const g of disposables) g.dispose();
      group.clear();
    },
  };
}

/**
 * Rewrite box UVs so texel density is constant across the whole level.
 *
 * BoxGeometry gives every face 0..1 UVs regardless of face size, so without
 * this a floor and a crate get wildly different texel densities and the level
 * reads as a collage. Each face is remapped to its own world dimensions.
 */
function scaleUvsToWorld(
  geo: THREE.BufferGeometry,
  size: readonly [number, number, number],
  scale: number,
  metresPerRepeat: number,
): void {
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  const sx = Math.abs(size[0]) * scale;
  const sy = Math.abs(size[1]) * scale;
  const sz = Math.abs(size[2]) * scale;

  // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z — four verts each.
  const faceDims: Array<[number, number]> = [
    [sz, sy], [sz, sy],
    [sx, sz], [sx, sz],
    [sx, sy], [sx, sy],
  ];

  for (let f = 0; f < 6; f++) {
    const [w, h] = faceDims[f];
    const ru = w / metresPerRepeat;
    const rv = h / metresPerRepeat;
    for (let i = 0; i < 4; i++) {
      const idx = f * 4 + i;
      uv.setXY(idx, uv.getX(idx) * ru, uv.getY(idx) * rv);
    }
  }
  uv.needsUpdate = true;
}

/** Ground plane and sky dome sized to the declared bounds. */
export function buildBackdrop(data: GameData, mats: MaterialLibrary): THREE.Group {
  const g = new THREE.Group();
  g.name = 'backdrop';

  const b = data.environment.bounds;
  const w = (b.max[0] - b.min[0]) * 3;
  const d = (b.max[2] - b.min[2]) * 3;

  // A large ground plane under everything, so a gap in the declared floor shows
  // as a seam rather than as a hole into the skybox.
  const floorMat = data.environment.materials['ground'] ? 'ground' : Object.keys(data.environment.materials)[0];
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mats.get(floorMat));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set((b.min[0] + b.max[0]) / 2, b.min[1] - 0.02, (b.min[2] + b.max[2]) / 2);
  floor.receiveShadow = true;
  floor.matrixAutoUpdate = false;
  floor.updateMatrix();
  g.add(floor);

  return g;
}
