import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeEspn, parseLeagueInput, defaultSeason } from '../espn.js';
import { fetchLeague } from '../espn-proxy.js';
import { buildModel, analyze, RULES } from '../engine.js';

// Shaped like ESPN's response for view=mTeam&view=mMatchupScore&view=mSettings&view=mStatus.
const espn = {
  id: 42, seasonId: 2026,
  status: { currentMatchupPeriod: 3 },
  settings: {
    name: 'Test League',
    scheduleSettings: {
      matchupPeriodCount: 3, playoffTeamCount: 2, playoffSeedingRule: 'TOTAL_POINTS_SCORED',
      divisions: [{ id: 0, name: 'Only', size: 4 }],
    },
  },
  members: [{ id: '{A}', firstName: 'Ann', lastName: 'Lee' }],
  teams: [
    { id: 1, name: 'Alpha', abbrev: 'ALP', divisionId: 0, primaryOwner: '{A}', logo: 'https://example.com/a.png' },
    { id: 2, location: 'Beta', nickname: 'Bots', abbrev: 'BET', divisionId: 0, logo: 'javascript:alert(1)' },
    { id: 3, name: 'Gamma', abbrev: 'GAM', divisionId: 0 },
    { id: 4, name: 'Delta', abbrev: 'DEL', divisionId: 0 },
  ],
  schedule: [
    { matchupPeriodId: 1, home: { teamId: 1, totalPoints: 110 }, away: { teamId: 2, totalPoints: 90 }, winner: 'HOME', playoffTierType: 'NONE' },
    { matchupPeriodId: 1, home: { teamId: 3, totalPoints: 100 }, away: { teamId: 4, totalPoints: 100 }, winner: 'TIE', playoffTierType: 'NONE' },
    { matchupPeriodId: 2, home: { teamId: 1, totalPoints: 120 }, away: { teamId: 3, totalPoints: 80 }, winner: 'HOME', playoffTierType: 'NONE' },
    { matchupPeriodId: 2, home: { teamId: 2, totalPoints: 95 }, away: { teamId: 4, totalPoints: 105 }, winner: 'AWAY', playoffTierType: 'NONE' },
    { matchupPeriodId: 3, home: { teamId: 1, totalPoints: 0, totalPointsLive: 44.5 }, away: { teamId: 4, totalPoints: 0, totalPointsLive: 51 }, winner: 'UNDECIDED', playoffTierType: 'NONE' },
    { matchupPeriodId: 3, home: { teamId: 2, totalPoints: 0 }, away: { teamId: 3, totalPoints: 0 }, winner: 'UNDECIDED', playoffTierType: 'NONE' },
    { matchupPeriodId: 4, home: { teamId: 1 }, away: { teamId: 4 }, winner: 'UNDECIDED', playoffTierType: 'WINNERS_BRACKET' },
    { matchupPeriodId: 4, home: { teamId: 2 }, winner: 'UNDECIDED', playoffTierType: 'LOSERS_CONSOLATION_LADDER' },
  ],
};

test('normalizes ESPN league JSON', () => {
  const L = normalizeEspn(espn, { leagueId: '42', season: '2026' });
  assert.equal(L.name, 'Test League');
  assert.equal(L.teams[0].owner, 'Ann Lee');
  assert.equal(L.teams[1].name, 'Beta Bots');
  assert.equal(L.teams[1].logo, '', 'non-https logos are dropped');
  assert.equal(L.divisions.length, 1);
  assert.equal(L.games.length, 6, 'playoff games are left out');
  assert.equal(L.games.filter((g) => !g.winner).length, 2);
  assert.equal(L.games[4].homeLive, 44.5);
  assert.equal(L.rules.chain[0], RULES.PF);
  assert.equal(L.rules.divisionWinnersTopSeeds, false);

  const m = buildModel(L);
  assert.deepEqual(Array.from(m.base.w), [2, 0, 0.5, 1.5]);
  const res = analyze(m);
  assert.equal(res.scenarios, 4);
  assert.equal(res.teams[0].playoff, 'clinched');
});

test('reads league IDs from URLs', () => {
  assert.deepEqual(parseLeagueInput('123456'), { leagueId: '123456' });
  assert.deepEqual(parseLeagueInput('https://fantasy.espn.com/football/league?leagueId=987&seasonId=2025'), { leagueId: '987', season: '2025' });
  assert.equal(parseLeagueInput('nonsense').leagueId, '');
});

