/**
 * Zero-asset audio. Every sound the game makes is generated from a SoundDecl
 * at play time — there are no sample files anywhere in this engine, matching
 * the no-texture-files rule in environment/materials.
 *
 * Positional audio is deliberately simple: inverse-distance gain plus a
 * StereoPannerNode driven by listener yaw. PannerNode/HRTF is not used —
 * it's built for arbitrary 3D placement and head-related transfer functions,
 * neither of which buys anything in a flat arena shooter, and it costs more
 * per voice than a plain pan.
 */

import type { GameData, SoundDecl } from '../types.js';
import type { SimEvent, SimState } from '../sim/world.js';
import { clamp } from '../sim/math.js';

/** Hard ceiling on simultaneous voices. A swarm of zombies growling in the
 *  same frame is both ugly (comb-filtered mush) and a real cost; past this
 *  many, new sounds are simply dropped rather than stealing an old voice. */
const MAX_VOICES = 24;

/** Minimum gap between two starts of the *same* sound name. Hitscan impacts
 *  arrive in bursts — a shotgun's pellets all land in the same frame — and
 *  without this they'd start in near-lockstep and phase-cancel into a single
 *  thin click instead of reading as multiple hits. */
const RATE_LIMIT_S = 0.04;

/** Length of the shared noise buffer. Generated once at unlock() and reused
 *  for every 'noise'/'click' voice for the life of the engine — allocating a
 *  fresh buffer per shot would be a needless GC hit on the hottest path in
 *  the game (every hitscan impact, every pellet). */
const NOISE_BUFFER_SECONDS = 2;

/** Distance (metres) at which a positional sound is at full volume. Beyond
 *  it, gain falls off as a simple inverse-distance law. */
const REF_DIST = 3;
/** Past this distance a positional sound is inaudible and is skipped before
 *  it ever claims a voice slot. */
const MAX_DIST = 45;

interface PlayOpts {
  readonly gain?: number;
  readonly pan?: number;
  readonly rate?: number;
}

function distanceGain(dist: number): number {
  if (dist >= MAX_DIST) return 0;
  return clamp(REF_DIST / Math.max(dist, REF_DIST), 0, 1);
}

/** Pan from the listener's yaw and the direction to the source. Matches the
 *  forward/right convention in sim/math.ts: yaw 0 looks down -Z, +X is right. */
function computePan(dx: number, dz: number, yaw: number): number {
  const d = Math.hypot(dx, dz);
  if (d < 1e-6) return 0;
  const rightX = Math.cos(yaw), rightZ = -Math.sin(yaw);
  return clamp((dx / d) * rightX + (dz / d) * rightZ, -1, 1);
}

export class AudioEngine {
  private readonly data: GameData;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private voiceCount = 0;
  private lastStart = new Map<string, number>();

  private listenerX = 0;
  private listenerY = 0;
  private listenerZ = 0;
  private listenerYaw = 0;

  constructor(data: GameData) {
    this.data = data;
  }

  unlock(): void {
    if (typeof AudioContext === 'undefined') return; // headless: no-op forever
    let ctx = this.ctx;
    if (!ctx) {
      ctx = new AudioContext();
      this.ctx = ctx;
      const master = ctx.createGain();
      master.connect(ctx.destination);
      this.master = master;
      this.noiseBuffer = buildNoiseBuffer(ctx);
    }
    if (ctx.state === 'suspended') void ctx.resume();
  }

  /** True once unlock() has constructed a context. Nodes scheduled while the
   *  context is still 'suspended' (resume() hasn't settled yet) are harmless
   *  and will simply play once it resumes, so this doesn't wait on that. */
  get ready(): boolean {
    return this.ctx !== null && this.ctx.state !== 'closed';
  }

