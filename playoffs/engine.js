// Playoff scenario engine.
//
// Seeding follows ESPN's documented procedure for H2H points leagues:
//   1. Division winners take the top seeds (skipped when there are no divisions).
//   2. Everyone else is ordered by winning percentage.
//   3. Teams with the same winning percentage are seeded one at a time. For each
//      seed the chain restarts: H2H record among the tied teams (only valid when
//      every tied team played every other one the same number of times), Points
//      For, intra-division record, Points Against (more is better), coin flip.
//
// Win/loss outcomes of the remaining games are enumerated exactly. Points of
// games not yet played are unknown, so whenever a points tiebreaker decides a
// seed, the engine checks whether the gap between the teams can still be closed
// and, if so, marks the result as "depends on points" instead of calling it.

export const RULES = {
  H2H: 'H2H',
  PF: 'POINTS_FOR',
  DIV: 'DIVISION_RECORD',
  PA: 'POINTS_AGAINST',
};

export const RULE_LABELS = {
  [RULES.H2H]: 'Head-to-head record',
  [RULES.PF]: 'Points for',
  [RULES.DIV]: 'Division record',
  [RULES.PA]: 'Points against',
};

export const DEFAULT_CHAIN = [RULES.H2H, RULES.PF, RULES.DIV, RULES.PA];

const EPS = 1e-9;

/** Number of first-round byes for a bracket of `playoffTeams` teams. */
export function byeCount(playoffTeams) {
  if (playoffTeams < 2) return 0;
  const size = 2 ** Math.ceil(Math.log2(playoffTeams));
  return size - playoffTeams;
}

/** Map an ESPN `playoffSeedingRule` value onto a full tiebreaker chain. */
export function chainFromEspnRule(rule) {
  const r = String(rule || '').toUpperCase();
  let first = RULES.H2H;
  if (r.includes('AGAINST')) first = RULES.PA;
  else if (r.includes('DIVISION')) first = RULES.DIV;
  else if (r.includes('POINT')) first = RULES.PF;
  return [first, ...DEFAULT_CHAIN.filter((x) => x !== first)];
}

/**
 * Build the internal model from a normalized league:
 * {
 *   name, season, playoffTeamCount,
 *   teams: [{ id, name, abbrev, owner, divisionId, logo }],
 *   divisions: [{ id, name }],
 *   games: [{ period, homeId, awayId, homePts, awayPts, winner: 'HOME'|'AWAY'|'TIE'|null }],
 *   rules: { chain: [...], divisionWinnersTopSeeds: bool, playoffTeamCount, byes }
 * }
 * `games` holds regular-season games only. winner === null means not yet final.
 */
