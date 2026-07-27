/**
 * The reskin seam.
 *
 * Everything in this file is DATA a game declares. There are no function types
 * anywhere below, and that is load-bearing: if a game needs behaviour the schema
 * cannot express, that is an engine gap. Extend the vocabulary here and teach the
 * engine to execute it. Do not add a callback field.
 *
 * `Vec3` is a tuple rather than {x,y,z} so game files stay terse and JSON-shaped.
 */

export type Vec3 = readonly [number, number, number];
/** Hex string, e.g. '#8ea67a'. Parsed once at load. */
export type Hex = string;

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

/** A declared solid. The engine renders it and builds a static collider from it. */
export interface BoxDecl {
  readonly kind: 'box';
  /** Centre of the box. */
  readonly at: Vec3;
  /** Full extents, not half-extents. */
  readonly size: Vec3;
  /** Yaw in degrees. Only yaw — arbitrary rotation buys nothing for this genre
   *  and would force a full trimesh collider instead of a rotated cuboid. */
  readonly yaw?: number;
  readonly material: string;
  /** Omit collision for pure set dressing (ceiling trim, decals-on-geometry). */
  readonly solid?: boolean;
}

/** A repeated prop instance. Cheaper to declare than N boxes and renders instanced. */
export interface PropDecl {
  readonly kind: 'prop';
  readonly proto: string;
  readonly at: Vec3;
  readonly yaw?: number;
  readonly scale?: number;
}

export type GeometryDecl = BoxDecl | PropDecl;

/** A prop prototype: a small pile of boxes, declared once and instanced. */
export interface PropProto {
  readonly parts: readonly BoxDecl[];
}

/**
 * Procedural material parameters. There are no texture files anywhere in this
 * engine; `texture` selects a generator and `textureScale` sets its world size.
 */
export interface MaterialDecl {
  readonly color: Hex;
  readonly roughness?: number;
  readonly metalness?: number;
  readonly emissive?: Hex;
  readonly emissiveIntensity?: number;
  readonly texture?: 'none' | 'concrete' | 'plaster' | 'crate' | 'metal' | 'tile' | 'dirt' | 'sandbag';
  /** Metres per texture repeat. */
  readonly textureScale?: number;
  /** Vertex-colour noise amount, 0..1. Breaks up flat surfaces without a texture. */
  readonly grain?: number;
}

/**
 * Lighting, fog, and tonemapping are declared together because they ARE one
 * system — the engine treats them as a single owned unit and so must the data.
 * Splitting them across sections invites the exact coupled-system fan-out
 * failure this engine is built to avoid.
 */
export interface LightingDecl {
  readonly ambient: Hex;
  readonly ambientIntensity: number;
  readonly sun: Hex;
  readonly sunIntensity: number;
  /** Direction the sun points TOWARD, normalised by the engine. */
  readonly sunDir: Vec3;
  readonly hemiSky?: Hex;
  readonly hemiGround?: Hex;
  readonly hemiIntensity?: number;
  readonly fogColor: Hex;
  /** Exponential-squared fog. 0 disables. */
  readonly fogDensity: number;
  readonly skyColor: Hex;
  readonly exposure: number;
  /** CS 1.6 look is near-baked and flat: 'linear' holds highlights flat,
   *  'aces' rolls them off cinematically. Default is 'linear' on purpose. */
  readonly tonemap?: 'linear' | 'aces' | 'reinhard';
  readonly shadows?: boolean;
  readonly shadowMapSize?: number;
  /** Muzzle flash point-light punch. */
  readonly muzzleLight?: { readonly color: Hex; readonly intensity: number; readonly distance: number };
}

export interface EnvironmentDecl {
  readonly bounds: { readonly min: Vec3; readonly max: Vec3 };
  readonly materials: Readonly<Record<string, MaterialDecl>>;
  readonly propProtos?: Readonly<Record<string, PropProto>>;
  readonly geometry: readonly GeometryDecl[];
  readonly lighting: LightingDecl;
  readonly playerSpawn: Vec3;
  readonly playerSpawnYaw?: number;
  /** Enemies spawn at these, chosen by distance rules in the wave schedule. */
  readonly spawnPoints: readonly Vec3[];
}

// ---------------------------------------------------------------------------
// Weapons
// ---------------------------------------------------------------------------

