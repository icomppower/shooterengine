/**
 * Muzzle flash, tracers, impact sparks, blood, and bullet decals.
 *
 * Every effect is drawn from a fixed pool allocated at construction. Nothing
 * here allocates during gameplay: a shotgun firing eight pellets into a swarm
 * would otherwise create dozens of objects per trigger pull, and the resulting
 * GC pauses show up in the p99 frame time as exactly the kind of hitch the perf
 * gate is meant to catch.
 *
 * When a pool is exhausted the oldest entry is recycled. Effects are decoration;
 * dropping one is always better than a stall.
 */

import * as THREE from 'three';
import type { LightingDecl } from '../types.js';
import type { SimEvent } from '../sim/world.js';

const TRACER_POOL = 48;
const PARTICLE_POOL = 320;
const DECAL_POOL = 96;

interface Tracer {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
}

interface Particle {
  life: number;
  maxLife: number;
  vx: number; vy: number; vz: number;
  gravity: number;
  size: number;
}

export class Fx {
  readonly group = new THREE.Group();

  private tracers: Tracer[] = [];
  private tracerNext = 0;

  private particleMesh: THREE.InstancedMesh;
  private particles: Particle[] = [];
  private particleNext = 0;
  private readonly pPos: Float32Array;
  private readonly pColor: THREE.InstancedBufferAttribute;

  private decals: THREE.Mesh[] = [];
  private decalNext = 0;

  private muzzleLight: THREE.PointLight;
  private muzzleTimer = 0;
  private muzzleFlash: THREE.Mesh;
  private readonly muzzleBaseIntensity: number;

  private readonly dummy = new THREE.Object3D();
  private readonly color = new THREE.Color();

  constructor(lighting: LightingDecl) {
    this.group.name = 'fx';

    // --- Tracers ---
    // Thin stretched boxes rather than lines: LineBasicMaterial ignores
    // linewidth on every platform that matters, so a "1px" tracer is invisible.
    const tracerGeo = new THREE.BoxGeometry(0.018, 0.018, 1);
    tracerGeo.translate(0, 0, -0.5);
    const tracerMat = new THREE.MeshBasicMaterial({
      color: 0xffe6a8, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    for (let i = 0; i < TRACER_POOL; i++) {
      const m = new THREE.Mesh(tracerGeo, tracerMat);
      m.visible = false;
      m.frustumCulled = false;
      this.group.add(m);
      this.tracers.push({ mesh: m, life: 0, maxLife: 0.05 });
    }

    // --- Particles ---
    const pGeo = new THREE.PlaneGeometry(1, 1);
    const pMat = new THREE.MeshBasicMaterial({
      transparent: true, opacity: 1, depthWrite: false,
      blending: THREE.NormalBlending, side: THREE.DoubleSide,
    });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, PARTICLE_POOL);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    this.particleMesh.count = PARTICLE_POOL;
    this.pColor = new THREE.InstancedBufferAttribute(new Float32Array(PARTICLE_POOL * 3), 3);
    this.particleMesh.instanceColor = this.pColor;
    this.pPos = new Float32Array(PARTICLE_POOL * 3);
    for (let i = 0; i < PARTICLE_POOL; i++) {
      this.particles.push({ life: 0, maxLife: 1, vx: 0, vy: 0, vz: 0, gravity: 0, size: 0 });
    }
    this.group.add(this.particleMesh);

    // --- Decals ---
    const dGeo = new THREE.PlaneGeometry(1, 1);
    const dMat = new THREE.MeshBasicMaterial({
      color: 0x14100c, transparent: true, opacity: 0.85,
      depthWrite: false,
      // Without a polygon offset the decal z-fights the wall it is pasted on,
      // which flickers violently as the player moves.
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    for (let i = 0; i < DECAL_POOL; i++) {
      const m = new THREE.Mesh(dGeo, dMat);
      m.visible = false;
      this.group.add(m);
      this.decals.push(m);
    }

    // --- Muzzle flash ---
    const ml = lighting.muzzleLight;
    this.muzzleBaseIntensity = ml?.intensity ?? 9;
    this.muzzleLight = new THREE.PointLight(
      new THREE.Color(ml?.color ?? '#ffd9a0'),
      0,
      ml?.distance ?? 14,
      2,
    );
    this.group.add(this.muzzleLight);

    const flashGeo = new THREE.PlaneGeometry(0.5, 0.5);
    const flashMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(ml?.color ?? '#ffd9a0'),
      transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.muzzleFlash = new THREE.Mesh(flashGeo, flashMat);
    this.muzzleFlash.visible = false;
    this.muzzleFlash.frustumCulled = false;
    this.group.add(this.muzzleFlash);
  }

  handleEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      switch (ev.t) {
        case 'shot': {
          this.muzzleTimer = 0.055;
          this.muzzleLight.position.set(ev.from.x, ev.from.y, ev.from.z);
          this.muzzleFlash.position.set(
            ev.from.x + ev.dir.x * 0.55,
            ev.from.y + ev.dir.y * 0.55,
            ev.from.z + ev.dir.z * 0.55,
          );
          this.muzzleFlash.visible = true;
          break;
        }

        case 'impact': {
          const isFlesh = ev.surface === 'enemy';
          this.spawnTracerTo(ev.at.x, ev.at.y, ev.at.z);
          this.burst(
            ev.at, ev.nx, ev.ny, ev.nz,
            isFlesh ? 7 : 5,
            isFlesh ? 0x6d1414 : 0xa8a096,
            isFlesh ? 0.055 : 0.035,
          );
          if (!isFlesh) this.spawnDecal(ev.at.x, ev.at.y, ev.at.z, ev.nx, ev.ny, ev.nz);
          break;
        }

        case 'kill': {
          this.burst(ev.at, 0, 1, 0, 16, 0x5c1010, 0.09);
          break;
        }
      }
    }
  }

  /** Tracer origin is set from the viewmodel muzzle each frame, not the eye —
   *  a tracer emerging from the centre of the screen looks like a laser sight. */
  private muzzleWorld = new THREE.Vector3();

  setMuzzleOrigin(x: number, y: number, z: number): void {
    this.muzzleWorld.set(x, y, z);
  }

  private spawnTracerTo(x: number, y: number, z: number): void {
    const t = this.tracers[this.tracerNext];
    this.tracerNext = (this.tracerNext + 1) % TRACER_POOL;

    const dx = x - this.muzzleWorld.x;
    const dy = y - this.muzzleWorld.y;
    const dz = z - this.muzzleWorld.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 0.2) return;

    t.mesh.position.copy(this.muzzleWorld);
    t.mesh.lookAt(x, y, z);
    t.mesh.scale.set(1, 1, len);
    t.mesh.visible = true;
    t.life = t.maxLife;
  }