export function buildModel(league) {
  const teams = league.teams;
  const T = teams.length;
  const idx = new Map(teams.map((t, i) => [t.id, i]));
  const divisions = league.divisions || [];
  const divIndex = new Map(divisions.map((d, i) => [d.id, i]));
  const divOf = teams.map((t) => (divIndex.has(t.divisionId) ? divIndex.get(t.divisionId) : -1));
  const rules = {
    chain: league.rules?.chain?.length ? league.rules.chain : DEFAULT_CHAIN,
    divisionWinnersTopSeeds: league.rules?.divisionWinnersTopSeeds ?? divisions.length > 1,
    playoffTeamCount: Math.min(T, league.rules?.playoffTeamCount ?? league.playoffTeamCount ?? 4),
  };
  rules.byes = league.rules?.byes ?? byeCount(rules.playoffTeamCount);
  const useDivisions = divisions.length > 1 && rules.divisionWinnersTopSeeds && divOf.every((d) => d >= 0);

  const base = newState(T);
  const pf = new Float64Array(T);
  const pa = new Float64Array(T);
  const scores = teams.map(() => []);
  const remaining = [];
  let minScore = Infinity;
  let maxScore = -Infinity;

  for (const g of league.games) {
    const h = idx.get(g.homeId);
    const a = idx.get(g.awayId);
    if (h === undefined || a === undefined) continue; // byes / unknown teams
    const sameDiv = divOf[h] >= 0 && divOf[h] === divOf[a];
    if (g.winner) {
      const x = g.winner === 'HOME' ? 1 : g.winner === 'AWAY' ? 0 : 0.5;
      applyResult(base, T, h, a, x, sameDiv, 1);
      pf[h] += g.homePts; pa[h] += g.awayPts;
      pf[a] += g.awayPts; pa[a] += g.homePts;
      scores[h].push(g.homePts); scores[a].push(g.awayPts);
      minScore = Math.min(minScore, g.homePts, g.awayPts);
      maxScore = Math.max(maxScore, g.homePts, g.awayPts);
    } else {
      remaining.push({ i: remaining.length, period: g.period, h, a, sameDiv, homeLive: g.homeLive ?? null, awayLive: g.awayLive ?? null });
    }
  }

  // Scoring model: league mean and spread, with each team's mean shrunk toward it.
  const all = scores.flat();
  const leagueMean = all.length ? all.reduce((s, x) => s + x, 0) / all.length : 100;
  const leagueSd = all.length > 1
    ? Math.sqrt(all.reduce((s, x) => s + (x - leagueMean) ** 2, 0) / (all.length - 1))
    : 25;
  const SHRINK = 3;
  const mean = scores.map((s) => (s.reduce((a, b) => a + b, 0) + SHRINK * leagueMean) / (s.length + SHRINK));
  const remCount = new Int32Array(T);
  for (const g of remaining) { remCount[g.h]++; remCount[g.a]++; }
  const projPF = Float64Array.from(pf, (v, i) => v + mean[i] * remCount[i]);
  const projPA = Float64Array.from(pa);
  for (const g of remaining) { projPA[g.h] += mean[g.a]; projPA[g.a] += mean[g.h]; }

  const swingPerGame = Number.isFinite(maxScore) && maxScore > minScore ? maxScore - minScore : 150;

  const members = useDivisions ? divisions.map((_, d) => teams.map((_, i) => i).filter((i) => divOf[i] === d)) : [];
  const gamesOf = teams.map(() => []);
  for (const g of remaining) { gamesOf[g.h].push([g.i, 0]); gamesOf[g.a].push([g.i, 1]); }

  return {
    T, teams, divisions, divOf, useDivisions, members, rules,
    base, pf, pa, projPF, projPA, remaining, remCount, gamesOf,
    mean, leagueMean, leagueSd: Math.max(leagueSd, 1), swingPerGame,
  };
}

function newState(T) {
  return {
    w: new Float64Array(T), gp: new Int32Array(T),
    divW: new Float64Array(T), divGp: new Int32Array(T),
    h2hW: new Float64Array(T * T), h2hG: new Int32Array(T * T),
  };
}

function copyState(s) {
  return {
    w: s.w.slice(), gp: s.gp.slice(), divW: s.divW.slice(), divGp: s.divGp.slice(),
    h2hW: s.h2hW.slice(), h2hG: s.h2hG.slice(),
  };
}

function copyInto(dst, src) {
  dst.w.set(src.w); dst.gp.set(src.gp); dst.divW.set(src.divW); dst.divGp.set(src.divGp);
  dst.h2hW.set(src.h2hW); dst.h2hG.set(src.h2hG);
}

/** Add (sign=1) or remove (sign=-1) a result. x = home share of the win (1, 0 or 0.5). */
function applyResult(s, T, h, a, x, sameDiv, sign) {
  s.w[h] += sign * x; s.w[a] += sign * (1 - x);
  s.gp[h] += sign; s.gp[a] += sign;
  s.h2hW[h * T + a] += sign * x; s.h2hW[a * T + h] += sign * (1 - x);
  s.h2hG[h * T + a] += sign; s.h2hG[a * T + h] += sign;
  if (sameDiv) {
    s.divW[h] += sign * x; s.divW[a] += sign * (1 - x);
    s.divGp[h] += sign; s.divGp[a] += sign;
  }
}