export interface WeaponDecl {
  readonly name: string;
  readonly damage: number;
  readonly headMultiplier: number;
  /** Rounds per minute. */
  readonly rpm: number;
  readonly auto: boolean;
  readonly magSize: number;
  readonly reserveAmmo: number;
  /**
   * Never consumes reserve. Exactly one weapon in a loadout should have this:
   * it is the floor that guarantees a run can always end.
   *
   * Without such a weapon, running dry is not a setback but a soft-lock — no
   * ammo means the wave never clears, so the break phase that would refill
   * ammo never arrives, and the run can neither progress nor finish.
   */
  readonly infiniteReserve?: boolean;
  readonly reloadTime: number;
  /** Half-angle of the hitscan cone in degrees, at rest. */
  readonly spreadDeg: number;
  /** Extra spread added per shot, decaying at `spreadDecay` per second. */
  readonly spreadPerShot: number;
  readonly spreadMax: number;
  readonly spreadDecay: number;
  /** Pellets per trigger pull. >1 makes it a shotgun. */
  readonly pellets?: number;
  /** Metres. Beyond this the ray misses. No damage falloff by design. */
  readonly range: number;
  /** Vertical kick in degrees per shot, recovered automatically. Visual only —
   *  there is no learnable spray pattern, and adding one is out of scope. */
  readonly kickDeg: number;
  readonly viewmodel: ViewmodelDecl;
  readonly audio: { readonly fire: string; readonly reload: string; readonly empty: string };
}

/** First-person hands and weapon, declared as boxes in view space. */
export interface ViewmodelDecl {
  readonly parts: readonly {
    readonly at: Vec3;
    readonly size: Vec3;
    readonly material: string;
  }[];
  /** Resting offset from the camera. */
  readonly offset: Vec3;
  readonly bobAmount?: number;
  readonly swayAmount?: number;
  /** Kickback distance in metres on fire. */
  readonly recoilKick?: number;
}

// ---------------------------------------------------------------------------
// Enemies
// ---------------------------------------------------------------------------

/** Named steering behaviours the engine implements. Data picks one; it cannot define one. */
export type EnemyBrain = 'charger' | 'shambler' | 'flanker' | 'lobber';

export interface EnemyDecl {
  readonly name: string;
  readonly brain: EnemyBrain;
  readonly hp: number;
  readonly speed: number;
  /** Multiplies `speed` in random per-instance range [1-jitter, 1+jitter].
   *  Uniform speed reads as a marching block, which kills swarm texture. */
  readonly speedJitter?: number;
  /** Capsule: radius and total height. Generous by design — see aim forgiveness. */
  readonly radius: number;
  readonly height: number;
  /** Head sphere sits at `headHeight` with `headRadius`. Wide on purpose. */
  readonly headHeight: number;
  readonly headRadius: number;
  readonly damage: number;
  readonly attackRange: number;
  readonly attackCooldown: number;
  /** Windup before the hit lands. Gives the player a readable dodge window. */
  readonly attackWindup: number;
  /** How hard this enemy pushes out of its neighbours. Low values let a swarm
   *  stack into one blob; high values make it a wall. */
  readonly separation: number;
  readonly mass?: number;
  readonly appearance: EnemyAppearanceDecl;
  readonly audio?: { readonly idle?: string; readonly attack?: string; readonly death?: string };
  /** Projectile fired by the 'lobber' brain. Ignored by other brains. */
  readonly projectile?: {
    readonly speed: number;
    readonly damage: number;
    readonly radius: number;
    readonly gravity: number;
    readonly material: string;
  };
}

/**
 * A zombie built from boxes. Deliberately crude: the whole subject was chosen
 * because wrong-looking and jerky is on-target here, so the appearance schema
 * does not need a skeleton or skinned mesh.
 */
export interface EnemyAppearanceDecl {
  readonly parts: readonly {
    readonly at: Vec3;
    readonly size: Vec3;
    readonly material: string;
    /** Which animated group this part follows. */
    readonly bone?: 'torso' | 'head' | 'armL' | 'armR' | 'legL' | 'legR';
  }[];
  /** Named gaits the engine implements. */
  readonly gait: 'shamble' | 'sprint' | 'lurch';
  readonly gaitSpeed?: number;
  /** Per-instance random scale range, to break up crowd uniformity. */
  readonly scaleRange?: readonly [number, number];
  /** Per-instance hue jitter on all materials, 0..1. */
  readonly hueJitter?: number;
}

// ---------------------------------------------------------------------------
// Waves and upgrades
// ---------------------------------------------------------------------------

export interface WaveDecl {
  /** Enemy name -> count for this wave. */
  readonly spawns: Readonly<Record<string, number>>;
  /** Seconds between individual spawns. */
  readonly spawnInterval: number;
  /** Max alive at once; the rest queue. Keeps frame time bounded. */
  readonly maxAlive: number;
  /** Rest phase after the wave clears. */
  readonly breakTime: number;
  /** Ammo returned to the player at wave end, as a fraction of a full reserve. */
  readonly ammoRefill?: number;
  /**
   * Health restored at wave end, as a fraction of max health.
   *
   * NOT regenerating health — that is explicitly out, and nothing heals during
   * a wave. This is the between-wave patch-up, and it exists because permanent
   * chip damage means a bad wave 3 decides a run that does not actually end
   * until wave 10. The player spends those seven waves already dead and unable
   * to do anything about it, which is the least interesting way to lose.
   */
  readonly healRefill?: number;
}

