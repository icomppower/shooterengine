/**
 * Wave state machine and the upgrade card system.
 *
 * ready -> wave -> break -> wave -> ... -> dead
 *
 * The break phase is where the run's difficulty is actually tuned: ammo comes
 * back, a card is taken, and the player gets to reposition. Shortening it is the
 * fastest way to make the game harder, and lengthening it is the fastest way to
 * make it boring.
 */

import { v3, type V3 } from './math.js';
import { spawnEnemy, aliveCount } from './enemies.js';
import { refreshWeaponMods } from './weapons.js';
import type { Input, SimState } from './world.js';
import type { UpgradeCardDecl, WaveDecl } from '../types.js';

const toV3 = (a: readonly [number, number, number]): V3 => v3(a[0], a[1], a[2]);

/** Wave `i` (0-based), synthesised past the end of the declared table. */
export function waveAt(s: SimState, i: number): WaveDecl {
  const table = s.data.waves;
  if (i < table.length) return table[i];

  const last = table[table.length - 1];
  const sc = s.data.endlessScaling;
  if (!sc) return last;

  const over = i - table.length + 1;
  const mul = Math.pow(sc.countMul, over);
  const spawns: Record<string, number> = {};
  for (const [k, n] of Object.entries(last.spawns)) spawns[k] = Math.max(1, Math.round(n * mul));

  return {
    ...last,
    spawns,
    // Escalate pressure by compressing the spawn interval too, with a floor so
    // late waves do not become one instantaneous dump.
    spawnInterval: Math.max(0.12, last.spawnInterval * Math.pow(0.94, over)),
    maxAlive: Math.min(90, Math.round(last.maxAlive * Math.pow(1.06, over))),
    // Ammo scales with enemy COUNT only — deliberately not with HP.
    //
    // A flat refill is wrong: rounds-needed grows as count*hp compounding, so a
    // constant fraction falls behind exponentially and the run becomes quietly
    // unwinnable rather than progressively harder. But scaling by the full
    // count*hp is equally wrong in the other direction — it hands out ammo as
    // fast as demand grows, and scarcity disappears entirely.
    //
    // Tracking count alone leaves a deficit that widens as hpMul per wave. That
    // is the intended shape: comfortable early, tight in the midgame, and
    // eventually forcing the sidearm no matter how well the player shoots.
    ammoRefill: (last.ammoRefill ?? 0) * Math.pow(sc.countMul, over),
  };
}

function buildQueue(s: SimState, w: WaveDecl): string[] {
  const q: string[] = [];
  for (const [type, count] of Object.entries(w.spawns)) {
    if (!s.data.enemies[type]) continue;
    for (let i = 0; i < count; i++) q.push(type);
  }
  // Shuffle so the wave does not arrive sorted by archetype, which telegraphs
  // the whole wave from the first spawn.
  for (let i = q.length - 1; i > 0; i--) {
    const j = s.rng.int(i + 1);
    [q[i], q[j]] = [q[j], q[i]];
  }
  return q;
}

export function startWave(s: SimState, index: number): void {
  s.wave.index = index;
  s.wave.phase = 'wave';
  s.wave.queue = buildQueue(s, waveAt(s, index));
  s.wave.spawnTimer = 0;
  s.wave.killsThisWave = 0;
  s.wave.offered = [];
  s.events.push({ t: 'waveStart', index });
}

/** Spawn point furthest from the player, so enemies do not appear in their face. */
function pickSpawn(s: SimState): V3 {
  const pts = s.data.environment.spawnPoints;
  if (pts.length === 0) return toV3(s.data.environment.playerSpawn);

  const p = s.player.cap;
  // Rank by distance, then pick randomly from the far half. Pure furthest-first
  // makes every wave arrive from the same corner.
  const ranked = pts
    .map((pt) => ({ pt, d: Math.hypot(pt[0] - p.x, pt[2] - p.z) }))
    .sort((a, b) => b.d - a.d);
  const pool = ranked.slice(0, Math.max(1, Math.ceil(ranked.length / 2)));
  return toV3(s.rng.pick(pool).pt);
}

// ---------------------------------------------------------------------------
// Upgrade cards
// ---------------------------------------------------------------------------

function eligibleCards(s: SimState): UpgradeCardDecl[] {
  return s.data.upgrades.filter((c) => {
    if (c.maxStacks === undefined) return true;
    return (s.wave.taken[c.id] ?? 0) < c.maxStacks;
  });
}