/** Switch a game from a home win to an away win (dir=1) or back (dir=-1). */
function flipResult(s, T, g, dir) {
  const { h, a, sameDiv } = g;
  s.w[h] -= dir; s.w[a] += dir;
  s.h2hW[h * T + a] -= dir; s.h2hW[a * T + h] += dir;
  if (sameDiv) { s.divW[h] -= dir; s.divW[a] += dir; }
}

/**
 * Make a seeding function for this league. It reuses its buffers, so the
 * object it returns is overwritten by the next call.
 *
 * rankFn(state, pf, pa, groups) -> { order, seedOf (1-based), divWinner }
 * pf/pa: the points totals to break ties with. When `groups` is an array, every
 * seed decided by points (or a coin flip) is recorded in it.
 */
export function makeRanker(model) {
  const { T, rules } = model;
  const chain = rules.chain;
  const pct = new Float64Array(T);
  const order = new Int32Array(T);
  const seedOf = new Int32Array(T);
  const divWinner = new Uint8Array(T);
  const sortBuf = new Int32Array(T);
  const all = Int32Array.from({ length: T }, (_, i) => i);
  const D = model.useDivisions ? model.members.length : 0;
  const members = model.members.map((m) => Int32Array.from(m));
  const winners = new Int32Array(D);
  const rest = new Int32Array(Math.max(0, T - D));
  const result = { order, seedOf, divWinner };
  let s, pf, pa, groups, outPos;

  function h2hValid(rem) {
    let k = -1;
    for (let x = 0; x < rem.length; x++) {
      for (let y = x + 1; y < rem.length; y++) {
        const n = s.h2hG[rem[x] * T + rem[y]];
        if (n === 0) return false;
        if (k === -1) k = n; else if (n !== k) return false;
      }
    }
    return true;
  }

  function pickTop(rem, tag) {
    let cand = rem;
    let entry = null;
    const done = (t) => { if (entry) entry.picked = t; return t; };
    for (const rule of chain) {
      let keys;
      if (rule === RULES.H2H) {
        if (!h2hValid(rem)) continue;
        keys = cand.map((i) => {
          let w = 0, g = 0;
          for (const j of rem) { if (j !== i) { w += s.h2hW[i * T + j]; g += s.h2hG[i * T + j]; } }
          return g ? w / g : 0;
        });
      } else if (rule === RULES.PF) keys = cand.map((i) => pf[i]);
      else if (rule === RULES.PA) keys = cand.map((i) => pa[i]);
      else if (rule === RULES.DIV) keys = cand.map((i) => (s.divGp[i] ? s.divW[i] / s.divGp[i] : 0));
      else continue;
      let max = -Infinity;
      for (const k of keys) if (k > max) max = k;
      const pts = rule === RULES.PF || rule === RULES.PA;
      const tol = pts ? 1e-6 : EPS;
      const next = cand.filter((_, n) => keys[n] >= max - tol);
      if (groups && !entry && pts && next.length < cand.length) {
        entry = { tag, rule, cand: cand.slice() };
        groups.push(entry);
      }
      cand = next;
      if (cand.length === 1) return done(cand[0]);
    }
    if (groups && !entry) { entry = { tag, rule: 'COIN', cand: cand.slice() }; groups.push(entry); }
    return done(cand[0]);
  }

  /** Sort `list` by win% (ties broken) and append it to `order`. */
  function orderList(list, tag) {
    const n = list.length;
    for (let i = 0; i < n; i++) {
      const v = list[i];
      let j = i - 1;
      while (j >= 0 && (pct[sortBuf[j]] < pct[v] - EPS || (Math.abs(pct[sortBuf[j]] - pct[v]) < EPS && sortBuf[j] > v))) {
        sortBuf[j + 1] = sortBuf[j]; j--;
      }
      sortBuf[j + 1] = v;
    }
    for (let k = 0; k < n;) {
      let e = k + 1;
      while (e < n && Math.abs(pct[sortBuf[e]] - pct[sortBuf[k]]) < EPS) e++;
      if (e - k === 1) order[outPos++] = sortBuf[k];
      else {
        const rem = Array.from(sortBuf.subarray(k, e));
        while (rem.length > 1) {
          const t = pickTop(rem, tag);
          order[outPos++] = t;
          rem.splice(rem.indexOf(t), 1);
        }
        order[outPos++] = rem[0];
      }
      k = e;
    }
  }

  /** The team that would be seeded first among `list`. */
  function best(list, tag) {
    let max = -Infinity;
    for (const i of list) if (pct[i] > max) max = pct[i];
    const top = [];
    for (const i of list) if (pct[i] >= max - EPS) top.push(i);
    return top.length === 1 ? top[0] : pickTop(top, tag);
  }

  return function rankFn(state, pfArr, paArr, grp = null) {
    s = state; pf = pfArr; pa = paArr; groups = grp; outPos = 0;
    for (let i = 0; i < T; i++) pct[i] = s.gp[i] ? s.w[i] / s.gp[i] : 0;
    divWinner.fill(0);
    if (D) {
      for (let d = 0; d < D; d++) { winners[d] = best(members[d], 'div'); divWinner[winners[d]] = 1; }
      let r = 0;
      for (let i = 0; i < T; i++) if (!divWinner[i]) rest[r++] = i;
      orderList(winners, 'top');
      orderList(rest, 'wc');
    } else {
      orderList(all, 'all');
    }
    for (let k = 0; k < T; k++) seedOf[order[k]] = k + 1;
    return result;
  };
}

