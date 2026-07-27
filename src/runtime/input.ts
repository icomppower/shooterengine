/**
 * Keyboard and pointer-lock input.
 *
 * Mouse deltas accumulate between frames and are drained by the stepper, which
 * divides them across the fixed substeps it runs. Reading `movementX` directly
 * inside the sim would make sensitivity depend on frame rate.
 */

import { freshInput, type Input } from '../sim/world.js';

export interface InputOptions {
  /** Radians of yaw per pixel of mouse movement. */
  sensitivity?: number;
  invertY?: boolean;
}

export class InputManager {
  private readonly el: HTMLElement;
  private readonly keys = new Set<string>();
  private accumYaw = 0;
  private accumPitch = 0;
  private pendingCard = -1;
  private pendingSlot = -1;
  private slotCount = 1;
  private jumpEdge = false;
  private reloadEdge = false;
  private mouseDown = false;
  private locked = false;

  readonly sensitivity: number;
  private readonly invertY: boolean;

  /** Fires on the first real user gesture. Used to unlock audio. */
  onGesture: (() => void) | null = null;
  onLockChange: ((locked: boolean) => void) | null = null;

  constructor(el: HTMLElement, opts: InputOptions = {}) {
    this.el = el;
    this.sensitivity = opts.sensitivity ?? 0.0022;
    this.invertY = opts.invertY ?? false;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    el.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    window.addEventListener('blur', this.onBlur);
  }

  get isLocked(): boolean {
    return this.locked;
  }

  requestLock(): void {
    this.el.requestPointerLock?.();
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    if (e.repeat) return;

    // The real action runs first. An audio-unlock call placed ahead of it can
    // throw or stall in a headless browser and silently swallow the input,
    // which is invisible to automated tests and maddening to debug.
    const code = e.code;
    this.keys.add(code);
    if (code === 'Space') { this.jumpEdge = true; e.preventDefault(); }
    if (code === 'KeyR') this.reloadEdge = true;
    // Q cycles weapons. Digits stay bound to upgrade cards rather than doing
    // double duty — the break phase is the one moment the player is reading
    // rather than reacting, and a mis-keyed weapon swap there is silent.
    if (code === 'KeyQ') this.pendingSlot = -2;
    if (code.startsWith('Digit')) {
      const n = Number(code.slice(5));
      if (n >= 1 && n <= 9) this.pendingCard = n - 1;
    }

    this.onGesture?.();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onMouseDown = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseDown = true;
    if (!this.locked) this.requestLock();
    this.onGesture?.();
  };

  private onMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseDown = false;
  };

  private onMouseMove = (e: MouseEvent): void => {
    if (!this.locked) return;
    this.accumYaw += e.movementX * this.sensitivity;
    this.accumPitch += e.movementY * this.sensitivity * (this.invertY ? -1 : 1);
  };

  private onPointerLockChange = (): void => {
    this.locked = document.pointerLockElement === this.el;
    if (!this.locked) {
      // Releasing the pointer must also release every held key, or the player
      // walks into a wall for the entire time the menu is open.
      this.keys.clear();
      this.mouseDown = false;
    }
    this.onLockChange?.(this.locked);
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.mouseDown = false;
  };

  /** Build this frame's input and clear all edge-triggered state. */
  consume(): Input {
    const i = freshInput();

    i.forward = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    i.right = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    i.crouch = this.keys.has('ControlLeft') || this.keys.has('KeyC');
    i.fire = this.mouseDown;
    i.jump = this.jumpEdge;
    i.reload = this.reloadEdge;
    i.dYaw = this.accumYaw;
    i.dPitch = this.accumPitch;
    i.pickCard = this.pendingCard;
    // -2 is the "cycle" sentinel; resolve it against the live slot count here
    // so the sim only ever receives a concrete index.
    i.switchSlot = this.pendingSlot === -2
      ? (this.currentSlot + 1) % Math.max(1, this.slotCount)
      : this.pendingSlot;

    this.jumpEdge = false;
    this.reloadEdge = false;
    this.accumYaw = 0;
    this.accumPitch = 0;
    this.pendingCard = -1;
    this.pendingSlot = -1;

    return i;
  }

  private currentSlot = 0;

  /** The run loop reports the live loadout so Q can cycle it. */
  syncSlots(count: number, active: number): void {
    this.slotCount = count;
    this.currentSlot = active;
  }

  /** Inject a card pick from the HUD's click handler. */
  pickCard(index: number): void {
    this.pendingCard = index;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    this.el.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    window.removeEventListener('blur', this.onBlur);
  }
}