function offerCards(s: SimState): void {
  const n = s.data.upgradeChoices ?? 3;
  const pool = eligibleCards(s);
  const picked: UpgradeCardDecl[] = [];

  while (picked.length < n && picked.length < pool.length) {
    const c = s.rng.weighted(pool, (x) => x.weight ?? 1);
    if (!picked.includes(c)) picked.push(c);
  }

  s.wave.offered = picked.map((c) => c.id);
  if (s.wave.offered.length > 0) s.events.push({ t: 'cardsOffered', ids: [...s.wave.offered] });
}

export function takeCard(s: SimState, id: string): void {
  const card = s.data.upgrades.find((c) => c.id === id);
  if (!card || !s.wave.offered.includes(id)) return;

  const p = s.player;
  for (const eff of card.effects) {
    switch (eff.stat) {
      case 'damage': p.mods.damage *= eff.mul; break;
      case 'fireRate': p.mods.fireRate *= eff.mul; break;
      case 'magSize': p.mods.magSize *= eff.mul; break;
      case 'reloadTime': p.mods.reloadTime *= eff.mul; break;
      case 'spread': p.mods.spread *= eff.mul; break;
      case 'moveSpeed': p.mods.moveSpeed *= eff.mul; break;
      case 'headMultiplier': p.mods.headMultiplier *= eff.mul; break;
      case 'maxHealth':
        p.maxHealth += eff.add;
        p.health += eff.add;
        break;
      case 'healNow':
        p.health = Math.min(p.maxHealth, p.health + eff.add);
        break;
      case 'reserveAmmo': {
        // Goes to the slots that actually consume reserve. Handing extra rounds
        // to an infinite-reserve sidearm would make the card a dud whenever the
        // player happened to be holding it.
        const finite = s.slots.filter((w) => !w.decl.infiniteReserve);
        for (const w of finite) w.reserve += Math.round(eff.add / Math.max(1, finite.length));
        break;
      }
    }
  }

  s.wave.taken[id] = (s.wave.taken[id] ?? 0) + 1;
  s.wave.offered = [];
  refreshWeaponMods(s);
  s.events.push({ t: 'cardTaken', id });
}

// ---------------------------------------------------------------------------
// Step
// ---------------------------------------------------------------------------

export function stepWaves(s: SimState, input: Input, dt: number): void {
  const w = s.wave;

  switch (w.phase) {
    case 'ready':
      // The run starts on the player's first input, not on a timer, so a
      // freeze-frame capture never begins mid-spawn.
      if (input.fire || input.forward !== 0 || input.right !== 0) startWave(s, 0);
      return;

    case 'wave': {
      const decl = waveAt(s, w.index);

      if (w.queue.length > 0) {
        w.spawnTimer -= dt;
        if (w.spawnTimer <= 0 && aliveCount(s) < decl.maxAlive) {
          const type = w.queue.shift()!;
          spawnEnemy(s, type, pickSpawn(s));
          w.spawnTimer = decl.spawnInterval;
        }
      } else if (aliveCount(s) === 0) {
        // Victory. A game is finite unless it declares `endlessScaling`; that
        // one field is what distinguishes a campaign with a summit from an
        // endless mode, and the campaign is the default.
        if (!s.data.endlessScaling && w.index + 1 >= s.data.waves.length) {
          w.phase = 'won';
          s.runTime = s.time;
          s.events.push({ t: 'waveEnd', index: w.index });
          s.events.push({ t: 'runWon', waves: s.data.waves.length, kills: w.totalKills, time: s.time });
          return;
        }
        w.phase = 'break';
        w.breakTimer = decl.breakTime;
        s.events.push({ t: 'waveEnd', index: w.index });

        if (decl.ammoRefill) {
          // Refill every slot, not just the active one. Refilling only what the
          // player happens to be holding would punish ending a wave on the
          // sidearm, which is exactly when they most need the rifle topped up.
          for (const slot of s.slots) {
            if (slot.decl.infiniteReserve) continue;
            slot.reserve += Math.round(slot.decl.reserveAmmo * decl.ammoRefill);
          }
        }

        if (decl.healRefill) {
          s.player.health = Math.min(
            s.player.maxHealth,
            s.player.health + s.player.maxHealth * decl.healRefill,
          );
        }
        offerCards(s);
      }
      return;
    }

    case 'break': {
      if (input.pickCard >= 0 && input.pickCard < w.offered.length) {
        takeCard(s, w.offered[input.pickCard]);
      }

      w.breakTimer -= dt;
      // The break does not end while a card is still on the table — a timer
      // that skips the player's upgrade is pure frustration.
      if (w.breakTimer <= 0 && w.offered.length === 0) startWave(s, w.index + 1);
      return;
    }

    case 'dead':
    case 'won':
      return;
  }
}
