/**
 * The engine's built-in smoke-test game — a grey box.
 *
 * This exists so the engine is not useless standalone: the gate ladder needs
 * something to boot, typecheck, profile, and screenshot without depending on a
 * separate game repo. It is deliberately ugly. Visual quality is the consuming
 * game's job, and making this pretty would tempt someone to tune the render
 * pipeline against it instead of against the real slice.
 */

import type { GameData } from '../../src/types.js';

export const DEV_GAME: GameData = {
  id: 'dev',
  title: 'shooterengine dev box',

  player: {
    maxHealth: 100,
    moveSpeed: 5.2,
    crouchSpeed: 2.4,
    acceleration: 12,
    friction: 8,
    jumpSpeed: 5.4,
    gravity: 22,
    eyeHeight: 1.62,
    crouchEyeHeight: 1.0,
    radius: 0.36,
    height: 1.8,
    stepOffset: 0.36,
    maxSlopeDeg: 46,
    hitInvuln: 0.45,
    startWeapon: 'rifle',
    fovDeg: 90,
  },

  environment: {
    bounds: { min: [-24, 0, -24], max: [24, 0, 24] },

    materials: {
      ground: { color: '#6f6f6a', texture: 'concrete', textureScale: 4, grain: 0.1 },
      wall: { color: '#8b8b84', texture: 'concrete', textureScale: 3 },
      crate: { color: '#a07c4e', texture: 'crate', textureScale: 1.2 },
      metal: { color: '#71767c', texture: 'metal', textureScale: 1.5, metalness: 0 },
      flesh: { color: '#7d8a63' },
      dark: { color: '#33383c' },
      glove: { color: '#2b2b2e' },
    },

    propProtos: {
      crateStack: {
        parts: [
          { kind: 'box', at: [0, 0.5, 0], size: [1, 1, 1], material: 'crate' },
          { kind: 'box', at: [0.15, 1.45, 0.1], size: [0.9, 0.9, 0.9], material: 'crate', yaw: 18 },
        ],
      },
    },

    geometry: [
      { kind: 'box', at: [0, -0.5, 0], size: [48, 1, 48], material: 'ground' },

      // Four pillars and some cover, enough to exercise occlusion and step-up.
      { kind: 'box', at: [-8, 2, -8], size: [1.2, 4, 1.2], material: 'wall' },
      { kind: 'box', at: [8, 2, -8], size: [1.2, 4, 1.2], material: 'wall' },
      { kind: 'box', at: [-8, 2, 8], size: [1.2, 4, 1.2], material: 'wall' },
      { kind: 'box', at: [8, 2, 8], size: [1.2, 4, 1.2], material: 'wall' },

      { kind: 'box', at: [0, 0.4, -12], size: [10, 0.8, 0.6], material: 'metal' },
      { kind: 'box', at: [0, 0.15, -10], size: [10, 0.3, 1.2], material: 'metal' },

      { kind: 'prop', proto: 'crateStack', at: [5, 0, 2] },
      { kind: 'prop', proto: 'crateStack', at: [-6, 0, 4], yaw: 35 },
      { kind: 'prop', proto: 'crateStack', at: [2, 0, -5], yaw: -20 },
    ],

    lighting: {
      ambient: '#8f9aa8', ambientIntensity: 0.62,
      sun: '#fff2d8', sunIntensity: 1.5, sunDir: [-0.45, -0.82, -0.35],
      hemiSky: '#9fb4cc', hemiGround: '#5a5348', hemiIntensity: 0.4,
      fogColor: '#9aa3ad', fogDensity: 0.012,
      skyColor: '#a7b3c1',
      exposure: 1.0,
      tonemap: 'linear',
      shadows: true,
      shadowMapSize: 2048,
      muzzleLight: { color: '#ffd9a0', intensity: 9, distance: 14 },
    },

    playerSpawn: [0, 0.1, 10],
    playerSpawnYaw: 0,
    spawnPoints: [[-18, 0.1, -18], [18, 0.1, -18], [-18, 0.1, 18], [18, 0.1, 18], [0, 0.1, -20]],
  },

  weapons: {
    rifle: {
      name: 'Rifle',
      damage: 26, headMultiplier: 2.4,
      rpm: 600, auto: true,
      magSize: 30, reserveAmmo: 180, reloadTime: 2.1,
      spreadDeg: 1.1, spreadPerShot: 0.34, spreadMax: 4.5, spreadDecay: 5.5,
      range: 120, kickDeg: 0.35,
      viewmodel: {
        offset: [0.17, -0.17, -0.34],
        bobAmount: 0.022, swayAmount: 0.05, recoilKick: 0.05,
        parts: [
          { at: [0, 0, 0], size: [0.07, 0.09, 0.52], material: 'dark' },
          { at: [0, -0.08, 0.06], size: [0.05, 0.14, 0.1], material: 'dark' },
          { at: [0, 0.055, -0.04], size: [0.03, 0.03, 0.2], material: 'metal' },
          { at: [-0.005, -0.1, 0.02], size: [0.09, 0.1, 0.12], material: 'glove' },
          { at: [0.01, -0.07, -0.22], size: [0.1, 0.1, 0.13], material: 'glove' },
        ],
      },
      audio: { fire: 'rifle_fire', reload: 'rifle_reload', empty: 'dry_fire' },
    },
  },

  enemies: {
    runner: {
      name: 'Runner',
      brain: 'charger',
      hp: 60, speed: 3.6, speedJitter: 0.18,
      radius: 0.42, height: 1.75,
      headHeight: 1.55, headRadius: 0.3,
      damage: 12, attackRange: 1.1, attackCooldown: 1.0, attackWindup: 0.34,
      separation: 0.9,
      appearance: {
        gait: 'shamble',
        gaitSpeed: 1.0,
        scaleRange: [0.92, 1.1],
        hueJitter: 0.12,
        parts: [
          { at: [0, 1.05, 0], size: [0.5, 0.7, 0.3], material: 'flesh', bone: 'torso' },
          { at: [0, 1.58, 0], size: [0.28, 0.3, 0.28], material: 'flesh', bone: 'head' },
          { at: [-0.36, 1.12, 0], size: [0.16, 0.6, 0.16], material: 'flesh', bone: 'armL' },
          { at: [0.36, 1.12, 0], size: [0.16, 0.6, 0.16], material: 'flesh', bone: 'armR' },
          { at: [-0.15, 0.35, 0], size: [0.18, 0.72, 0.18], material: 'dark', bone: 'legL' },
          { at: [0.15, 0.35, 0], size: [0.18, 0.72, 0.18], material: 'dark', bone: 'legR' },
        ],
      },
      audio: { attack: 'zombie_attack', death: 'zombie_death' },
    },
  },

  waves: [
    { spawns: { runner: 6 }, spawnInterval: 0.9, maxAlive: 8, breakTime: 6, ammoRefill: 0.35 },
    { spawns: { runner: 12 }, spawnInterval: 0.7, maxAlive: 12, breakTime: 6, ammoRefill: 0.35 },
    { spawns: { runner: 20 }, spawnInterval: 0.5, maxAlive: 18, breakTime: 7, ammoRefill: 0.4 },
  ],

  endlessScaling: { hpMul: 1.12, countMul: 1.18, speedMul: 1.03 },

  upgrades: [
    { id: 'dmg', title: 'Hollow Point', body: '+25% damage', effects: [{ stat: 'damage', mul: 1.25 }], weight: 3 },
    { id: 'mag', title: 'Extended Mag', body: '+40% magazine', effects: [{ stat: 'magSize', mul: 1.4 }], weight: 2 },
    { id: 'spd', title: 'Light Boots', body: '+12% move speed', effects: [{ stat: 'moveSpeed', mul: 1.12 }], weight: 2 },
    { id: 'hp', title: 'Field Dressing', body: '+25 max health, heal 25', effects: [{ stat: 'maxHealth', add: 25 }, { stat: 'healNow', add: 25 }], weight: 2 },
    { id: 'rld', title: 'Fast Hands', body: '-20% reload time', effects: [{ stat: 'reloadTime', mul: 0.8 }], weight: 2 },
    { id: 'ammo', title: 'Bandolier', body: '+90 reserve ammo', effects: [{ stat: 'reserveAmmo', add: 90 }], weight: 2 },
  ],

  upgradeChoices: 3,

  sounds: {
    rifle_fire: { type: 'noise', duration: 0.13, gain: 0.5, attack: 0.001, decay: 0.11, filter: 2400, q: 1.4, pitchJitter: 0.08 },
    rifle_reload: { type: 'click', duration: 0.18, gain: 0.35, freq: 320, pitchJitter: 0.1 },
    dry_fire: { type: 'click', duration: 0.06, gain: 0.3, freq: 900 },
    impact_world: { type: 'noise', duration: 0.09, gain: 0.25, filter: 3800, decay: 0.08, pitchJitter: 0.2 },
    impact_flesh: { type: 'thud', duration: 0.12, gain: 0.3, freq: 180, pitchJitter: 0.2 },
    zombie_attack: { type: 'sweep', duration: 0.35, gain: 0.28, freq: 220, freqEnd: 90, pitchJitter: 0.25 },
    zombie_death: { type: 'sweep', duration: 0.5, gain: 0.3, freq: 190, freqEnd: 55, pitchJitter: 0.3 },
    player_hurt: { type: 'thud', duration: 0.22, gain: 0.4, freq: 140 },
    wave_start: { type: 'tone', duration: 0.6, gain: 0.25, freq: 330, freqEnd: 440 },
    card_taken: { type: 'tone', duration: 0.18, gain: 0.3, freq: 660 },
  },

  hud: {
    accent: '#d8dee6',
    danger: '#d2453a',
    strings: {
      waveStart: 'WAVE {n}',
      waveClear: 'WAVE CLEAR',
      pickUpgrade: 'CHOOSE AN UPGRADE',
      died: 'YOU DIED',
      restart: 'PRESS N TO RESTART',
      reloading: 'RELOADING',
      startPrompt: 'CLICK TO PLAY',
    },
    crosshair: { gap: 5, length: 7, thickness: 2, color: '#e8ecf0', dynamic: true },
  },
};