/** Seed every team once (convenience wrapper; returns fresh arrays). */
export function rank(model, s, pf, pa, groups = null) {
  const r = makeRanker(model)(s, pf, pa, groups);
  return { order: Array.from(r.order), seedOf: r.seedOf.slice(), divWinner: r.divWinner.slice() };
}

/**
 * Mark which teams' playoff/bye/division status could flip because a points
 * tiebreaker (or coin flip) is not settled yet. For each such tiebreaker the
 * season is re-seeded with it going the other way, and any team whose status
 * changes in that alternate world is marked.
 */
function sensitivity(model, ctx, s, r, groups, out) {
  const { T, rules, remCount, swingPerGame } = model;
  out.inS.fill(0); out.byeS.fill(0); out.divS.fill(0); out.seedS.fill(0);
  if (!groups.length) return;
  const P = rules.playoffTeamCount, B = rules.byes;
  const mark = (seedOf2, div2) => {
    for (let i = 0; i < T; i++) {
      const a = r.seedOf[i], b = seedOf2[i];
      if (a !== b) out.seedS[i] = 1;
      if ((a <= P) !== (b <= P)) out.inS[i] = 1;
      if ((a <= B) !== (b <= B)) out.byeS[i] = 1;
      if (r.divWinner[i] !== div2[i]) out.divS[i] = 1;
    }
  };
  for (const g of groups) {
    const t = g.picked;
    const cur = g.rule === RULES.PA ? model.pa : model.pf;
    for (const u of g.cand) {
      if (u === t) continue;
      if (g.rule === 'COIN') {
        const seedOf = r.seedOf.slice(); const divWinner = r.divWinner.slice();
        [seedOf[t], seedOf[u]] = [seedOf[u], seedOf[t]];
        [divWinner[t], divWinner[u]] = [divWinner[u], divWinner[t]];
        mark(seedOf, divWinner);
        continue;
      }
      const swing = Math.max(remCount[t], remCount[u]) * swingPerGame;
      if (Math.abs(cur[t] - cur[u]) > swing + 1e-6) continue; // gap can no longer be closed
      ctx.pf2.set(model.projPF); ctx.pa2.set(model.projPA);
      if (g.rule === RULES.PF) ctx.pf2[u] = ctx.pf2[t] + 1; else ctx.pa2[u] = ctx.pa2[t] + 1;
      const r2 = ctx.alt(s, ctx.pf2, ctx.pa2);
      mark(r2.seedOf, r2.divWinner);
    }
  }
}

