import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, step, pouchWorth, SEA, BED, AIR } from '../sim.js';
import { seeded } from './bot.js';

const DT = 1 / 60;
const empty = () => Object.assign(newGame(340, seeded(1)), { nextAt: Infinity });
const run = (s, secs, hold) => { for (let i = 0; i < secs * 60; i++) step(s, DT, hold); };

test('hold dives, release flies', () => {
  const s = empty();
  run(s, 1, true); assert.ok(s.under);
  run(s, 1.5, false); assert.ok(!s.under && s.y < SEA);
});

test('fish are worth more in one dive, and only once surfaced', () => {
  const s = empty();
  run(s, 1, true); s.pouch = 6; step(s, DT, false);
  assert.equal(s.score, 0);
  run(s, 1.5, false);
  assert.equal(s.score, 21); assert.equal(pouchWorth(6), 21); assert.equal(s.pouch, 0);
});

test('running out of air forces the pelican up even while holding', () => {
  const s = empty();
  let gasped = false, surfaced = false;
  for (let i = 0; i < 60 * (AIR + 3); i++) {
    step(s, DT, true);
    gasped ||= s.gasp; surfaced ||= gasped && !s.under;
    assert.ok(s.y <= BED);
  }
  assert.ok(gasped && surfaced);
});

test('a life ring absorbs one hit', () => {
  const s = empty(); s.ring = true;
  const boat = () => s.things.push({ kind: 'boat', x: s.W * 0.27, y: s.y, y0: s.y, ph: 0 });
  boat(); step(s, DT, false);
  assert.ok(!s.dead && !s.ring);
  s.things = []; run(s, 2, false); boat(); step(s, DT, false);
  assert.ok(s.dead);
});
