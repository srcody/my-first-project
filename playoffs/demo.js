// A made-up 12-team league, two divisions, 14-week regular season with three
// weeks left, used for the "Try the demo" button and for tests.
import { mulberry32, DEFAULT_CHAIN } from './engine.js';

const NAMES = [
  ['Gridiron Gurus', 'GG'], ['Waiver Wire Warriors', 'WWW'], ['Fourth & Long', '4L'],
  ['Hail Mary Heroes', 'HMH'], ['Blitz Brigade', 'BB'], ['Red Zone Rebels', 'RZR'],
  ['End Zone Elite', 'EZE'], ['Pigskin Prophets', 'PP'], ['Taco Tuesday', 'TT'],
  ['Touchdown Turtles', 'TDT'], ['Sack Lunch', 'SL'], ['Bye Week Blues', 'BWB'],
];

export function demoLeague({ weeks = 14, played = 11, seed = 2026 } = {}) {
  const rnd = mulberry32(seed);
  const teams = NAMES.map(([name, abbrev], i) => ({
    id: i + 1, name, abbrev, owner: '', divisionId: i < 6 ? 0 : 1, logo: '',
  }));
  const strength = teams.map(() => 100 + (rnd() - 0.5) * 24);
  const n = teams.length;
  const ids = teams.map((t) => t.id);
  // Circle-method round robin, repeated to fill the season.
  const rounds = [];
  const ring = ids.slice(1);
  for (let r = 0; r < n - 1; r++) {
    const list = [ids[0], ...ring];
    const pairs = [];
    for (let k = 0; k < n / 2; k++) pairs.push(r % 2 ? [list[k], list[n - 1 - k]] : [list[n - 1 - k], list[k]]);
    rounds.push(pairs);
    ring.unshift(ring.pop());
  }
  const games = [];
  for (let w = 1; w <= weeks; w++) {
    for (const [h, a] of rounds[(w - 1) % rounds.length]) {
      const g = { period: w, homeId: h, awayId: a, homePts: 0, awayPts: 0, winner: null };
      if (w <= played) {
        const norm = () => (rnd() + rnd() + rnd() - 1.5) * 2; // roughly N(0,1)
        g.homePts = Math.round((strength[h - 1] + 22 * norm()) * 10) / 10;
        g.awayPts = Math.round((strength[a - 1] + 22 * norm()) * 10) / 10;
        g.winner = g.homePts > g.awayPts ? 'HOME' : g.awayPts > g.homePts ? 'AWAY' : 'TIE';
      }
      games.push(g);
    }
  }
  return {
    id: 'demo', name: 'Demo League', season: 2026, demo: true,
    currentPeriod: played + 1, regularSeasonPeriods: weeks, playoffTeamCount: 6,
    teams, divisions: [{ id: 0, name: 'East' }, { id: 1, name: 'West' }], games,
    rules: { chain: DEFAULT_CHAIN.slice(), divisionWinnersTopSeeds: true, playoffTeamCount: 6 },
  };
}
