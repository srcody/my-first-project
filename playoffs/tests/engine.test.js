import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, rank, analyze, simulate, byeCount, chainFromEspnRule, RULES, DEFAULT_CHAIN } from '../engine.js';
import { demoLeague } from '../demo.js';

/** Build a league from team names and [winner, loser, winnerPts?, loserPts?] results. */
function league(names, results, { remaining = [], divisions = null, playoffTeamCount = 2, chain = DEFAULT_CHAIN } = {}) {
  const id = new Map(names.map((n, i) => [n, i + 1]));
  const teams = names.map((n, i) => ({ id: i + 1, name: n, abbrev: n, divisionId: divisions ? divisions[n] : 0 }));
  const games = results.map(([w, l, wp = 100, lp = 90], k) => ({
    period: k + 1, homeId: id.get(w), awayId: id.get(l), homePts: wp, awayPts: lp, winner: 'HOME',
  }));
  for (const [h, a] of remaining) games.push({ period: 99, homeId: id.get(h), awayId: id.get(a), homePts: 0, awayPts: 0, winner: null });
  const divs = divisions ? [...new Set(Object.values(divisions))].map((d) => ({ id: d, name: `Div ${d}` })) : [];
  return { teams, divisions: divs, games, playoffTeamCount, rules: { chain, playoffTeamCount } };
}

const names = (m, order) => order.map((i) => m.teams[i].name);

test('byes follow bracket size', () => {
  assert.equal(byeCount(4), 0);
  assert.equal(byeCount(6), 2);
  assert.equal(byeCount(8), 0);
  assert.equal(byeCount(10), 6);
});

test('ESPN rule maps to the front of the chain', () => {
  assert.deepEqual(chainFromEspnRule('TOTAL_POINTS_SCORED'), [RULES.PF, RULES.H2H, RULES.DIV, RULES.PA]);
  assert.deepEqual(chainFromEspnRule('H2H_RECORD'), DEFAULT_CHAIN);
});

test('two-way tie goes to head-to-head before points', () => {
  // A and B both 1-1. A beat B but scored fewer points.
  const m = buildModel(league(['A', 'B', 'Y', 'Z'], [['A', 'B', 80, 79], ['B', 'Y', 200, 10], ['Z', 'A', 90, 85], ['Z', 'Y']]));
  const r = rank(m, m.base, m.pf, m.pa);
  assert.deepEqual(names(m, r.order), ['Z', 'A', 'B', 'Y']);
});

test("ESPN's published example: invalid 3-way H2H falls to points, then resets", () => {
  // A, B, D tied. B and D never met, so H2H is invalid: B wins on points.
  // The chain then restarts for A vs D, and D beat A head-to-head.
  const results = [
    ['A', 'B'], ['D', 'A'],
    ['A', 'Z'], ['A', 'Z'], ['Z', 'A'],
    ['B', 'Z'], ['B', 'Z'], ['B', 'Z'], ['Z', 'B'],
    ['D', 'Z'], ['D', 'Z'], ['Z', 'D'], ['Z', 'D'],
  ];
  const m = buildModel(league(['A', 'B', 'D', 'Z'], results));
  const pf = Float64Array.from([825, 918, 720, 0]);
  const r = rank(m, m.base, pf, m.pa);
  assert.deepEqual(names(m, r.order), ['B', 'D', 'A', 'Z']);
});

test('division winners take the top seeds even with a worse record', () => {
  const divisions = { A: 1, B: 1, C: 2, D: 2 };
  // Div 1: A 2-0, B 2-1. Div 2: D 2-3 edges C 2-4. D still outranks B (seed 2 vs 3).
  const results = [['A', 'B'], ['A', 'C'], ['B', 'D'], ['C', 'D'], ['D', 'C'], ['D', 'C'], ['C', 'D'], ['B', 'C']];
  const m = buildModel(league(['A', 'B', 'C', 'D'], results, { divisions }));
  const r = rank(m, m.base, m.pf, m.pa);
  assert.deepEqual(names(m, r.order), ['A', 'D', 'B', 'C']);
});

test('clinched and eliminated with one game left', () => {
  // 2 playoff spots. A 3-0, B 2-1, C 1-2, D 0-3. Last week: A v D, B v C.
  const results = [['A', 'B'], ['A', 'C'], ['A', 'D'], ['B', 'C'], ['B', 'D'], ['C', 'D']];
  const m = buildModel(league(['A', 'B', 'C', 'D'], results, { remaining: [['A', 'D'], ['B', 'C']] }));
  const res = analyze(m);
  assert.equal(res.scenarios, 4);
  const by = (n) => res.teams[m.teams.findIndex((t) => t.name === n)];
  assert.equal(by('A').playoff, 'clinched');
  assert.equal(by('D').playoff, 'eliminated');
  // If C beats B they finish 2-2 with a 1-1 split, so points decide: B is alive, not clinched.
  assert.equal(by('B').playoff, 'alive');
  const bVsC = by('B').games[0];
  assert.equal(bVsC.clinchWithWin, true);
  const total = res.teams.reduce((s, t) => s + t.inShare, 0);
  assert.ok(Math.abs(total - 2) < 1e-9, 'exactly two teams make it in every outcome');
});

test('a points tiebreak that is out of reach counts as settled', () => {
  // B and C will both finish 2-2 if C wins; B is 500 points ahead with one game left.
  const results = [['A', 'B'], ['A', 'C'], ['A', 'D'], ['B', 'C', 600, 100], ['B', 'D', 600, 100], ['C', 'D']];
  const m = buildModel(league(['A', 'B', 'C', 'D'], results, { remaining: [['A', 'D'], ['B', 'C']] }));
  // Each game's score range is 90..600 here, so one game can swing 510 points; set a tighter spread.
  m.swingPerGame = 150;
  const res = analyze(m);
  const B = res.teams[1];
  assert.equal(B.playoff, 'clinched');
  const C = res.teams[2];
  assert.equal(C.playoff, 'eliminated');
});

test('demo league: enumeration and simulation are consistent', () => {
  const m = buildModel(demoLeague());
  const res = analyze(m);
  assert.equal(res.freeGames, 18);
  assert.equal(res.scenarios, 2 ** 18);
  const P = m.rules.playoffTeamCount;
  assert.ok(Math.abs(res.teams.reduce((s, t) => s + t.inShare, 0) - P) < 1e-9);
  for (const t of res.teams) {
    assert.ok(Math.abs(t.seeds.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    if (t.playoff === 'clinched') assert.equal(t.inShare, 1);
    if (t.playoff === 'eliminated') assert.equal(t.inShare, 0);
  }
  const sim = simulate(m, { sims: 4000 });
  assert.ok(Math.abs(sim.reduce((s, t) => s + t.playoff, 0) - P) < 1e-9);
  for (let t = 0; t < m.T; t++) {
    if (res.teams[t].playoff === 'eliminated') assert.equal(sim[t].playoff, 0);
    if (res.teams[t].playoff === 'clinched') assert.equal(sim[t].playoff, 1);
  }
});

test('picks narrow the outcomes', () => {
  const m = buildModel(demoLeague());
  const picks = {};
  for (const g of m.remaining.slice(0, 6)) picks[g.i] = 'H';
  const res = analyze(m, { picks });
  assert.equal(res.freeGames, 12);
  assert.equal(res.scenarios, 4096);
});