  private spawnDecal(x: number, y: number, z: number, nx: number, ny: number, nz: number): void {
    const d = this.decals[this.decalNext];
    this.decalNext = (this.decalNext + 1) % DECAL_POOL;

    // Lift off the surface along its normal; polygon offset alone is not enough
    // on a merged level mesh with a large depth range.
    d.position.set(x + nx * 0.012, y + ny * 0.012, z + nz * 0.012);
    d.lookAt(x + nx, y + ny, z + nz);
    const s = 0.09 + Math.random() * 0.05;
    d.scale.set(s, s, s);
    d.rotation.z = Math.random() * Math.PI;
    d.visible = true;
  }

  private burst(
    at: { x: number; y: number; z: number },
    nx: number, ny: number, nz: number,
    count: number, hex: number, size: number,
  ): void {
    this.color.setHex(hex);

    for (let i = 0; i < count; i++) {
      const idx = this.particleNext;
      this.particleNext = (this.particleNext + 1) % PARTICLE_POOL;
      const p = this.particles[idx];

      // Bias the spray along the surface normal, with a wide random cone.
      const sx = (Math.random() - 0.5) * 2;
      const sy = (Math.random() - 0.5) * 2;
      const sz = (Math.random() - 0.5) * 2;
      const speed = 1.5 + Math.random() * 3.5;

      p.vx = (nx * 1.6 + sx) * speed;
      p.vy = (ny * 1.6 + sy) * speed + 1.2;
      p.vz = (nz * 1.6 + sz) * speed;
      p.gravity = 14;
      p.maxLife = 0.28 + Math.random() * 0.4;
      p.life = p.maxLife;
      p.size = size * (0.6 + Math.random() * 0.8);

      this.pPos[idx * 3] = at.x;
      this.pPos[idx * 3 + 1] = at.y;
      this.pPos[idx * 3 + 2] = at.z;
      this.pColor.setXYZ(idx, this.color.r, this.color.g, this.color.b);
    }
  }

  update(dt: number, camera: THREE.Camera): void {
    // --- Muzzle ---
    if (this.muzzleTimer > 0) {
      this.muzzleTimer -= dt;
      const k = Math.max(0, this.muzzleTimer / 0.055);
      this.muzzleLight.intensity = this.muzzleBaseIntensity * k;
      const fm = this.muzzleFlash.material as THREE.MeshBasicMaterial;
      fm.opacity = k;
      this.muzzleFlash.scale.setScalar(0.7 + (1 - k) * 0.9);
      this.muzzleFlash.quaternion.copy(camera.quaternion);
      this.muzzleFlash.rotateZ(this.muzzleTimer * 90);
      if (this.muzzleTimer <= 0) {
        this.muzzleLight.intensity = 0;
        this.muzzleFlash.visible = false;
      }
    }

    // --- Tracers ---
    for (const t of this.tracers) {
      if (t.life <= 0) continue;
      t.life -= dt;
      const k = Math.max(0, t.life / t.maxLife);
      (t.mesh.material as THREE.MeshBasicMaterial).opacity = k * 0.85;
      if (t.life <= 0) t.mesh.visible = false;
    }

    // --- Particles ---
    let anyAlive = false;
    for (let i = 0; i < PARTICLE_POOL; i++) {
      const p = this.particles[i];
      if (p.life <= 0) {
        // Park dead instances at zero scale rather than shrinking the draw
        // count — the pool is a ring buffer, so live entries are not contiguous.
        this.dummy.scale.setScalar(0);
        this.dummy.position.set(0, -9999, 0);
        this.dummy.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }

      anyAlive = true;
      p.life -= dt;
      p.vy -= p.gravity * dt;

      const b = i * 3;
      this.pPos[b] += p.vx * dt;
      this.pPos[b + 1] += p.vy * dt;
      this.pPos[b + 2] += p.vz * dt;

      const k = Math.max(0, p.life / p.maxLife);
      this.dummy.position.set(this.pPos[b], this.pPos[b + 1], this.pPos[b + 2]);
      this.dummy.quaternion.copy(camera.quaternion);
      this.dummy.scale.setScalar(p.size * (0.4 + k * 0.6));
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
    }

    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (anyAlive) this.pColor.needsUpdate = true;
    this.particleMesh.visible = anyAlive;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh || o instanceof THREE.InstancedMesh) {
        o.geometry.dispose();
        const m = o.material;
        if (Array.isArray(m)) m.forEach((x) => x.dispose());
        else m.dispose();
      }
    });
    this.group.clear();
  }
}