test('season rolls over in August', () => {
  assert.equal(defaultSeason(new Date(2026, 11, 8)), 2026);
  assert.equal(defaultSeason(new Date(2027, 0, 5)), 2026);
});

test('proxy only builds ESPN league URLs and sanitizes cookies', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    assert.equal((await fetchLeague({ leagueId: '../../x', season: '2026' })).status, 400);
    assert.equal((await fetchLeague({ leagueId: '1', season: '20x6' })).status, 400);
    assert.equal(calls.length, 0);
    const r = await fetchLeague({ leagueId: '77', season: '2026', espnS2: 'AE%2Babc', swid: 'ABC-123' });
    assert.equal(r.status, 200);
    assert.match(calls[0].url, /^https:\/\/lm-api-reads\.fantasy\.espn\.com\/apis\/v3\/games\/ffl\/seasons\/2026\/segments\/0\/leagues\/77\?/);
    assert.equal(calls[0].opts.headers.Cookie, 'espn_s2=AE%2Babc; SWID={ABC-123}');
    await fetchLeague({ leagueId: '77', season: '2026', espnS2: 'x\r\nHost: evil', swid: '{A}' });
    assert.equal(calls[1].opts.headers.Cookie, undefined, 'bad cookie values are not sent');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("site's saved login is used only for its own league", async () => {
  const { fetchForVisitor, hostedLeague } = await import('../espn-proxy.js');
  const env = { ESPN_LEAGUE_ID: '555', ESPN_SEASON: '2026', ESPN_S2: 'SECRETs2', ESPN_SWID: '{OWNER-1}' };
  const info = hostedLeague(env);
  assert.deepEqual(info, { leagueId: '555', season: '2026', private: true });
  assert.ok(!JSON.stringify(info).includes('SECRET'), 'cookies are never exposed');
  assert.equal(hostedLeague({}), null);

  const calls = [];
  const realFetch = globalThis.fetch;
  let status = 200;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, cookie: opts.headers.Cookie });
    return new Response('{}', { status, headers: { 'content-type': 'application/json' } });
  };
  try {
    await fetchForVisitor({ leagueId: '555', season: '2026' }, env);
    assert.equal(calls[0].cookie, 'espn_s2=SECRETs2; SWID={OWNER-1}');
    await fetchForVisitor({ leagueId: '999', season: '2026' }, env);
    assert.equal(calls[1].cookie, undefined, "owner's cookies are not used for other leagues");
    await fetchForVisitor({ leagueId: '555', season: '2026', espnS2: 'mine', swid: '{ME}' }, env);
    assert.equal(calls[2].cookie, 'espn_s2=mine; SWID={ME}', "a visitor's own cookies win");
    status = 401;
    const out = await fetchForVisitor({ leagueId: '555', season: '2026' }, env);
    assert.equal(out.status, 401);
    assert.match(out.body.error, /saved ESPN login/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('setup check and pasted values', async () => {
  const { setupCheck, hostedLeague, fetchForVisitor } = await import('../espn-proxy.js');
  assert.deepEqual(setupCheck({}), {
    ESPN_LEAGUE_ID: 'missing', ESPN_S2: 'missing', ESPN_SWID: 'missing', ESPN_SEASON: 'not set (uses the current season)',
  });
  const messy = { ESPN_LEAGUE_ID: ' 555 ', ESPN_S2: '"espn_s2=AEabc%2Bdef"', ESPN_SWID: 'SWID={OWN-ER};', ESPN_SEASON: '2026' };
  const check = setupCheck(messy);
  assert.equal(check.ESPN_LEAGUE_ID, 'ok');
  assert.equal(check.ESPN_S2, 'ok');
  assert.equal(check.ESPN_SWID, 'ok');
  assert.equal(setupCheck({ ESPN_S2: 'has spaces in it' }).ESPN_S2, 'not in the expected format');
  assert.ok(!JSON.stringify(check).includes('AEabc'));
  assert.equal(hostedLeague(messy).private, true);
  const realFetch = globalThis.fetch;
  let cookie;
  globalThis.fetch = async (url, opts) => { cookie = opts.headers.Cookie; return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }); };
  try {
    await fetchForVisitor({ leagueId: '555', season: '2026' }, messy);
    assert.equal(cookie, 'espn_s2=AEabc%2Bdef; SWID={OWN-ER}');
  } finally { globalThis.fetch = realFetch; }
});
