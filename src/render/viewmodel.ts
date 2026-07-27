/**
 * First-person hands and weapon.
 *
 * Rendered in a SECOND pass with its own scene and camera, over a cleared depth
 * buffer. The alternative — parenting the model to the main camera — makes the
 * gun clip through walls whenever the player backs into cover, which in a
 * defend-a-space game is constantly. A separate pass cannot clip by construction.
 *
 * Hands are the one place the brief admits real fidelity exposure: everything
 * else is a zombie in fog, but the player's own hands sit at the centre of the
 * screen for the whole session. The mitigation is gloves — a glove is a simple
 * shape that is supposed to look like a simple shape.
 */

import * as THREE from 'three';
import type { WeaponDecl } from '../types.js';
import type { SimState } from '../sim/world.js';
import type { MaterialLibrary } from './materials.js';

export class Viewmodel {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private root = new THREE.Group();
  private current: string | null = null;
  private readonly mats: MaterialLibrary;

  /** Smoothed sway state — the model lags the camera, it does not track it. */
  private swayX = 0;
  private swayY = 0;
  private lastYaw = 0;
  private lastPitch = 0;
  private bobT = 0;

  constructor(mats: MaterialLibrary, fovDeg: number) {
    this.mats = mats;
    // A slightly narrower FOV than the world camera keeps the weapon from
    // fish-eyeing at the wide FOVs this genre uses.
    this.camera = new THREE.PerspectiveCamera(fovDeg * 0.82, 1, 0.01, 10);
    this.scene.add(this.root);

    // The viewmodel gets its own lights. It must read consistently regardless of
    // where the player stands, or the gun goes black every time they step into
    // shadow — which looks like a bug, not like lighting.
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(-0.6, 1.2, 0.8);
    this.scene.add(key);
    const fill = new THREE.AmbientLight(0xffffff, 0.75);
    this.scene.add(fill);
  }

  setWeapon(key: string, decl: WeaponDecl): void {
    if (this.current === key) return;
    this.current = key;

    this.scene.remove(this.root);
    this.root.clear();
    this.root = new THREE.Group();

    for (const part of decl.viewmodel.parts) {
      const geo = new THREE.BoxGeometry(part.size[0], part.size[1], part.size[2]);
      const mesh = new THREE.Mesh(geo, this.mats.get(part.material));
      mesh.position.set(part.at[0], part.at[1], part.at[2]);
      this.root.add(mesh);
    }

    const o = decl.viewmodel.offset;
    this.root.position.set(o[0], o[1], o[2]);
    this.scene.add(this.root);
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  update(s: SimState, dt: number): void {
    const decl = s.weapon.decl.viewmodel;
    const o = decl.offset;

    // --- Sway: the model trails mouse movement and settles back ---
    const dYaw = s.player.yaw - this.lastYaw;
    const dPitch = s.player.pitch - this.lastPitch;
    this.lastYaw = s.player.yaw;
    this.lastPitch = s.player.pitch;

    const swayAmount = decl.swayAmount ?? 0.045;
    this.swayX += (dYaw * swayAmount * 12 - this.swayX) * Math.min(1, dt * 11);
    this.swayY += (dPitch * swayAmount * 12 - this.swayY) * Math.min(1, dt * 11);
    this.swayX *= Math.exp(-dt * 3.2);
    this.swayY *= Math.exp(-dt * 3.2);

    // --- Bob, driven by the sim's distance-based phase ---
    const bobAmount = decl.bobAmount ?? 0.02;
    this.bobT = s.player.bobPhase;
    // Vertical bobs at twice the horizontal rate: one dip per footfall, one
    // full side-to-side per stride. Matching them looks like a bouncing camera.
    const bobX = Math.cos(this.bobT) * bobAmount;
    const bobY = Math.abs(Math.sin(this.bobT)) * -bobAmount * 1.15;

    // --- Recoil kickback along the barrel ---
    const kick = s.weapon.viewKick * (decl.recoilKick ?? 0.05);

    // --- Reload dip ---
    let reloadDip = 0;
    let reloadRoll = 0;
    if (s.weapon.reloading > 0) {
      const total = s.weapon.decl.reloadTime * s.player.mods.reloadTime;
      const t = 1 - s.weapon.reloading / Math.max(0.0001, total);
      // Down and back up, with a roll — reads as the magazine being swapped
      // without needing an actual animation.
      const arc = Math.sin(t * Math.PI);
      reloadDip = arc * 0.14;
      reloadRoll = arc * 0.5;
    }

    this.root.position.set(
      o[0] + this.swayX + bobX,
      o[1] + this.swayY + bobY - reloadDip,
      o[2] + kick,
    );
    this.root.rotation.set(
      -this.swayY * 2.2 + s.weapon.viewKick * 0.09,
      this.swayX * 2.2,
      reloadRoll + this.swayX * 1.1,
    );
  }

  render(renderer: THREE.WebGLRenderer): void {
    // Clearing depth only — colour must survive, this composites over the world.
    renderer.clearDepth();
    renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.root.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    this.scene.clear();
  }
}
