/**
 * The DOM overlay HUD.
 *
 * Everything here is plain DOM, not canvas or 3D — the only thing drawn per
 * pixel is the crosshair, and even that is four divs so it can be transformed
 * cheaply instead of redrawn. `update()` runs inside the 60fps render loop, so
 * the hard rule is: build every node once in the constructor, and thereafter
 * only mutate text/width/transform, and only when the value actually changed.
 * Re-creating or re-appending nodes every frame is the one thing that would
 * make this HUD show up in a profiler.
 *
 * Visual target is CS 1.6: flat colour fields, hard 2px borders, monospace
 * numerals, no blur, no rounded corners. All copy comes from `data.hud.strings`
 * — this file must not hard-code anything a game file should own.
 */

import type { GameData, UpgradeCardDecl } from '../types.js';
import type { SimState, SimEvent } from '../sim/world.js';
import { currentSpread } from '../sim/weapons.js';
import type { V3 } from '../sim/math.js';

// ---------------------------------------------------------------------------
// Tunables. Small, stylised effect — none of this claims to be physically
// exact, it just has to read clearly at 60fps.
// ---------------------------------------------------------------------------

const CARD_POOL = 8;
const DIR_POOL = 4;
const HIT_LIFE = 0.15;
const KILL_LIFE = 0.35;
const VIGNETTE_FADE = 0.6;
const DIR_FADE = 0.9;
const DIR_RADIUS = 92;
const BANNER_HOLD = 1.6;
const BANNER_FADE = 0.6;

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

function str(strings: Readonly<Record<string, string>> | undefined, key: string, fallback: string): string {
  return strings?.[key] ?? fallback;
}

/** `{name}` token replacement. Only as much templating as HUD copy needs. */
function fmt(template: string, vars: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, k: string) => (k in vars ? String(vars[k]) : whole));
}

function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, '0')}`;
}

function hexToRgb(hex: string): readonly [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  if (full.length !== 6 || Number.isNaN(n)) return [255, 255, 255];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Signed bearing (radians) of `dir` relative to the player's facing yaw,
 * projected onto the horizontal plane. 0 = straight ahead, +90° = attacker to
 * the right, -90° = left, ±180° = behind. `fromDir` on `playerHurt` already
 * points from the player toward the attacker (see controller.ts), so this is
 * just "how far around do I have to turn to face it" — computed via dot
 * products against the yaw's forward/right axes rather than a raw atan2 on
 * world coordinates, because that is what stays correct regardless of which
 * way the player happens to be facing.
 */
function relativeBearing(yaw: number, dir: V3): number {
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = -fz, rz = fx; // right = forward rotated 90° clockwise
  const forwardDot = dir.x * fx + dir.z * fz;
  const rightDot = dir.x * rx + dir.z * rz;
  return Math.atan2(rightDot, forwardDot);
}

function mk<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent: Element): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = className;
  parent.appendChild(el);
  return el;
}

const STYLE = `
.sehud { position: fixed; inset: 0; pointer-events: none; z-index: 1000;
  font-family: ui-monospace, Consolas, 'Liberation Mono', Menlo, monospace;
  user-select: none; -webkit-user-select: none; }
.sehud * { box-sizing: border-box; }

