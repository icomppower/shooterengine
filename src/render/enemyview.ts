/**
 * Enemy rendering and gait animation.
 *
 * Everything is InstancedMesh, one instance buffer per (enemy type, body part).
 * A 60-strong swarm of six-part zombies is 360 objects; drawn individually that
 * is 360 draw calls and the frame budget is gone before the level is drawn.
 * Instanced, it is six calls per archetype no matter how large the swarm gets.
 *
 * The animation is procedural box-shoving, not skinning. That is a deliberate
 * match to the subject: stiff and jerky is the target look for a zombie, so the
 * cheapest possible approach is also the correct one.
 */

import * as THREE from 'three';
import type { EnemyDecl, GameData } from '../types.js';
import type { EnemyState } from '../sim/world.js';
import type { MaterialLibrary } from './materials.js';

type Bone = 'torso' | 'head' | 'armL' | 'armR' | 'legL' | 'legR';

interface PartSlot {
  mesh: THREE.InstancedMesh;
  local: THREE.Vector3;
  bone: Bone;
  size: THREE.Vector3;
}

interface TypeSlot {
  decl: EnemyDecl;
  parts: PartSlot[];
  /** Per-instance tint, so a crowd is not one flat colour. */
  colorAttr: THREE.InstancedBufferAttribute[];
}

const MAX_PER_TYPE = 96;

/** Bone transform for one part at a given gait phase. */
function boneTransform(
  bone: Bone,
  gait: EnemyDecl['appearance']['gait'],
  phase: number,
  stagger: number,
  out: { ox: number; oy: number; oz: number; pitch: number; roll: number },
): void {
  const s = Math.sin(phase);
  const c = Math.cos(phase);

  out.ox = 0; out.oy = 0; out.oz = 0; out.pitch = 0; out.roll = 0;

  switch (gait) {
    case 'shamble':
      // Heavy, lopsided, and dragging. The asymmetry between legL and legR is
      // the whole reason this reads as a shamble rather than a walk.
      if (bone === 'torso') { out.oy = Math.abs(s) * 0.05; out.roll = s * 0.09; }
      else if (bone === 'head') { out.oy = Math.abs(s) * 0.05; out.pitch = 0.22 + c * 0.05; out.roll = s * 0.13; }
      else if (bone === 'armL') { out.pitch = -1.05 + s * 0.12; out.roll = 0.12; }
      else if (bone === 'armR') { out.pitch = -0.95 - s * 0.1; out.roll = -0.16; }
      else if (bone === 'legL') { out.pitch = s * 0.55; out.oz = s * 0.11; }
      else if (bone === 'legR') { out.pitch = -s * 0.3; out.oz = -s * 0.06; }
      break;

    case 'sprint':
      if (bone === 'torso') { out.oy = Math.abs(s) * 0.09; out.pitch = 0.26; }
      else if (bone === 'head') { out.oy = Math.abs(s) * 0.09; out.pitch = -0.12; }
      else if (bone === 'armL') { out.pitch = s * 1.5; }
      else if (bone === 'armR') { out.pitch = -s * 1.5; }
      else if (bone === 'legL') { out.pitch = -s * 1.15; out.oz = -s * 0.2; }
      else if (bone === 'legR') { out.pitch = s * 1.15; out.oz = s * 0.2; }
      break;

    case 'lurch': {
      // Deliberately non-sinusoidal: squaring the wave holds the pose and then
      // snaps, which is what makes motion look broken rather than smooth.
      const j = Math.sign(s) * Math.pow(Math.abs(s), 0.35);
      if (bone === 'torso') { out.roll = j * 0.2; out.oy = Math.abs(j) * 0.07; }
      else if (bone === 'head') { out.roll = j * 0.3; out.pitch = 0.3; out.oy = Math.abs(j) * 0.07; }
      else if (bone === 'armL') { out.pitch = -0.7 + j * 0.5; }
      else if (bone === 'armR') { out.pitch = -0.7 - j * 0.5; }
      else if (bone === 'legL') { out.pitch = j * 0.7; }
      else if (bone === 'legR') { out.pitch = -j * 0.7; }
      break;
    }
  }

  // Being shot throws the whole body back briefly. Cheap, but it is the only
  // hit feedback on the enemy itself and its absence reads as bullets not landing.
  if (stagger > 0) {
    const k = stagger * 5;
    out.pitch += k * 0.3;
    out.oz -= k * 0.12;
  }
}

