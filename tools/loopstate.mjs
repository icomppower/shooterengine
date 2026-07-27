#!/usr/bin/env node
/**
 * Persistent state for the gate-ladder / vision-critic loop.
 *
 * The whole point of writing this to disk instead of keeping it in a chat
 * transcript is resumability: a fresh session (or a fresh agent with no
 * memory of prior rounds) can `load()` this file and pick the loop up
 * exactly where it left off, including the halt-trigger history.
 *
 * State shape (`.harness/state.json`):
 * {
 *   round: number,                      // current round, starts at 1
 *   visionCalls: number,                // cumulative vision-critic invocations
 *   visionCallBudget: number,           // vision_cap threshold
 *   scoreHistory: [                     // one entry per recorded round
 *     { round, scores: { silhouette, lighting, materials, readability, perf }, total, defectCount }
 *   ],
 *   defects: {                          // keyed by defect id
 *     [id]: { first_seen: round, times_seen: number, last_seen: round, description }
 *   },
 *   bestSoFar: { round, total, snapshotRef } | null,
 * }
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const STATE_PATH = path.join(ROOT, '.harness', 'state.json');

const RUBRIC_DIMS = ['silhouette', 'lighting', 'materials', 'readability', 'perf'];

export function defaultState() {
  return {
    round: 1,
    visionCalls: 0,
    visionCallBudget: 12,
    scoreHistory: [],
    defects: {},
    bestSoFar: null,
  };
}

export function load() {
  if (!existsSync(STATE_PATH)) return defaultState();
  try {
    const raw = JSON.parse(readFileSync(STATE_PATH, 'utf8'));
    // Merge over defaults so an older state.json from a previous schema
    // version doesn't crash a newer loopstate.mjs on missing fields.
    return { ...defaultState(), ...raw };
  } catch (err) {
    throw new Error(`loopstate: failed to parse ${STATE_PATH}: ${err.message}`);
  }
}

export function save(st) {
  mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  writeFileSync(STATE_PATH, JSON.stringify(st, null, 2) + '\n');
}

function totalScore(scores) {
  let sum = 0, n = 0;
  for (const dim of RUBRIC_DIMS) {
    if (typeof scores[dim] === 'number') { sum += scores[dim]; n++; }
  }
  return n > 0 ? sum / n : 0;
}

/**
 * Record one round's critic result and advance the round counter.
 * `scores` — partial map over RUBRIC_DIMS, e.g. { silhouette: 0.8, lighting: 0.6, ... }
 * `defects` — array of { id, description }, one entry per distinct defect seen this round.
 */
export function recordRound(st, { scores, defects, visionCallsUsed = 1, snapshotRef = null }) {
  const round = st.round;
  const total = totalScore(scores);

  st.scoreHistory.push({ round, scores: { ...scores }, total, defectCount: defects.length });
  st.visionCalls += visionCallsUsed;

  for (const d of defects) {
    const existing = st.defects[d.id];
    if (existing) {
      existing.times_seen += 1;
      existing.last_seen = round;
      existing.description = d.description ?? existing.description;
    } else {
      st.defects[d.id] = { first_seen: round, times_seen: 1, last_seen: round, description: d.description ?? '' };
    }
  }

  if (!st.bestSoFar || total > st.bestSoFar.total) {
    st.bestSoFar = { round, total, snapshotRef };
  }

  st.round = round + 1;
  return st;
}

/**
 * Evaluate halt triggers in priority order and return the FIRST that fires,
 * or null if the loop should keep going. Order matters: e.g. a round that is
 * both a regression AND over the round cap reports 'regression', because
 * that's the more actionable diagnosis for whoever reads the state next.
 */
export function checkExits(st) {
  const h = st.scoreHistory;

  // 1. regression — score or defect count worse 2 rounds running.
  if (h.length >= 3) {
    const [a, b, c] = h.slice(-3);
    const scoreWorse = c.total < b.total && b.total < a.total;
    const defectsWorse = c.defectCount > b.defectCount && b.defectCount > a.defectCount;
    if (scoreWorse || defectsWorse) {
      return { trigger: 'regression', detail: { rounds: [a.round, b.round, c.round], scores: [a.total, b.total, c.total], defectCounts: [a.defectCount, b.defectCount, c.defectCount] } };
    }
  }

  // 2. oscillation — the same defect id has times_seen >= 3.
  for (const [id, d] of Object.entries(st.defects)) {
    if (d.times_seen >= 3) {
      return { trigger: 'oscillation', detail: { defectId: id, timesSeen: d.times_seen } };
    }
  }

  // 3. plateau — total score delta < 0.15 for 2 consecutive rounds.
  if (h.length >= 3) {
    const [a, b, c] = h.slice(-3);
    const d1 = Math.abs(b.total - a.total);
    const d2 = Math.abs(c.total - b.total);
    if (d1 < 0.15 && d2 < 0.15) {
      return { trigger: 'plateau', detail: { deltas: [d1, d2], rounds: [a.round, b.round, c.round] } };
    }
  }

  // 4. round_cap — round > 3.
  if (st.round > 3) {
    return { trigger: 'round_cap', detail: { round: st.round } };
  }

  // 5. vision_cap — vision calls over budget.
  if (st.visionCalls > st.visionCallBudget) {
    return { trigger: 'vision_cap', detail: { visionCalls: st.visionCalls, budget: st.visionCallBudget } };
  }

  return null;
}

// ---------------------------------------------------------------------------
// CLI: `node tools/loopstate.mjs [show|reset|check]`
// ---------------------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2] ?? 'show';
  const st = load();

  if (cmd === 'reset') {
    save(defaultState());
    console.log(`loopstate: reset ${STATE_PATH}`);
  } else if (cmd === 'check') {
    const exit = checkExits(st);
    console.log(exit ? `HALT: ${exit.trigger} — ${JSON.stringify(exit.detail)}` : 'no halt trigger fired');
    process.exit(exit ? 1 : 0);
  } else {
    console.log(JSON.stringify(st, null, 2));
  }
}