function stateWithPicks(model, picks) {
  const s = copyState(model.base);
  for (const g of model.remaining) {
    const p = picks[g.i];
    if (p === 'H' || p === 'A') applyResult(s, model.T, g.h, g.a, p === 'H' ? 1 : 0, g.sameDiv, 1);
  }
  return s;
}

/**
 * Enumerate every win/loss outcome of the unpicked remaining games (or a random
 * sample of them when there are too many) and tally what happens to each team.
 * picks: { [gameIndex]: 'H' | 'A' } fixes the result of a game.
 */
export function analyze(model, { picks = {}, maxExactGames = 20, samples = 1 << 18, onProgress, seed = 1 } = {}) {
  const { T, rules } = model;
  const P = rules.playoffTeamCount, B = rules.byes;
  const s = stateWithPicks(model, picks);
  const free = model.remaining.filter((g) => picks[g.i] !== 'H' && picks[g.i] !== 'A');
  const N = free.length;
  for (const g of free) applyResult(s, T, g.h, g.a, 1, g.sameDiv, 1); // start: all home wins
  const bits = new Uint8Array(N); // 0 = home win, 1 = away win
  const freePos = new Map(free.map((g, k) => [g.i, k]));
  const teamFree = Array.from({ length: T }, (_, t) => model.gamesOf[t]
    .filter(([gi]) => freePos.has(gi)).map(([gi, side]) => [freePos.get(gi), side]));

  const exact = N <= maxExactGames;
  const total = exact ? 2 ** N : samples;

  const z = () => new Float64Array(T);
  const acc = {
    inClean: z(), outClean: z(), inProj: z(),
    byeClean: z(), noByeClean: z(), byeProj: z(),
    divClean: z(), noDivClean: z(), divProj: z(),
    seedMin: new Int32Array(T).fill(T + 1), seedMax: new Int32Array(T),
    seedCount: new Float64Array(T * (T + 1)), seedSensEver: new Uint8Array(T),
    woTotal: z(), woInClean: z(), woOutClean: z(),
    sideTotal: new Float64Array(N * 2),
    sideInClean: new Float64Array(N * 2 * T), sideOutClean: new Float64Array(N * 2 * T),
    sideInProj: new Float64Array(N * 2 * T),
  };
  const sens = { inS: new Uint8Array(T), byeS: new Uint8Array(T), divS: new Uint8Array(T), seedS: new Uint8Array(T) };
  const groups = [];
  const main = makeRanker(model);
  const ctx = { alt: makeRanker(model), pf2: new Float64Array(T), pa2: new Float64Array(T) };

  const evaluate = () => {
    groups.length = 0;
    const r = main(s, model.projPF, model.projPA, groups);
    sensitivity(model, ctx, s, r, groups, sens);
    for (let k = 0; k < N; k++) acc.sideTotal[k * 2 + bits[k]]++;
    for (let t = 0; t < T; t++) {
      const seed = r.seedOf[t];
      const isIn = seed <= P, isBye = seed <= B, isDiv = r.divWinner[t] === 1;
      const inC = isIn && !sens.inS[t], outC = !isIn && !sens.inS[t];
      if (inC) acc.inClean[t]++; else if (outC) acc.outClean[t]++;
      if (isIn) acc.inProj[t]++;
      if (isBye && !sens.byeS[t]) acc.byeClean[t]++; else if (!isBye && !sens.byeS[t]) acc.noByeClean[t]++;
      if (isBye) acc.byeProj[t]++;
      if (isDiv && !sens.divS[t]) acc.divClean[t]++; else if (!isDiv && !sens.divS[t]) acc.noDivClean[t]++;
      if (isDiv) acc.divProj[t]++;
      if (seed < acc.seedMin[t]) acc.seedMin[t] = seed;
      if (seed > acc.seedMax[t]) acc.seedMax[t] = seed;
      acc.seedCount[t * (T + 1) + seed]++;
      if (sens.seedS[t]) acc.seedSensEver[t] = 1;
      let wonOut = true;
      for (const [k, side] of teamFree[t]) if (bits[k] !== side) { wonOut = false; break; }
      if (wonOut) { acc.woTotal[t]++; if (inC) acc.woInClean[t]++; if (outC) acc.woOutClean[t]++; }
      for (let k = 0; k < N; k++) {
        const o = (k * 2 + bits[k]) * T + t;
        if (inC) acc.sideInClean[o]++; else if (outC) acc.sideOutClean[o]++;
        if (isIn) acc.sideInProj[o]++;
      }
    }
  };

  const progressEvery = Math.max(1, Math.floor(total / 50));
  if (exact) {
    for (let k = 0; k < total; k++) {
      if (k > 0) {
        let b = 0;
        while (((k >> b) & 1) === 0) b++;
        const dir = bits[b] ? -1 : 1;
        flipResult(s, T, free[b], dir);
        bits[b] ^= 1;
      }
      evaluate();
      if (onProgress && k % progressEvery === 0) onProgress(k / total);
    }
  } else {
    const rnd = mulberry32(seed);
    for (let k = 0; k < total; k++) {
      for (let b = 0; b < N; b++) {
        const want = rnd() < 0.5 ? 0 : 1;
        if (want !== bits[b]) { flipResult(s, T, free[b], want ? 1 : -1); bits[b] = want; }
      }
      evaluate();
      if (onProgress && k % progressEvery === 0) onProgress(k / total);
    }
  }

  const teams = [];
  for (let t = 0; t < T; t++) {
    const seeds = Array.from(acc.seedCount.subarray(t * (T + 1) + 1, (t + 1) * (T + 1)));
    const games = teamFree[t].map(([k, side]) => {
      const g = free[k];
      const win = k * 2 + side, loss = k * 2 + (1 - side);
      return {
        game: g.i, period: g.period, opponent: side === 0 ? g.a : g.h,
        ifWin: rate(acc.sideInProj[win * T + t], acc.sideTotal[win]),
        ifLoss: rate(acc.sideInProj[loss * T + t], acc.sideTotal[loss]),
        clinchWithWin: acc.sideTotal[win] > 0 && acc.sideInClean[win * T + t] === acc.sideTotal[win],
        eliminatedWithLoss: acc.sideTotal[loss] > 0 && acc.sideOutClean[loss * T + t] === acc.sideTotal[loss],
      };
    });
    // Other teams' games, ranked by how much this team cares about them.
    const rooting = [];
    for (let k = 0; k < N; k++) {
      const g = free[k];
      if (g.h === t || g.a === t) continue;
      const pH = rate(acc.sideInProj[(k * 2) * T + t], acc.sideTotal[k * 2]);
      const pA = rate(acc.sideInProj[(k * 2 + 1) * T + t], acc.sideTotal[k * 2 + 1]);
      const clinchH = acc.sideTotal[k * 2] > 0 && acc.sideInClean[(k * 2) * T + t] === acc.sideTotal[k * 2];
      const clinchA = acc.sideTotal[k * 2 + 1] > 0 && acc.sideInClean[(k * 2 + 1) * T + t] === acc.sideTotal[k * 2 + 1];
      rooting.push({ game: g.i, period: g.period, home: g.h, away: g.a, ifHome: pH, ifAway: pA, impact: Math.abs(pH - pA), clinchH, clinchA });
    }
    rooting.sort((x, y) => y.impact - x.impact || x.period - y.period);
    teams.push({
      team: t,
      playoff: status(acc.inClean[t], acc.outClean[t], total),
      bye: B > 0 ? status(acc.byeClean[t], acc.noByeClean[t], total) : null,
      division: model.useDivisions ? status(acc.divClean[t], acc.noDivClean[t], total) : null,
      inShare: acc.inProj[t] / total,
      inCleanShare: acc.inClean[t] / total,
      outCleanShare: acc.outClean[t] / total,
      byeShare: acc.byeProj[t] / total,
      divShare: acc.divProj[t] / total,
      seedMin: acc.seedMin[t], seedMax: acc.seedMax[t],
      seedLocked: acc.seedMin[t] === acc.seedMax[t] && !acc.seedSensEver[t],
      seeds: seeds.map((c) => c / total),
      winOut: acc.woTotal[t] > 0 ? status(acc.woInClean[t], acc.woOutClean[t], acc.woTotal[t]) : null,
      games, rooting,
    });
  }
  return { exact, scenarios: total, freeGames: N, teams };
}