export class EnemyView {
  private readonly types = new Map<string, TypeSlot>();
  private readonly group = new THREE.Group();
  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();
  private readonly xf = { ox: 0, oy: 0, oz: 0, pitch: 0, roll: 0 };

  constructor(data: GameData, mats: MaterialLibrary) {
    this.group.name = 'enemies';

    for (const [key, decl] of Object.entries(data.enemies)) {
      const parts: PartSlot[] = [];
      const colorAttr: THREE.InstancedBufferAttribute[] = [];

      for (const p of decl.appearance.parts) {
        const geo = new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2]);
        const mat = mats.get(p.material).clone();
        // Per-instance colour needs the material to opt in.
        mat.vertexColors = false;

        const mesh = new THREE.InstancedMesh(geo, mat, MAX_PER_TYPE);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        mesh.count = 0;
        mesh.castShadow = true;
        mesh.receiveShadow = false;
        // Instances are repositioned every frame across the whole arena, so a
        // fitted bounding sphere would be wrong constantly. Disable culling
        // rather than recompute it — the swarm is almost always on screen anyway.
        mesh.frustumCulled = false;

        const colors = new Float32Array(MAX_PER_TYPE * 3).fill(1);
        const attr = new THREE.InstancedBufferAttribute(colors, 3);
        mesh.instanceColor = attr;

        parts.push({
          mesh,
          local: new THREE.Vector3(p.at[0], p.at[1], p.at[2]),
          bone: p.bone ?? 'torso',
          size: new THREE.Vector3(p.size[0], p.size[1], p.size[2]),
        });
        colorAttr.push(attr);
        this.group.add(mesh);
      }

      this.types.set(key, { decl, parts, colorAttr });
    }
  }

  get object(): THREE.Object3D {
    return this.group;
  }

  update(enemies: readonly EnemyState[]): void {
    // Bucket by type so each instance buffer is filled contiguously.
    const buckets = new Map<string, EnemyState[]>();
    for (const e of enemies) {
      const list = buckets.get(e.type);
      if (list) list.push(e);
      else buckets.set(e.type, [e]);
    }

    for (const [key, slot] of this.types) {
      const list = buckets.get(key) ?? [];
      const n = Math.min(list.length, MAX_PER_TYPE);

      for (let pi = 0; pi < slot.parts.length; pi++) {
        const part = slot.parts[pi];
        const colors = slot.colorAttr[pi];

        for (let i = 0; i < n; i++) {
          const e = list[i];
          boneTransform(part.bone, e.decl.appearance.gait, e.gaitPhase, Math.max(0, e.stagger), this.xf);

          const sc = e.scale;
          const lx = part.local.x * sc + this.xf.ox * sc;
          const ly = part.local.y * sc + this.xf.oy * sc;
          const lz = part.local.z * sc + this.xf.oz * sc;

          // Rotate the part offset into the enemy's facing before placing it.
          const cy = Math.cos(e.yaw), sy = Math.sin(e.yaw);
          this.dummy.position.set(
            e.cap.x + lx * cy + lz * sy,
            e.cap.y + ly,
            e.cap.z - lx * sy + lz * cy,
          );
          this.dummy.rotation.set(this.xf.pitch, e.yaw, this.xf.roll);
          this.dummy.scale.setScalar(sc);

          // Corpses sink and shrink over their fade rather than popping out.
          if (!e.alive) {
            const t = Math.max(0, e.dying / 1.2);
            this.dummy.position.y -= (1 - t) * 0.9;
            this.dummy.scale.setScalar(sc * (0.35 + t * 0.65));
            this.dummy.rotation.x += (1 - t) * 1.4;
          }

          this.dummy.updateMatrix();
          part.mesh.setMatrixAt(i, this.dummy.matrix);

          // Hue jitter plus a white flash for the stagger frames.
          const flash = Math.max(0, e.stagger) * 4;
          this.tmpColor.setHSL(
            (0.5 + e.hue) % 1,
            0,
            1,
          );
          const r = 1 + flash + e.hue * 0.35;
          const g = 1 + flash + e.hue * 0.15;
          const b = 1 + flash - e.hue * 0.2;
          colors.setXYZ(i, r, g, b);
        }

        part.mesh.count = n;
        part.mesh.instanceMatrix.needsUpdate = true;
        colors.needsUpdate = true;
      }
    }
  }

  dispose(): void {
    for (const slot of this.types.values()) {
      for (const p of slot.parts) {
        p.mesh.geometry.dispose();
        (p.mesh.material as THREE.Material).dispose();
      }
    }
    this.types.clear();
    this.group.clear();
  }
}
