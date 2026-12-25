import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, step, pouchWorth } from '../sim.js';

const DT = 1 / 60;
export const seeded = a => () => {
  a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296;
};

// Beam search over hold/release: if it can always live, no layout is unfair.
function autopilot(s) {
  const clone = q => ({ ...q, things: q.things.map(o => ({ ...o })), events: [], nextAt: Infinity });
  let beam = [{ q: clone(s) }];
  for (let d = 0; d < 13; d++) {
    const next = new Map();
    for (const b of beam) for (const hold of [true, false]) {
      const q = clone(b.q);
      for (let i = 0; i < 9 && !q.dead; i++) step(q, DT, hold);
      if (q.dead) continue;
      const key = `${q.y / 14 | 0},${q.vy / 90 | 0},${q.gasp},${q.air * 2 | 0}`, val = q.score + pouchWorth(q.pouch) * 0.8 - (q.under && q.air < 1.3 ? 200 : 0);
      if (!next.has(key) || next.get(key).val < val) next.set(key, { q, val, first: b.first ?? hold });
    }
    if (!next.size) break;
    beam = [...next.values()].sort((a, b) => b.val - a.val).slice(0, 60);
  }
  return beam[0].first ?? false;
}

export function survives(W, seeds) {
  for (const seed of seeds) test(`a careful player can survive 150 s: width ${W}, seed ${seed}`, () => {
    const s = newGame(W, seeded(seed));
    while (!s.dead && s.t < 150) {
      const hold = autopilot(s);
      for (let i = 0; i < 9; i++) step(s, DT, hold);
    }
    const by = s.events.find(e => e.type === 'dead')?.by;
    assert.ok(!s.dead, `died at ${s.t.toFixed(1)}s to ${by}, y=${s.y | 0} air=${s.air.toFixed(1)}, near ${JSON.stringify(s.things.filter(o => o.x < W).map(o => [o.kind, o.x | 0, o.y | 0]))}`);
  });
}