function rate(n, d) { return d > 0 ? n / d : 0; }

/** 'clinched' | 'eliminated' | 'alive' over every counted outcome. */
function status(clean, cleanOut, total) {
  if (clean === total) return 'clinched';
  if (cleanOut === total) return 'eliminated';
  return 'alive';
}

/**
 * Monte Carlo: simulate the scores of the remaining games from each team's
 * scoring so far, so points tiebreakers are settled too. Returns odds per team.
 */
export function simulate(model, { picks = {}, sims = 20000, seed = 7 } = {}) {
  const { T, rules } = model;
  const P = rules.playoffTeamCount, B = rules.byes;
  const base = stateWithPicks(model, picks);
  const s = copyState(base);
  const pf = new Float64Array(T), pa = new Float64Array(T);
  const rnd = mulberry32(seed);
  const normal = () => {
    let u = 0, v = 0;
    while (u === 0) u = rnd();
    while (v === 0) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const inC = new Float64Array(T), byeC = new Float64Array(T), divC = new Float64Array(T);
  const seedC = new Float64Array(T * (T + 1));
  const sd = model.leagueSd;
  const rankFn = makeRanker(model);
  for (let n = 0; n < sims; n++) {
    copyInto(s, base);
    pf.set(model.pf); pa.set(model.pa);
    for (const g of model.remaining) {
      let sh = Math.max(0, model.mean[g.h] + sd * normal());
      let sa = Math.max(0, model.mean[g.a] + sd * normal());
      if (sh === sa) sh += 0.01;
      const p = picks[g.i];
      if ((p === 'H' && sh < sa) || (p === 'A' && sa < sh)) [sh, sa] = [sa, sh];
      if (p !== 'H' && p !== 'A') applyResult(s, T, g.h, g.a, sh > sa ? 1 : 0, g.sameDiv, 1);
      pf[g.h] += sh; pa[g.h] += sa; pf[g.a] += sa; pa[g.a] += sh;
    }
    const r = rankFn(s, pf, pa);
    for (let t = 0; t < T; t++) {
      const seedNo = r.seedOf[t];
      if (seedNo <= P) inC[t]++;
      if (seedNo <= B) byeC[t]++;
      if (r.divWinner[t]) divC[t]++;
      seedC[t * (T + 1) + seedNo]++;
    }
  }
  return Array.from({ length: T }, (_, t) => ({
    playoff: inC[t] / sims, bye: byeC[t] / sims, division: divC[t] / sims,
    seeds: Array.from(seedC.subarray(t * (T + 1) + 1, (t + 1) * (T + 1)), (c) => c / sims),
  }));
}

/** Current standings, seeded with today's points (as ESPN would if the season ended now). */
export function currentStandings(model) {
  const r = rank(model, model.base, model.pf, model.pa);
  return r;
}

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
