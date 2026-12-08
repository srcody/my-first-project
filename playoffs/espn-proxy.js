// Server-side fetch of an ESPN fantasy football league. ESPN's API does not
// allow cross-origin requests from browsers, so the page calls this through
// server.js (local) or netlify/functions/espn.mjs (deployed).
// Only ESPN's league endpoint can be reached: this is not an open proxy.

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
  const s2 = clean(espnS2, /^[A-Za-z0-9%+/=_.\-]{1,2000}$/);
  const sw = clean(swid, /^\{?[A-Za-z0-9-]{1,64}\}?$/);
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

/**
 * The league this site is set up to open automatically, from environment
 * variables (ESPN_LEAGUE_ID, ESPN_SEASON, ESPN_S2, ESPN_SWID). The cookies are
 * never returned, only whether they are set.
 */
export function hostedLeague(env = process.env) {
  const leagueId = clean(env.ESPN_LEAGUE_ID, /^\d{1,15}$/);
  if (!leagueId) return null;
  return {
    leagueId,
    season: clean(env.ESPN_SEASON, /^\d{4}$/) || null,
    private: Boolean(env.ESPN_S2 && env.ESPN_SWID),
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
  if (useSite) { req.espnS2 = env.ESPN_S2; req.swid = env.ESPN_SWID; }
  const out = await fetchLeague(req);
  if (useSite && out.status === 401) {
    out.body = {
      error: "The site's saved ESPN login stopped working. The site owner needs to copy espn_s2 and SWID again and update them in Netlify.",
    };
  }
  return out;
}