  play(name: string, opts: PlayOpts = {}): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const decl = this.data.sounds[name];
    if (!decl) return;
    this.trigger(ctx, name, decl, opts.gain ?? 1, opts.pan ?? 0, opts.rate ?? 1);
  }

  playAt(name: string, x: number, y: number, z: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const decl = this.data.sounds[name];
    if (!decl) return;
    const dx = x - this.listenerX, dy = y - this.listenerY, dz = z - this.listenerZ;
    const gain = distanceGain(Math.hypot(dx, dy, dz));
    if (gain <= 0) return;
    const pan = computePan(dx, dz, this.listenerYaw);
    this.trigger(ctx, name, decl, gain, pan, 1);
  }

  setListener(x: number, y: number, z: number, yaw: number): void {
    this.listenerX = x;
    this.listenerY = y;
    this.listenerZ = z;
    this.listenerYaw = yaw;
  }

  /** Every lookup here is optional-safe: a game file may omit any sound name,
   *  any weapon's audio triple, or any enemy's audio block, and none of that
   *  should ever throw — it should just play nothing. */
  handleEvents(events: readonly SimEvent[], s: SimState): void {
    if (!this.ctx) return;
    for (const ev of events) {
      switch (ev.t) {
        case 'shot': {
          const fire = s.data.weapons[ev.weapon]?.audio.fire;
          if (fire) this.play(fire);
          break;
        }
        case 'dryFire': {
          const empty = s.data.weapons[ev.weapon]?.audio.empty;
          if (empty) this.play(empty);
          break;
        }
        case 'reloadStart': {
          const reload = s.data.weapons[ev.weapon]?.audio.reload;
          if (reload) this.play(reload);
          break;
        }
        case 'impact': {
          const name = ev.surface === 'enemy' ? 'impact_flesh' : 'impact_world';
          this.playAt(name, ev.at.x, ev.at.y, ev.at.z);
          break;
        }
        case 'kill': {
          const death = s.data.enemies[ev.type]?.audio?.death;
          if (death) this.playAt(death, ev.at.x, ev.at.y, ev.at.z);
          break;
        }
        case 'enemyAttack': {
          const attack = s.enemies.find((e) => e.id === ev.enemy)?.decl.audio?.attack;
          if (attack) this.playAt(attack, ev.at.x, ev.at.y, ev.at.z);
          break;
        }
        case 'playerHurt':
          this.play('player_hurt');
          break;
        case 'waveStart':
          this.play('wave_start');
          break;
        case 'cardTaken':
          this.play('card_taken');
          break;
        default:
          break; // hit, reloadEnd, playerDied, waveEnd, enemySpawn, cardsOffered: no dedicated sound
      }
    }
  }

  setMasterGain(g: number): void {
    if (this.master) this.master.gain.value = Math.max(0, g);
  }

  dispose(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    void ctx.close();
    this.ctx = null;
    this.master = null;
    this.noiseBuffer = null;
    this.lastStart.clear();
    this.voiceCount = 0;
  }

  private allowStart(name: string, now: number): boolean {
    const last = this.lastStart.get(name);
    if (last !== undefined && now - last < RATE_LIMIT_S) return false;
    this.lastStart.set(name, now);
    return true;
  }

  private trigger(
    ctx: AudioContext, name: string, decl: SoundDecl,
    gainMul: number, pan: number, rateMul: number,
  ): void {
    const master = this.master;
    const noiseBuffer = this.noiseBuffer;
    if (!master || !noiseBuffer) return;
    const now = ctx.currentTime;
    if (!this.allowStart(name, now)) return;
    if (this.voiceCount >= MAX_VOICES) return;
    this.spawnVoice(ctx, master, noiseBuffer, decl, now, gainMul, pan, rateMul);
  }

  private spawnVoice(
    ctx: AudioContext, master: GainNode, noiseBuffer: AudioBuffer, decl: SoundDecl,
    t0: number, gainMul: number, pan: number, rateMul: number,
  ): void {
    const env = ctx.createGain();
    const panner = ctx.createStereoPanner();
    panner.pan.value = clamp(pan, -1, 1);
    env.connect(panner).connect(master);
    const duration = applyEnvelope(env, decl, t0, gainMul);

    // Per-play pitch variation. Repetition is what makes synth audio read as
    // cheap; this is most of the fix.
    const jitter = decl.pitchJitter ? 1 + (Math.random() * 2 - 1) * decl.pitchJitter : 1;
    const rate = jitter * rateMul;

    let source: AudioScheduledSourceNode;
    switch (decl.type) {
      case 'noise':
        source = makeNoiseSource(ctx, noiseBuffer, decl, t0, rate, duration, env, 'lowpass');
        break;
      case 'click':
        source = makeNoiseSource(ctx, noiseBuffer, decl, t0, rate, duration, env, decl.filter ? 'bandpass' : 'highpass');
        break;
      case 'tone':
        source = makeToneSource(ctx, decl, t0, rate, duration, env, false);
        break;
      case 'sweep':
        source = makeToneSource(ctx, decl, t0, rate, duration, env, true);
        break;
      case 'thud':
        source = makeThudSource(ctx, decl, t0, rate, duration, env);
        break;
    }

    this.voiceCount++;
    source.onended = () => { this.voiceCount = Math.max(0, this.voiceCount - 1); };
  }
}

function buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * NOISE_BUFFER_SECONDS);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;
  return buf;
}

/** Linear attack into the peak, linear decay to silence. Returns the total
 *  voice duration so the caller knows how long to keep the source alive. */
function applyEnvelope(env: GainNode, decl: SoundDecl, t0: number, gainMul: number): number {
  const attack = Math.max(0.001, decl.attack ?? 0.003);
  const duration = Math.max(attack + 0.02, decl.duration);
  const decay = decl.decay ?? (duration - attack);
  const peak = Math.max(0, (decl.gain ?? 1) * gainMul);
  env.gain.setValueAtTime(0, t0);
  env.gain.linearRampToValueAtTime(peak, t0 + attack);
  env.gain.linearRampToValueAtTime(0, t0 + Math.min(duration, attack + decay));
  return duration;
}

/** Backs both 'noise' and 'click': a slice of the shared buffer through a
 *  filter, started at a random offset so repeated plays of a short sound
 *  don't all sound like the exact same grain. */
function makeNoiseSource(
  ctx: AudioContext, buffer: AudioBuffer, decl: SoundDecl, t0: number,
  rate: number, duration: number, env: GainNode, filterType: BiquadFilterType,
): AudioScheduledSourceNode {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.playbackRate.value = Math.max(0.05, rate);

  const filter = ctx.createBiquadFilter();
  filter.type = filterType;
  filter.frequency.value = decl.filter ?? (filterType === 'lowpass' ? 8000 : 2500);
  filter.Q.value = decl.q ?? 1;
  src.connect(filter).connect(env);

  const playLen = Math.min(duration, buffer.duration - 0.02);
  const maxStart = Math.max(0, buffer.duration - playLen - 0.01);
  const offset = maxStart > 0 ? Math.random() * maxStart : 0;
  src.start(t0, offset, playLen);
  return src;
}

/** Backs 'tone' (steady) and 'sweep' (freq -> freqEnd over the full duration). */
function makeToneSource(
  ctx: AudioContext, decl: SoundDecl, t0: number, rate: number,
  duration: number, env: GainNode, sweep: boolean,
): AudioScheduledSourceNode {
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  const f0 = Math.max(1, (decl.freq ?? 440) * rate);
  osc.frequency.setValueAtTime(f0, t0);
  if (sweep) {
    const f1 = Math.max(1, (decl.freqEnd ?? f0 * 0.5) * rate);
    osc.frequency.exponentialRampToValueAtTime(f1, t0 + duration);
  }

  let node: AudioNode = osc;
  if (decl.filter) {
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = decl.filter;
    if (decl.q) filter.Q.value = decl.q;
    osc.connect(filter);
    node = filter;
  }
  node.connect(env);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
  return osc;
}

/** Low sine with a fast pitch drop: the frequency ramp lands well inside the
 *  amplitude envelope, which is what reads as a 'thud' rather than a boing. */
function makeThudSource(
  ctx: AudioContext, decl: SoundDecl, t0: number, rate: number,
  duration: number, env: GainNode,
): AudioScheduledSourceNode {
  const osc = ctx.createOscillator();
  osc.type = 'sine';
  const f0 = Math.max(1, (decl.freq ?? 150) * rate);
  const f1 = Math.max(1, (decl.freqEnd ?? f0 * 0.4) * rate);
  const dropTime = Math.min(duration * 0.5, 0.06);
  osc.frequency.setValueAtTime(f0, t0);
  osc.frequency.exponentialRampToValueAtTime(f1, t0 + dropTime);
  osc.connect(env);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
  return osc;
}
