/**
 * The render pipeline: lighting, fog, tonemapping, camera, and compositing.
 *
 * These are ONE system with ONE owner and they are never split across parallel
 * edits. In the reference project this exact set was fanned out by directory and
 * frame-ruining defects went 60 -> 47 -> 66; a single sequential owner took them
 * to 26. Exposure, fog colour, sun intensity, and the tonemap curve are mutually
 * dependent — changing any one of them in isolation is how a scene ends up
 * simultaneously blown out and muddy.
 *
 * The target is flat, bright, near-baked CS 1.6 lighting. Deliberately absent:
 * bloom, SSAO, screen-space reflections, and any PBR specular response. Every
 * one of them fights the stylised bar the project chose in order to be
 * achievable, and the reference project's worst regression came from chasing
 * exactly that kind of realism.
 */

import * as THREE from 'three';
import type { GameData } from '../types.js';
import type { SimState } from '../sim/world.js';
import { MaterialLibrary } from './materials.js';
import { buildLevel, buildBackdrop, type LevelMesh } from './geometry.js';
import { EnemyView } from './enemyview.js';
import { Viewmodel } from './viewmodel.js';
import { Fx } from './fx.js';
import { forwardFrom } from '../sim/math.js';

const TONEMAP: Record<string, THREE.ToneMapping> = {
  linear: THREE.LinearToneMapping,
  aces: THREE.ACESFilmicToneMapping,
  reinhard: THREE.ReinhardToneMapping,
};

