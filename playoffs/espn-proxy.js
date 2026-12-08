// Server-side fetch of an ESPN fantasy football league. ESPN's API does not
// allow cross-origin requests from browsers, so the page calls this through
// server.js (local) or netlify/functions/espn.mjs (deployed).
// Only ESPN's league endpoint can be reached: this is not an open proxy.

const S2_PATTERN = /^[A-Za-z0-9%+/=_.\-]{1,2000}$/;
const SWID_PATTERN = /^\{?[A-Za-z0-9-]{1,64}\}?$/;
const VIEWS = ['mTeam', 'mMatchupScore', 'mSettings', 'mStatus'];

function clean(value, pattern) {
  const v = String(value ?? '').trim();
  return pattern.test(v) ? v : '';
}

export async function fetchLeague({ leagueId, season, espnS2, swid } = {}) {
  const id = clean(leagueId, /^\d{1,15}$/);
  const year = clean(season, /^\d{4}$/);
  if (!id) return { status: 400, body: { error: 'Enter your numeric ESPN league ID.' } };
  if (!year) return { status: 400, body: { error: 'Enter a four-digit season, like 2026.' } };

  // Cookie values may only hold characters ESPN actually uses (no ; or line breaks).
  const s2 = clean(pasted(espnS2, 'espn_s2'), S2_PATTERN);
  const sw = clean(pasted(swid, 'SWID'), SWID_PATTERN);
  const headers = { Accept: 'application/json', 'User-Agent': 'playoff-picture/1.0' };
  if (s2 && sw) headers.Cookie = `espn_s2=${s2}; SWID=${sw.startsWith('{') ? sw : `{${sw}}`}`;

  const url = `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons/${year}/segments/0/leagues/${id}?`
    + VIEWS.map((v) => `view=${v}`).join('&');

  let res;
  try {
    res = await fetch(url, { headers, redirect: 'manual' });
  } catch {
    return { status: 502, body: { error: 'Could not reach ESPN. Try again in a minute.' } };
  }
  const type = res.headers.get('content-type') || '';
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
    return {
      status: 401,
      body: {
        error: s2
          ? 'ESPN refused those cookies. Copy espn_s2 and SWID again; they change when you sign out.'
          : 'This league is private. Add your espn_s2 and SWID cookies under "Private league".',
        private: true,
      },
    };
  }
  if (res.status === 404) return { status: 404, body: { error: `No ESPN football league ${id} for the ${year} season.` } };
  if (!res.ok || !type.includes('json')) {
    return { status: 502, body: { error: `ESPN answered with an error (${res.status}).` } };
  }
  return { status: 200, body: await res.json() };
}

/** Tidy a value pasted into a setting: spaces, quotes, a leading "name=". */
function pasted(value, name) {
  let v = String(value ?? '').trim().replace(/^['"]|['"]$/g, '').trim();
  const prefix = new RegExp(`^${name}\\s*=\\s*`, 'i');
  v = v.replace(prefix, '').replace(/;$/, '').trim();
  return v;
}

/** The site's settings, read from environment variables, tidied up. */
function siteSettings(env) {
  return {
    leagueId: clean(pasted(env.ESPN_LEAGUE_ID, 'leagueId'), /^\d{1,15}$/),
    season: clean(pasted(env.ESPN_SEASON, 'seasonId'), /^\d{4}$/),
    s2: pasted(env.ESPN_S2, 'espn_s2'),
    swid: pasted(env.ESPN_SWID, 'SWID'),
  };
}

/**
 * The league this site is set up to open automatically, from environment
 * variables (ESPN_LEAGUE_ID, ESPN_SEASON, ESPN_S2, ESPN_SWID). The cookies are
 * never returned, only whether they are set.
 */
export function hostedLeague(env = process.env) {
  const c = siteSettings(env);
  if (!c.leagueId) return null;
  return { leagueId: c.leagueId, season: c.season || null, private: Boolean(c.s2 && c.swid) };
}

/**
 * For the site owner: which settings the server can see and whether they look
 * right. Never includes the values themselves.
 */
export function setupCheck(env = process.env) {
  const c = siteSettings(env);
  const state = (raw, ok) => (!String(raw ?? '').trim() ? 'missing' : ok ? 'ok' : 'not in the expected format');
  return {
    ESPN_LEAGUE_ID: state(env.ESPN_LEAGUE_ID, !!c.leagueId),
    ESPN_S2: state(env.ESPN_S2, S2_PATTERN.test(c.s2)),
    ESPN_SWID: state(env.ESPN_SWID, SWID_PATTERN.test(c.swid)),
    ESPN_SEASON: String(env.ESPN_SEASON ?? '').trim() ? state(env.ESPN_SEASON, !!c.season) : 'not set (uses the current season)',
  };
}

/**
 * Fetch a league for a visitor. The site's own ESPN cookies are used only for
 * the hosted league, so they can't be used to read the owner's other leagues.
 */
export async function fetchForVisitor(body = {}, env = process.env) {
  const hosted = hostedLeague(env);
  const req = { ...body };
  const ownCookies = String(req.espnS2 || '').trim() && String(req.swid || '').trim();
  const useSite = !ownCookies && hosted?.private && String(req.leagueId ?? '').trim() === hosted.leagueId;
  if (useSite) { const c = siteSettings(env); req.espnS2 = c.s2; req.swid = c.swid; }
  const out = await fetchLeague(req);
  if (useSite && out.status === 401) {
    out.body = {
      error: "The site's saved ESPN login didn't work. The site owner needs to copy espn_s2 and SWID again, update them in Netlify, and redeploy.",
    };
  }
  return out;
}
