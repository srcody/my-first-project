# Playoff Picture

The full playoff picture for an ESPN fantasy football league, worked out for every possible outcome of the remaining regular-season games.

- **Every outcome**: each win/loss combination of the remaining games is checked (all 262,144 of them with 3 weeks left in a 12-team league). With more than 20 open games it samples instead; pick a few winners to get an exact answer.
- **ESPN's tiebreakers**: division winners take the top seeds, then win %. Ties are broken one seed at a time: head-to-head among the tied teams (only when they all played each other equally often), points for, division record, points against, coin flip. If your league manager changed these, open **Rules** and match them.
- **Points tiebreakers**: future points aren't known, so a team is only called clinched or eliminated once a points gap can no longer be closed. **Playoff odds** also simulate the scores (20,000 seasons, from each team's scoring so far).
- **What it shows**: clinched / eliminated / "controls own fate" for each team, seed ranges, a team-by-seed odds matrix, and for each team: what a win or loss does, which other games to root for, and which result clinches or eliminates.
- **What if…**: click winners of remaining games and everything updates.

## Run it

Needs Node 18 or newer, no packages to install.

```
cd playoffs
node server.js
```

Open http://localhost:8787, enter your league ID (or paste your league's URL), or click **Try the demo league**. Add `?demo=1` to the URL to open the demo directly.

**Private leagues** need your `espn_s2` and `SWID` cookies (the page explains where to find them). They're sent only to this app's server, which forwards them to ESPN.

## Open your league automatically (for sharing)

So league mates can just open the link, set these **environment variables** in Netlify (Site configuration → Environment variables), then redeploy:

| Variable | Value |
|---|---|
| `ESPN_LEAGUE_ID` | your league ID |
| `ESPN_S2` | your `espn_s2` cookie (private leagues only) |
| `ESPN_SWID` | your `SWID` cookie, including the `{ }` (private leagues only) |
| `ESPN_SEASON` | optional, e.g. `2026`; defaults to the current season |

The cookies stay on Netlify's server: the page never sees them, and they're only ever sent to ESPN for that one league ID, so the site can't be used to read your other leagues. If you sign out of ESPN in the browser you copied them from, they may stop working; copy them again and update the variables.

## Deploy on Netlify

Connect the repo in Netlify and deploy `main`. `netlify.toml` at the repo root sets the publish directory to `playoffs/` (no build command), and `netlify/functions/espn.mjs` provides the `/api/espn` endpoint the page needs, because ESPN's API can't be called from a browser directly. Netlify picks up the function automatically.

## Files

- `engine.js`: seeding, tiebreakers, outcome enumeration and simulation
- `espn.js`: turns ESPN's league data into the engine's format
- `espn-proxy.js`: server-side ESPN fetch, used by `server.js` and the Netlify function
- `app.js`, `index.html`, `style.css`: the page; `worker.js` runs the engine in the background
- `demo.js`: a made-up league for trying it out
- `tests/`: `node --test tests/*.test.js`