export class Renderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly mats: MaterialLibrary;
  private readonly level: LevelMesh;
  private readonly enemyView: EnemyView;
  private readonly viewmodel: Viewmodel;
  private readonly fx: Fx;
  private readonly sun: THREE.DirectionalLight;
  private readonly projectiles: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();

  private readonly canvas: HTMLCanvasElement;
  private lastW = 0;
  private lastH = 0;

  constructor(data: GameData, canvas: HTMLCanvasElement, pixelRatio?: number) {
    this.canvas = canvas;
    const L = data.environment.lighting;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      // The viewmodel pass composites over the world pass, so the buffer must
      // survive between them.
      preserveDrawingBuffer: false,
      stencil: false,
    });
    this.renderer.setPixelRatio(Math.min(pixelRatio ?? window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = TONEMAP[L.tonemap ?? 'linear'] ?? THREE.LinearToneMapping;
    this.renderer.toneMappingExposure = L.exposure;
    // autoClear off: the viewmodel pass clears depth only and must not wipe
    // the world colour underneath it.
    this.renderer.autoClear = false;

    if (L.shadows !== false) {
      this.renderer.shadowMap.enabled = true;
      // PCFSoft, not VSM: soft-but-cheap suits a single directional light, and
      // VSM's light bleed is very visible against flat untextured walls.
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    }

    // --- Scene, sky, fog ---
    this.scene.background = new THREE.Color(L.skyColor);
    if (L.fogDensity > 0) {
      // FogExp2, not linear fog. Distance fog on a swarm is doing real work
      // here — it is what hides fidelity gaps on crowds at range — and the
      // exponential falloff reads far more naturally at arena scale.
      this.scene.fog = new THREE.FogExp2(new THREE.Color(L.fogColor), L.fogDensity);
    }

    this.camera = new THREE.PerspectiveCamera(data.player.fovDeg, 1, 0.06, 400);

    // --- Lights ---
    this.scene.add(new THREE.AmbientLight(new THREE.Color(L.ambient), L.ambientIntensity));

    if (L.hemiIntensity) {
      this.scene.add(new THREE.HemisphereLight(
        new THREE.Color(L.hemiSky ?? L.skyColor),
        new THREE.Color(L.hemiGround ?? L.fogColor),
        L.hemiIntensity,
      ));
    }

    this.sun = new THREE.DirectionalLight(new THREE.Color(L.sun), L.sunIntensity);
    const d = L.sunDir;
    const dl = Math.hypot(d[0], d[1], d[2]) || 1;
    // Place the light far along the reversed direction; a DirectionalLight's
    // position is only meaningful relative to its target.
    this.sun.position.set((-d[0] / dl) * 60, (-d[1] / dl) * 60, (-d[2] / dl) * 60);
    this.sun.target.position.set(0, 0, 0);
    this.scene.add(this.sun.target);

    if (L.shadows !== false) {
      this.sun.castShadow = true;
      const size = L.shadowMapSize ?? 2048;
      this.sun.shadow.mapSize.set(size, size);
      const b = data.environment.bounds;
      const extent = Math.max(b.max[0] - b.min[0], b.max[2] - b.min[2]) * 0.62;
      const cam = this.sun.shadow.camera;
      cam.left = -extent; cam.right = extent;
      cam.top = extent; cam.bottom = -extent;
      cam.near = 1; cam.far = 200;
      cam.updateProjectionMatrix();
      // Bias tuned against the merged level mesh: too little and flat floors
      // shadow-acne into stripes, too much and enemies detach from their shadows.
      this.sun.shadow.bias = -0.0006;
      this.sun.shadow.normalBias = 0.02;
    }
    this.scene.add(this.sun);

    // --- Content ---
    this.mats = new MaterialLibrary(data.environment.materials);
    this.level = buildLevel(data, this.mats);
    this.scene.add(this.level.group);
    this.scene.add(buildBackdrop(data, this.mats));

    this.enemyView = new EnemyView(data, this.mats);
    this.scene.add(this.enemyView.object);

    this.fx = new Fx(L);
    this.scene.add(this.fx.group);

    this.viewmodel = new Viewmodel(this.mats, data.player.fovDeg);
    this.viewmodel.setWeapon(data.player.startWeapon, data.weapons[data.player.startWeapon]);

    // Projectiles: one instanced sphere pool, since only the lobber uses them.
    this.projectiles = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: 0x86a24a, emissive: 0x203010 }),
      32,
    );
    this.projectiles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.projectiles.frustumCulled = false;
    this.projectiles.count = 0;
    this.scene.add(this.projectiles);

    this.resize();
    this.mats.prewarm(this.renderer, this.scene, this.camera);
  }

  get triangles(): number {
    return this.level.triangles;
  }

  resize(): void {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (w === this.lastW && h === this.lastH) return;

    this.lastW = w;
    this.lastH = h;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewmodel.resize(w / h);
  }

  /**
   * Place the camera. `alpha` is the fixed-timestep interpolation factor; the
   * sim runs at 120Hz and the display does not, so without interpolation the
   * view judders on any frame rate that is not an exact multiple.
   */
  private placeCamera(s: SimState, dt: number): void {
    const p = s.player;
    const bob = p.bobPhase;

    // Camera bob is a fraction of the viewmodel's. A head that moves as much as
    // the gun is nauseating within about a minute.
    const bobY = Math.abs(Math.sin(bob)) * 0.022;
    const bobX = Math.cos(bob) * 0.014;

    const sinY = Math.sin(p.yaw), cosY = Math.cos(p.yaw);
    this.camera.position.set(
      p.cap.x + cosY * bobX,
      p.cap.y + p.eyeHeight + bobY,
      p.cap.z - sinY * bobX,
    );

    const f = forwardFrom(p.yaw, p.pitch);
    this.camera.lookAt(
      this.camera.position.x + f.x,
      this.camera.position.y + f.y,
      this.camera.position.z + f.z,
    );

    // Roll into the strafe direction, very slightly. Free movement feedback.
    const strafe = (p.vel.x * cosY - p.vel.z * sinY) / Math.max(1, s.data.player.moveSpeed);
    this.camera.rotation.z += -strafe * 0.018;

    // Shadow camera follows the player so a large arena keeps full shadow
    // resolution near the action instead of spreading it over empty ground.
    this.sun.target.position.set(p.cap.x, 0, p.cap.z);
    this.sun.position.set(
      p.cap.x + this.sun.position.x - this.sun.target.position.x,
      this.sun.position.y,
      p.cap.z + this.sun.position.z - this.sun.target.position.z,
    );
    this.sun.target.updateMatrixWorld();

    void dt;
  }

  render(s: SimState, dt: number): void {
    this.resize();
    this.placeCamera(s, dt);

    this.enemyView.update(s.enemies);
    this.viewmodel.update(s, dt);

    // Tracers must originate at the gun, not the eye. Approximate the muzzle by
    // pushing forward and down-right from the camera in its own frame.
    const f = forwardFrom(s.player.yaw, s.player.pitch);
    const rightX = Math.cos(s.player.yaw), rightZ = -Math.sin(s.player.yaw);
    this.fx.setMuzzleOrigin(
      this.camera.position.x + f.x * 0.7 + rightX * 0.18,
      this.camera.position.y + f.y * 0.7 - 0.14,
      this.camera.position.z + f.z * 0.7 + rightZ * 0.18,
    );

    this.fx.handleEvents(s.events);
    this.fx.update(dt, this.camera);

    // Projectiles
    let pc = 0;
    for (const pr of s.projectiles) {
      if (!pr.alive || pc >= 32) continue;
      this.dummy.position.set(pr.pos.x, pr.pos.y, pr.pos.z);
      this.dummy.scale.setScalar(pr.radius);
      this.dummy.rotation.set(s.time * 3, s.time * 2, 0);
      this.dummy.updateMatrix();
      this.projectiles.setMatrixAt(pc++, this.dummy.matrix);
    }
    this.projectiles.count = pc;
    this.projectiles.instanceMatrix.needsUpdate = true;

    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.viewmodel.render(this.renderer);
  }

  setWeapon(key: string, data: GameData): void {
    this.viewmodel.setWeapon(key, data.weapons[key]);
  }

  dispose(): void {
    this.level.dispose();
    this.enemyView.dispose();
    this.viewmodel.dispose();
    this.fx.dispose();
    this.mats.dispose();
    this.projectiles.geometry.dispose();
    (this.projectiles.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