/**
 * Upgrade cards. Effects are a fixed vocabulary of stat mutations — this is the
 * schema's answer to "a data file may contain no functions".
 */
export type UpgradeEffect =
  | { readonly stat: 'damage'; readonly mul: number }
  | { readonly stat: 'fireRate'; readonly mul: number }
  | { readonly stat: 'magSize'; readonly mul: number }
  | { readonly stat: 'reloadTime'; readonly mul: number }
  | { readonly stat: 'spread'; readonly mul: number }
  | { readonly stat: 'moveSpeed'; readonly mul: number }
  | { readonly stat: 'maxHealth'; readonly add: number }
  | { readonly stat: 'healNow'; readonly add: number }
  | { readonly stat: 'reserveAmmo'; readonly add: number }
  | { readonly stat: 'headMultiplier'; readonly mul: number };

export interface UpgradeCardDecl {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly effects: readonly UpgradeEffect[];
  /** Draw weight. Higher is more common. */
  readonly weight?: number;
  /** Times this card may be taken in one run. Omit for unlimited. */
  readonly maxStacks?: number;
}

// ---------------------------------------------------------------------------
// Player, audio, HUD
// ---------------------------------------------------------------------------

export interface PlayerDecl {
  readonly maxHealth: number;
  readonly moveSpeed: number;
  readonly crouchSpeed: number;
  readonly acceleration: number;
  readonly friction: number;
  readonly jumpSpeed: number;
  readonly gravity: number;
  readonly eyeHeight: number;
  readonly crouchEyeHeight: number;
  readonly radius: number;
  readonly height: number;
  readonly stepOffset: number;
  readonly maxSlopeDeg: number;
  /** Seconds of immunity after taking a hit. Without this a swarm chain-stuns. */
  readonly hitInvuln: number;
  readonly startWeapon: string;
  /** Weapon slots, in order. Defaults to `[startWeapon]`. Each slot keeps its
   *  own ammo across switches — swapping is not a reload. */
  readonly loadout?: readonly string[];
  readonly fovDeg: number;
}

/** Procedurally synthesised. There are no audio files. */
export interface SoundDecl {
  readonly type: 'noise' | 'tone' | 'sweep' | 'click' | 'thud';
  readonly duration: number;
  readonly freq?: number;
  readonly freqEnd?: number;
  readonly gain?: number;
  readonly attack?: number;
  readonly decay?: number;
  /** Lowpass cutoff in Hz. */
  readonly filter?: number;
  readonly q?: number;
  /** Random pitch variation per play, 0..1. Repetition is what makes synth
   *  audio sound synthetic; jitter is most of the fix. */
  readonly pitchJitter?: number;
}

export interface HudDecl {
  readonly strings: Readonly<Record<string, string>>;
  readonly accent: Hex;
  readonly danger: Hex;
  readonly crosshair: {
    readonly gap: number;
    readonly length: number;
    readonly thickness: number;
    readonly color: Hex;
    /** Crosshair opens with the spread cone. This is the player's only real
     *  feedback that spraying costs accuracy. */
    readonly dynamic?: boolean;
  };
}

// ---------------------------------------------------------------------------
// The whole game
// ---------------------------------------------------------------------------

export interface GameData {
  readonly id: string;
  readonly title: string;
  readonly player: PlayerDecl;
  readonly environment: EnvironmentDecl;
  readonly weapons: Readonly<Record<string, WeaponDecl>>;
  readonly enemies: Readonly<Record<string, EnemyDecl>>;
  readonly waves: readonly WaveDecl[];
  /** Applied to wave N beyond the declared list, compounding. Lets a short wave
   *  table drive an endless run without declaring 200 waves. */
  readonly endlessScaling?: {
    readonly hpMul: number;
    readonly countMul: number;
    readonly speedMul: number;
  };
  readonly upgrades: readonly UpgradeCardDecl[];
  /** Cards offered per break phase. */
  readonly upgradeChoices?: number;
  readonly sounds: Readonly<Record<string, SoundDecl>>;
  readonly hud: HudDecl;
}

// ---------------------------------------------------------------------------
// Runtime options (engine-side, not game data)
// ---------------------------------------------------------------------------

export interface RunOptions {
  readonly canvas?: HTMLCanvasElement;
  readonly mount?: HTMLElement;
  /** Fixed seed makes a run reproducible, which is what the capture harness needs. */
  readonly seed?: number;
  /** Skip the click-to-start gate and run headless-ish. Used by the harness. */
  readonly autoStart?: boolean;
  /** Render only; do not advance the sim. For deterministic screenshots. */
  readonly freeze?: boolean;
  readonly pixelRatio?: number;
}