/* Health / ammo readouts */
.sehud-corner { position: absolute; bottom: 18px; display: flex; flex-direction: column; gap: 4px;
  background: rgba(0,0,0,0.55); border: 2px solid #000; padding: 8px 14px; min-width: 132px; }
.sehud-corner--left { left: 18px; }
.sehud-corner--right { right: 18px; align-items: flex-end; }
.sehud-label { font-size: 11px; letter-spacing: 2px; color: #9a9a9a; }
.sehud-value { font-size: 40px; font-weight: 700; line-height: 1; color: #d8d8d8; }
.sehud-health-bar { width: 100%; height: 8px; background: rgba(255,255,255,0.12); border: 1px solid #000; margin-top: 2px; }
.sehud-health-bar-fill { height: 100%; width: 100%; background: #d8d8d8; }

/* Reload readout, nested under the ammo corner */
.sehud-reload-wrap { width: 100%; height: 6px; background: rgba(255,255,255,0.12); border: 1px solid #000; margin-top: 2px; display: none; }
.sehud-reload-bar { height: 100%; width: 0%; background: #e2c33c; }

/* Crosshair: four independent ticks driven by CSS custom properties, so a
   single JS write on the container updates all four at once. */
.sehud-crosshair { position: absolute; left: 50%; top: 50%; }
.sehud-xh-tick { position: absolute; left: 50%; top: 50%; background: var(--xh-color, #fff); }
.sehud-xh-top    { width: var(--xh-thick); height: var(--xh-len); transform: translate(-50%, calc(-1 * (var(--xh-gap) + var(--xh-len)))); }
.sehud-xh-bottom { width: var(--xh-thick); height: var(--xh-len); transform: translate(-50%, var(--xh-gap)); }
.sehud-xh-left   { width: var(--xh-len); height: var(--xh-thick); transform: translate(calc(-1 * (var(--xh-gap) + var(--xh-len))), -50%); }
.sehud-xh-right  { width: var(--xh-len); height: var(--xh-thick); transform: translate(var(--xh-gap), -50%); }

/* Hit marker: two crossed bars, opacity-driven flash. Kill variant is a
   modifier class so size/colour differ without touching layout math. */
.sehud-hitmarker { position: absolute; left: 50%; top: 50%; width: 0; height: 0; opacity: 0; }
.sehud-hitmarker-bar { position: absolute; left: 50%; top: 50%; width: 3px; height: 20px; background: #d8d8d8;
  transform-origin: center; margin-left: -1.5px; margin-top: -10px; }
.sehud-hitmarker-bar--a { transform: rotate(45deg); }
.sehud-hitmarker-bar--b { transform: rotate(-45deg); }
.sehud-hitmarker--kill .sehud-hitmarker-bar { width: 4px; height: 28px; background: #ffe14d; margin-left: -2px; margin-top: -14px; }

/* Damage vignette: a hard-edged inset frame, no blur, thickness + opacity both
   track intensity so a stacked hit reads as visibly worse than a graze. */
.sehud-vignette { position: absolute; inset: 0; opacity: 0; }

/* Directional damage indicators: a pool of chevrons rotated + pushed outward
   from screen centre by relativeBearing(). */
.sehud-dir { position: absolute; left: 50%; top: 50%; width: 16px; height: 14px; opacity: 0;
  clip-path: polygon(50% 0%, 100% 100%, 0% 100%); }

/* Wave banner */
.sehud-banner { position: absolute; left: 50%; top: 14%; transform: translateX(-50%); opacity: 0;
  font-size: 30px; font-weight: 700; letter-spacing: 4px; color: #d8d8d8;
  background: rgba(0,0,0,0.55); border: 2px solid #000; padding: 10px 26px; white-space: nowrap; }

/* Upgrade cards */
.sehud-cards { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  display: none; pointer-events: auto; text-align: center; }
.sehud-cards-title { font-size: 16px; letter-spacing: 3px; color: #d8d8d8; margin-bottom: 14px; }
.sehud-cards-row { display: flex; gap: 14px; }
.sehud-card { width: 190px; background: rgba(0,0,0,0.75); border: 2px solid #666; padding: 12px; cursor: pointer;
  text-align: left; display: none; }
.sehud-card:hover { border-color: #d8d8d8; }
.sehud-card-key { font-size: 11px; color: #9a9a9a; letter-spacing: 2px; margin-bottom: 6px; }
.sehud-card-title { font-size: 15px; font-weight: 700; color: #e2c33c; margin-bottom: 6px; }
.sehud-card-body { font-size: 12px; line-height: 1.4; color: #c8c8c8; }

/* Death screen */
.sehud-death { position: absolute; inset: 0; display: none; align-items: center; justify-content: center;
  flex-direction: column; gap: 8px; background: rgba(0,0,0,0.72); }
.sehud-death-title { font-size: 44px; font-weight: 700; letter-spacing: 4px; color: #ff3b3b; }
/* Victory reuses the end-of-run panel with a different accent. Same layout,
   opposite colour — losing is red, finishing is gold. */
.sehud-death--won .sehud-death-title { color: #ffc93c; }
.sehud-death-stat { font-size: 16px; letter-spacing: 2px; color: #d8d8d8; }
.sehud-death-prompt { margin-top: 12px; font-size: 13px; letter-spacing: 2px; color: #9a9a9a; }
`;

interface CardSlot {
  root: HTMLDivElement;
  key: HTMLDivElement;
  title: HTMLDivElement;
  body: HTMLDivElement;
}

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly upgradesById: Map<string, UpgradeCardDecl>;
  private readonly strings: Readonly<Record<string, string>>;
  private readonly accentHex: string;
  private readonly dangerHex: string;
  private readonly dangerRgb: string;
  private readonly fovDeg: number;

  // health / ammo
  private readonly healthValueEl: HTMLDivElement;
  private readonly healthBarFillEl: HTMLDivElement;
  private readonly ammoValueEl: HTMLDivElement;
  private lastHealthText = '';
  private lastHealthPct = -1;
  private lastHealthDanger: boolean | null = null;
  private lastAmmoText = '';
  private lastAmmoDanger: boolean | null = null;

  // reload
  private readonly reloadWrapEl: HTMLDivElement;
  private readonly reloadBarEl: HTMLDivElement;
  private reloadVisible = false;
  private lastReloadPct = -1;

  // crosshair
  private readonly crosshairEl: HTMLDivElement;
  private readonly crosshairDynamic: boolean;
  private readonly crosshairBaseGap: number;
  private lastGapPx = -1;

  // hit marker
  private readonly hitEl: HTMLDivElement;
  private hitLife = 0;
  private hitMaxLife = 1;
  private hitIsKill = false;
  private hitKillClassApplied = false;
  private lastHitOpacity = '0';

  // vignette
  private readonly vignetteEl: HTMLDivElement;
  private vignetteIntensity = 0;
  private lastVignetteSpread = -1;

  // directional damage indicators
  private readonly dirEls: HTMLDivElement[];
  private readonly dirLife: number[];
  private dirCursor = 0;

  // wave banner
  private readonly bannerEl: HTMLDivElement;
  private bannerLife = 0;
  private lastBannerOpacity = '0';

  // upgrade cards
  private readonly cardsPanelEl: HTMLDivElement;
  private readonly cardSlots: CardSlot[];
  private offeredKey = '';
  private currentOfferedCount = 0;
  private pendingPick = -1;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  // death screen
  private readonly deathEl: HTMLDivElement;
  private readonly deathTitleEl: HTMLDivElement;
  private readonly deathPromptEl: HTMLDivElement;
  private readonly deathWaveEl: HTMLDivElement;
  private readonly deathKillsEl: HTMLDivElement;
  private readonly deathTimeEl: HTMLDivElement;
  private deathShown = false;

  constructor(mount: HTMLElement, data: GameData) {
    this.strings = data.hud.strings ?? {};
    this.accentHex = data.hud.accent ?? '#d8d8d8';
    this.dangerHex = data.hud.danger ?? '#ff3b3b';
    this.dangerRgb = `rgb(${hexToRgb(this.dangerHex).join(',')})`;
    this.fovDeg = data.player.fovDeg || 90;

    this.upgradesById = new Map(data.upgrades.map((u) => [u.id, u] as const));

    const styleEl = document.createElement('style');
    styleEl.textContent = STYLE;

    this.root = document.createElement('div');
    this.root.className = 'sehud';
    this.root.appendChild(styleEl);
    mount.appendChild(this.root);

    // --- health ---
    const healthCorner = mk('div', 'sehud-corner sehud-corner--left', this.root);
    mk('div', 'sehud-label', healthCorner).textContent = str(this.strings, 'health', 'HEALTH');
    this.healthValueEl = mk('div', 'sehud-value', healthCorner);
    const healthBar = mk('div', 'sehud-health-bar', healthCorner);
    this.healthBarFillEl = mk('div', 'sehud-health-bar-fill', healthBar);

    // --- ammo + reload ---
    const ammoCorner = mk('div', 'sehud-corner sehud-corner--right', this.root);
    mk('div', 'sehud-label', ammoCorner).textContent = str(this.strings, 'ammo', 'AMMO');
    this.ammoValueEl = mk('div', 'sehud-value', ammoCorner);
    this.reloadWrapEl = mk('div', 'sehud-reload-wrap', ammoCorner);
    this.reloadBarEl = mk('div', 'sehud-reload-bar', this.reloadWrapEl);

    // --- crosshair ---
    const xh = data.hud.crosshair;
    const xhGap = xh?.gap ?? 4;
    const xhLength = xh?.length ?? 9;
    const xhThickness = xh?.thickness ?? 2;
    const xhColor = xh?.color ?? '#d8d8d8';
    this.crosshairDynamic = xh?.dynamic ?? false;
    this.crosshairBaseGap = xhGap;

    this.crosshairEl = mk('div', 'sehud-crosshair', this.root);
    this.crosshairEl.style.setProperty('--xh-gap', `${xhGap}px`);
    this.crosshairEl.style.setProperty('--xh-len', `${xhLength}px`);
    this.crosshairEl.style.setProperty('--xh-thick', `${xhThickness}px`);
    this.crosshairEl.style.setProperty('--xh-color', xhColor);
    mk('div', 'sehud-xh-tick sehud-xh-top', this.crosshairEl);
    mk('div', 'sehud-xh-tick sehud-xh-bottom', this.crosshairEl);
    mk('div', 'sehud-xh-tick sehud-xh-left', this.crosshairEl);
    mk('div', 'sehud-xh-tick sehud-xh-right', this.crosshairEl);

    // --- hit marker ---
    this.hitEl = mk('div', 'sehud-hitmarker', this.root);
    mk('div', 'sehud-hitmarker-bar sehud-hitmarker-bar--a', this.hitEl);
    mk('div', 'sehud-hitmarker-bar sehud-hitmarker-bar--b', this.hitEl);

    // --- vignette + directional indicators ---
    this.vignetteEl = mk('div', 'sehud-vignette', this.root);
    this.dirEls = [];
    this.dirLife = [];
    for (let i = 0; i < DIR_POOL; i++) {
      const d = mk('div', 'sehud-dir', this.root);
      d.style.background = this.dangerHex;
      this.dirEls.push(d);
      this.dirLife.push(0);
    }

    // --- wave banner ---
    this.bannerEl = mk('div', 'sehud-banner', this.root);

    // --- upgrade cards ---
    this.cardsPanelEl = mk('div', 'sehud-cards', this.root);
    mk('div', 'sehud-cards-title', this.cardsPanelEl).textContent = str(this.strings, 'cards.title', 'CHOOSE AN UPGRADE');
    const row = mk('div', 'sehud-cards-row', this.cardsPanelEl);
    this.cardSlots = [];
    for (let i = 0; i < CARD_POOL; i++) {
      const slotRoot = mk('div', 'sehud-card', row);
      const key = mk('div', 'sehud-card-key', slotRoot);
      const title = mk('div', 'sehud-card-title', slotRoot);
      const body = mk('div', 'sehud-card-body', slotRoot);
      const slot: CardSlot = { root: slotRoot, key, title, body };
      slotRoot.onclick = () => {
        if (i < this.currentOfferedCount) this.pendingPick = i;
      };
      this.cardSlots.push(slot);
    }

    this.onKeyDown = (e: KeyboardEvent) => {
      if (this.currentOfferedCount <= 0) return;
      const n = Number(e.key);
      if (Number.isInteger(n) && n >= 1 && n <= this.currentOfferedCount) this.pendingPick = n - 1;
    };
    window.addEventListener('keydown', this.onKeyDown);

    // --- death screen ---
    this.deathEl = mk('div', 'sehud-death', this.root);
    this.deathTitleEl = mk('div', 'sehud-death-title', this.deathEl);
    this.deathWaveEl = mk('div', 'sehud-death-stat', this.deathEl);
    this.deathKillsEl = mk('div', 'sehud-death-stat', this.deathEl);
    this.deathTimeEl = mk('div', 'sehud-death-stat', this.deathEl);
    this.deathPromptEl = mk('div', 'sehud-death-prompt', this.deathEl);
  }

  update(s: SimState, dt: number): void {
    // A restart that reuses this Hud instance (rather than constructing a new
    // one) is the only way `alive` flips back to true after the death screen
    // is up; catch it here so callers don't need a separate reset() call.
    if (this.deathShown && s.player.alive && s.wave.phase !== 'won') {
      this.deathShown = false;
      this.deathEl.style.display = 'none';
    }

    this.updateHealth(s);
    this.updateAmmo(s);
    this.updateReload(s);
    if (this.crosshairDynamic) this.updateCrosshair(s);
    this.updateHitMarker(dt);
    this.updateVignette(dt);
    this.updateDirectionalIndicators(dt);
    this.updateBanner(dt);
    this.updateCards(s);
  }

  handleEvents(events: readonly SimEvent[], s: SimState): void {
    for (const ev of events) {
      switch (ev.t) {
        case 'hit':
          this.onHit(false);
          break;
        case 'kill':
          this.onHit(true);
          break;
        case 'playerHurt':
          this.onPlayerHurt(ev.amount, ev.fromDir, s);
          break;
        case 'playerDied':
          this.onRunEnd(s, false);
          break;
        case 'runWon':
          this.onRunEnd(s, true);
          break;
        case 'waveStart':
          this.onWaveStart(ev.index);
          break;
        case 'waveEnd':
          this.onWaveEnd(ev.index);
          break;
        default:
          break;
      }
    }
  }

  consumeCardPick(): number {
    const v = this.pendingPick;
    this.pendingPick = -1;
    return v;
  }

  setVisible(v: boolean): void {
    this.root.style.display = v ? '' : 'none';
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    this.root.remove();
  }

  // -------------------------------------------------------------------------
  // Per-frame updaters. Each one owns its own "last written" cache and bails
  // out before touching the DOM when nothing actually changed.
  // -------------------------------------------------------------------------

  private updateHealth(s: SimState): void {
    const hp = Math.max(0, Math.round(s.player.health));
    const text = String(hp);
    if (text !== this.lastHealthText) {
      this.lastHealthText = text;
      this.healthValueEl.textContent = text;
    }

    const pct = s.player.maxHealth > 0 ? clamp01(s.player.health / s.player.maxHealth) : 0;
    const pctRounded = Math.round(pct * 1000) / 1000;
    if (pctRounded !== this.lastHealthPct) {
      this.lastHealthPct = pctRounded;
      this.healthBarFillEl.style.width = `${(pctRounded * 100).toFixed(1)}%`;
    }

    const danger = pct < 0.25;
    if (danger !== this.lastHealthDanger) {
      this.lastHealthDanger = danger;
      const color = danger ? this.dangerHex : this.accentHex;
      this.healthValueEl.style.color = color;
      this.healthBarFillEl.style.background = color;
    }
  }

  private updateAmmo(s: SimState): void {
    const mag = Math.max(0, s.weapon.ammo);
    const reserve = Math.max(0, s.weapon.reserve);
    const text = s.weapon.decl.infiniteReserve ? `${mag} / ∞` : `${mag} / ${reserve}`;
    if (text !== this.lastAmmoText) {
      this.lastAmmoText = text;
      this.ammoValueEl.textContent = text;
    }

    const magSize = Math.round(s.weapon.decl.magSize * s.player.mods.magSize);
    const danger = magSize > 0 && mag / magSize < 0.25;
    if (danger !== this.lastAmmoDanger) {
      this.lastAmmoDanger = danger;
      this.ammoValueEl.style.color = danger ? this.dangerHex : this.accentHex;
    }
  }

  private updateReload(s: SimState): void {
    const reloading = s.weapon.reloading > 0;
    if (reloading !== this.reloadVisible) {
      this.reloadVisible = reloading;
      this.reloadWrapEl.style.display = reloading ? '' : 'none';
    }
    if (!reloading) return;

    // The sim only tracks time remaining, not the original duration, so the
    // total is recomputed here using the same formula startReload() used.
    const total = s.weapon.decl.reloadTime * s.player.mods.reloadTime;
    const frac = total > 0 ? clamp01(1 - s.weapon.reloading / total) : 1;
    const pct = Math.round(frac * 100);
    if (pct === this.lastReloadPct) return;
    this.lastReloadPct = pct;
    this.reloadBarEl.style.width = `${pct}%`;
  }

  private updateCrosshair(s: SimState): void {
    const vh = (typeof window !== 'undefined' && window.innerHeight) || 720;
    const pxPerDeg = vh / this.fovDeg;
    // Spread is a half-angle in degrees; scaling it by vertical pixel density
    // makes the gap open roughly in step with where shots can land. This is a
    // stylised readout, not a real reprojection of the spread cone — it only
    // has to be visibly responsive, not exact.
    const gapPx = this.crosshairBaseGap + currentSpread(s) * pxPerDeg * 0.35;
    const rounded = Math.round(gapPx * 10) / 10;
    if (rounded === this.lastGapPx) return;
    this.lastGapPx = rounded;
    this.crosshairEl.style.setProperty('--xh-gap', `${rounded}px`);
  }

  private updateHitMarker(dt: number): void {
    if (this.hitLife > 0) {
      this.hitLife = Math.max(0, this.hitLife - dt);
      if (this.hitIsKill !== this.hitKillClassApplied) {
        this.hitEl.classList.toggle('sehud-hitmarker--kill', this.hitIsKill);
        this.hitKillClassApplied = this.hitIsKill;
      }
    }
    const op = this.hitLife > 0 ? (this.hitLife / this.hitMaxLife).toFixed(2) : '0';
    if (op !== this.lastHitOpacity) {
      this.lastHitOpacity = op;
      this.hitEl.style.opacity = op;
    }
  }

  private updateVignette(dt: number): void {
    if (this.vignetteIntensity > 0) {
      this.vignetteIntensity = Math.max(0, this.vignetteIntensity - dt / VIGNETTE_FADE);
    }
    const spread = this.vignetteIntensity > 0 ? Math.round(6 + this.vignetteIntensity * 70) : 0;
    if (spread === this.lastVignetteSpread) return;
    this.lastVignetteSpread = spread;
    this.vignetteEl.style.boxShadow = spread > 0 ? `inset 0 0 0 ${spread}px ${this.dangerRgb}` : 'none';
    this.vignetteEl.style.opacity = this.vignetteIntensity > 0 ? this.vignetteIntensity.toFixed(2) : '0';
  }

  private updateDirectionalIndicators(dt: number): void {
    for (let i = 0; i < this.dirLife.length; i++) {
      if (this.dirLife[i] <= 0) continue;
      this.dirLife[i] = Math.max(0, this.dirLife[i] - dt);
      this.dirEls[i].style.opacity = (this.dirLife[i] / DIR_FADE).toFixed(2);
    }
  }

  private updateBanner(dt: number): void {
    if (this.bannerLife <= 0) return;
    this.bannerLife = Math.max(0, this.bannerLife - dt);
    const op = this.bannerLife <= 0 ? 0 : this.bannerLife > BANNER_FADE ? 1 : this.bannerLife / BANNER_FADE;
    const opStr = op.toFixed(2);
    if (opStr !== this.lastBannerOpacity) {
      this.lastBannerOpacity = opStr;
      this.bannerEl.style.opacity = opStr;
    }
  }

  private updateCards(s: SimState): void {
    const inBreak = s.wave.phase === 'break' && s.wave.offered.length > 0;
    const key = inBreak ? s.wave.offered.join(',') : '';
    if (key === this.offeredKey) return;
    this.offeredKey = key;

    const count = Math.min(inBreak ? s.wave.offered.length : 0, this.cardSlots.length);
    this.currentOfferedCount = count;
    this.cardsPanelEl.style.display = count > 0 ? '' : 'none';

    for (let i = 0; i < this.cardSlots.length; i++) {
      const slot = this.cardSlots[i];
      if (i >= count) {
        slot.root.style.display = 'none';
        continue;
      }
      const id = s.wave.offered[i];
      const decl = this.upgradesById.get(id);
      slot.root.style.display = '';
      slot.key.textContent = String(i + 1);
      slot.title.textContent = decl?.title ?? id;
      slot.body.textContent = decl?.body ?? '';
    }
  }

  // -------------------------------------------------------------------------
  // Event reactions — one-shot state changes, not per-frame work.
  // -------------------------------------------------------------------------

  private onHit(isKill: boolean): void {
    this.hitLife = isKill ? KILL_LIFE : HIT_LIFE;
    this.hitMaxLife = this.hitLife;
    this.hitIsKill = isKill;
  }

  private onPlayerHurt(amount: number, fromDir: V3, s: SimState): void {
    // Accumulate instead of replace: a burst of hits inside one fade window
    // should read as more dangerous than a single flash restarting.
    this.vignetteIntensity = Math.min(1, this.vignetteIntensity + amount / 50);

    const slot = this.dirCursor;
    this.dirCursor = (this.dirCursor + 1) % this.dirEls.length;
    this.dirLife[slot] = DIR_FADE;
    const deg = relativeBearing(s.player.yaw, fromDir) * (180 / Math.PI);
    this.dirEls[slot].style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg) translateY(-${DIR_RADIUS}px)`;
    this.dirEls[slot].style.opacity = '1';
  }

  /** End-of-run panel, for both outcomes. */
  private onRunEnd(s: SimState, won: boolean): void {
    this.deathShown = true;
    this.deathEl.style.display = 'flex';
    this.deathEl.classList.toggle('sehud-death--won', won);

    this.deathTitleEl.textContent = won
      ? str(this.strings, 'won.title', 'YOU SURVIVED')
      : str(this.strings, 'death.title', 'YOU DIED');

    this.deathWaveEl.textContent = won
      ? fmt(str(this.strings, 'won.wave', 'ALL {n} WAVES CLEARED'), { n: s.data.waves.length })
      : fmt(str(this.strings, 'death.wave', 'WAVE REACHED: {n}'), { n: s.wave.index + 1 });

    this.deathKillsEl.textContent = fmt(str(this.strings, 'death.kills', 'KILLS: {n}'), { n: s.wave.totalKills });
    this.deathTimeEl.textContent = fmt(str(this.strings, 'death.time', 'TIME: {t}'), { t: formatTime(s.runTime) });
    this.deathPromptEl.textContent = str(this.strings, 'death.restart', 'PRESS TO RESTART');
  }

  private onWaveStart(index: number): void {
    this.bannerEl.textContent = fmt(str(this.strings, 'waveStart', 'WAVE {n}'), { n: index + 1 });
    this.bannerLife = BANNER_HOLD + BANNER_FADE;
  }

  private onWaveEnd(index: number): void {
    this.bannerEl.textContent = fmt(str(this.strings, 'waveEnd', 'WAVE {n} CLEAR'), { n: index + 1 });
    this.bannerLife = BANNER_HOLD + BANNER_FADE;
  }
}
