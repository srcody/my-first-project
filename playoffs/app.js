import { buildModel, currentStandings, RULE_LABELS, byeCount } from './engine.js';
import { normalizeEspn, parseLeagueInput, defaultSeason } from './espn.js';
import { demoLeague } from './demo.js';

const $ = (id) => document.getElementById(id);
const STORE = 'playoff-picture:connection';

const state = {
  league: null,       // normalized league (rules may be edited)
  espnRules: null,    // rules as ESPN reported them
  model: null,        // main-thread model, for current standings and labels
  remaining: [],      // remaining games in engine order
  picks: {},
  res: null, sim: null,
  selected: null,     // team index shown in the panel
  matrixMode: 'sim',
  conn: null,         // { leagueId, season, espnS2, swid }
  hosted: null,       // league the site opens for everyone, if set up
};

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, digits = 0) => {
  if (x >= 1) return '100%';
  if (x <= 0) return '0%';
  if (x < 0.005) return '<1%';
  if (x > 0.995) return '>99%';
  return `${(x * 100).toFixed(digits)}%`;
};
const fmtInt = (n) => n.toLocaleString('en-US');
const teamName = (t) => state.league.teams[t].name;
const record = (t) => {
  const b = state.model.base;
  const w = Math.round(b.w[t] * 2) / 2;
  const ties = countTies(t);
  const wins = w - ties / 2;
  const losses = b.gp[t] - wins - ties;
  return ties ? `${wins}-${losses}-${ties}` : `${wins}-${losses}`;
};
function countTies(t) {
  const id = state.league.teams[t].id;
  return state.league.games.filter((g) => g.winner === 'TIE' && (g.homeId === id || g.awayId === id)).length;
}
const ordinalSeed = (n) => `#${n}`;

function logoHtml(t) {
  const team = state.league.teams[t];
  if (team.logo) return `<img src="${esc(team.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" data-abbrev="${esc(team.abbrev || '?')}">`;
  return `<span class="logo">${esc(team.abbrev || team.name.slice(0, 2))}</span>`;
}

// ---------- loading ----------
function saveConn(conn, remember) {
  if (remember) localStorage.setItem(STORE, JSON.stringify(conn));
  else localStorage.setItem(STORE, JSON.stringify({ leagueId: conn.leagueId, season: conn.season }));
}
function loadConn() {
  try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; }
}

async function fetchEspn(conn) {
  const res = await fetch('/api/espn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(conn),
  });
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !body) {
    const err = new Error(body?.error || (res.status === 404
      ? 'The ESPN proxy is not running. Start the app with "node server.js" or deploy it to Netlify.'
      : `Request failed (${res.status}).`));
    err.private = body?.private;
    throw err;
  }
  return normalizeEspn(body, conn);
}

function setLeague(league, { keepPicks = false } = {}) {
  league.rules.byes ??= byeCount(league.rules.playoffTeamCount);
  const prevRules = state.league && state.league.id === league.id ? state.league.rules : null;
  state.espnRules = structuredClone(league.rules);
  if (prevRules && keepPicks) league.rules = prevRules; // keep the user's rule edits across a sync
  state.league = league;
  if (!keepPicks) state.picks = {};
  rebuild();
  showDash();
}

function rebuild() {
  state.model = buildModel(state.league);
  state.remaining = state.model.remaining;
  // Drop picks for games that are now final.
  const valid = new Set(state.remaining.map((g) => g.i));
  for (const k of Object.keys(state.picks)) if (!valid.has(Number(k))) delete state.picks[k];
  state.res = null; state.sim = null;
  renderAll();
  run();
}

// ---------- worker ----------
let worker = null, busy = false, runId = 0;
function run() {
  if (busy && worker) { worker.terminate(); worker = null; }
  if (!worker) {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = onWorker;
    worker.onerror = (e) => { busy = false; showProgress(null); console.error(e); };
  }
  busy = true;
  const id = ++runId;
  showProgress(0);
  worker.postMessage({ type: 'run', id, league: state.league, picks: state.picks });
}
function onWorker(e) {
  const m = e.data;
  if (m.id !== runId) return;
  if (m.type === 'progress') showProgress(m.p);
  else if (m.type === 'result') {
    busy = false;
    state.res = m.res; state.sim = m.sim;
    showProgress(null);
    renderAll();
  } else if (m.type === 'error') {
    busy = false; showProgress(null);
    $('banner').insertAdjacentHTML('beforeend', `<span class="chip" style="color:var(--bad-text)">Error: ${esc(m.error)}</span>`);
  }
}
function showProgress(p) {
  const el = $('progress');
  if (p === null) { el.hidden = true; return; }
  el.hidden = false;
  $('progressBar').style.width = `${Math.round(p * 100)}%`;
}

// ---------- status wording ----------
function statusOf(t) {
  const r = state.res?.teams[t];
  if (!r) return { cls: 'info', ic: '…', text: 'Working…' };
  if (r.playoff === 'eliminated') return { cls: 'bad', ic: '✕', text: 'Eliminated' };
  if (r.playoff === 'clinched') {
    if (r.bye === 'clinched' && r.seedLocked && r.seedMin === 1) return { cls: 'good', ic: '✓', text: 'Clinched #1 seed' };
    if (r.bye === 'clinched') return { cls: 'good', ic: '✓', text: 'Clinched bye' };
    if (r.division === 'clinched') return { cls: 'good', ic: '✓', text: 'Clinched division' };
    return { cls: 'good', ic: '✓', text: 'Clinched playoffs' };
  }
  if (r.winOut === 'clinched') return { cls: 'info', ic: '➜', text: 'Controls own fate' };
  if (r.inShare === 0 && r.outCleanShare < 1) return { cls: 'warn', ic: '!', text: 'Needs points luck' };
  return { cls: 'warn', ic: '!', text: 'Needs help' };
}
const badge = (s) => `<span class="badge ${s.cls}"><span class="ic" aria-hidden="true">${s.ic}</span>${esc(s.text)}</span>`;

function winOutText(r) {
  if (!r) return '';
  if (r.playoff === 'clinched') return '<span class="muted">Already in</span>';
  if (r.playoff === 'eliminated') return '<span class="muted">—</span>';
  if (!r.winOut) return '<span class="muted">No games left</span>';
  if (r.winOut === 'clinched') return 'In';
  if (r.winOut === 'eliminated') return 'Still out';
  return 'Needs help';
}

// ---------- rendering ----------
function renderAll() {
  if (!state.league) return;
  renderBanner();
  renderStandings();
  renderMatrix();
  renderSchedule();
  if (state.selected !== null) renderPanel();
}

function renderBanner() {
  const L = state.league, res = state.res;
  $('leagueName').textContent = `${L.name} · ${L.season}${L.demo ? ' · demo' : ''}`;
  const weeks = [...new Set(state.remaining.map((g) => g.period))];
  const nPicks = Object.keys(state.picks).length;
  const chips = [];
  if (!weeks.length) chips.push('<span class="chip"><b>Regular season complete</b>: final seeds</span>');
  else chips.push(`<span class="chip"><b>${weeks.length}</b> week${weeks.length > 1 ? 's' : ''} left (week ${weeks[0]}${weeks.length > 1 ? `–${weeks[weeks.length - 1]}` : ''}) · <b>${state.remaining.length}</b> games</span>`);
  if (res) {
    chips.push(res.exact
      ? `<span class="chip accent">Checked all <b>${fmtInt(res.scenarios)}</b> win/loss outcomes</span>`
      : `<span class="chip accent">${res.freeGames} open games is too many to list every outcome: sampled <b>${fmtInt(res.scenarios)}</b>. Pick some winners for an exact answer.</span>`);
  }
  chips.push(`<span class="chip"><b>${L.rules.playoffTeamCount}</b> playoff teams${L.rules.byes ? ` · <b>${L.rules.byes}</b> byes` : ''}</span>`);
  if (nPicks) chips.push(`<span class="chip accent"><b>${nPicks}</b> result${nPicks > 1 ? 's' : ''} picked</span>`);
  $('banner').innerHTML = chips.join('');
  $('clearPicks').hidden = !nPicks;
  $('standingsSub').textContent = 'Ordered by today\'s seeds. The line marks the playoff cutoff.';
}

function renderStandings() {
  const { model } = state;
  const now = currentStandings(model);
  const P = state.league.rules.playoffTeamCount;
  const rows = now.order.map((t, k) => {
    const r = state.res?.teams[t];
    const s = state.sim?.[t];
    const div = model.useDivisions ? state.league.divisions[model.divOf[t]]?.name : '';
    const owner = state.league.teams[t].owner;
    const meta = [owner, div].filter(Boolean).join(' · ');
    const odds = s ? s.playoff : null;
    return `<tr data-team="${t}" class="${k === P - 1 ? 'cutline' : ''}${state.selected === t ? ' sel' : ''}" tabindex="0">
      <td class="num">${k + 1}${now.divWinner[t] && model.useDivisions ? '<sup title="Division leader">d</sup>' : ''}</td>
      <td><div class="team">${logoHtml(t)}<div><div class="team-name">${esc(teamName(t))}</div>${meta ? `<div class="team-meta">${esc(meta)}</div>` : ''}</div></div></td>
      <td class="num">${record(t)}</td>
      <td class="num">${model.pf[t].toFixed(1)}</td>
      <td>${badge(statusOf(t))}</td>
      <td>${odds === null ? '<span class="muted">…</span>' : `<div class="oddsbar"><div class="track"><div class="fill" style="width:${(odds * 100).toFixed(1)}%"></div></div><span class="v">${pct(odds)}</span></div>`}</td>
      <td class="num">${r ? pct(r.inShare) : '…'}</td>
      <td class="num">${r ? (r.seedMin === r.seedMax ? ordinalSeed(r.seedMin) : `${ordinalSeed(r.seedMin)}–${r.seedMax}`) : '…'}</td>
      <td>${winOutText(r)}</td>
    </tr>`;
  });
  $('standings').tBodies[0].innerHTML = rows.join('');
}

// Sequential blue ramp (light->dark in light mode; dark->light in dark mode).
const RAMP_LIGHT = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
const RAMP_DARK = ['#0e2a52', '#0f4a96', '#1b64be', '#257de0', '#519ced', '#84b9f3', '#b6d5f8'];
const dark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;
function heat(p) {
  const ramp = dark() ? RAMP_DARK : RAMP_LIGHT;
  const x = Math.min(1, Math.max(0, p)) * (ramp.length - 1);
  const i = Math.min(ramp.length - 2, Math.floor(x));
  const f = x - i;
  const a = hex(ramp[i]), b = hex(ramp[i + 1]);
  const c = a.map((v, k) => Math.round(v + (b[k] - v) * f));
  return { bg: `rgb(${c.join(',')})`, fg: (dark() ? p > 0.6 : p > 0.4) ? (dark() ? '#0b1a2e' : '#ffffff') : 'var(--text)' };
}
const hex = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));

function renderMatrix() {
  const T = state.model.T;
  const P = state.league.rules.playoffTeamCount, B = state.league.rules.byes;
  const table = $('matrix');
  if (!state.res || !state.sim) { table.innerHTML = '<tr><td class="muted" style="text-align:left;padding:12px">Working out every outcome…</td></tr>'; $('matrixLegend').innerHTML = ''; return; }
  const dist = (t) => (state.matrixMode === 'sim' ? state.sim[t].seeds : state.res.teams[t].seeds);
  const expSeed = (t) => dist(t).reduce((s, p, k) => s + p * (k + 1), 0);
  const order = [...Array(T).keys()].sort((a, b) => expSeed(a) - expSeed(b));
  const head = `<thead><tr><th></th>${Array.from({ length: T }, (_, k) => `<th scope="col">${k + 1}</th>`).join('')}<th scope="col" title="Makes the playoffs">In</th></tr></thead>`;
  const body = order.map((t) => {
    const d = dist(t);
    const cells = d.map((p, k) => {
      const cut = k + 1 === P || (B && k + 1 === B) ? ' cut' : '';
      if (p <= 0) return `<td class="${cut.trim()}" data-tip="${esc(teamName(t))}: can't finish #${k + 1}"></td>`;
      const h = heat(p);
      return `<td class="${cut.trim()}" data-tip="${esc(teamName(t))} finishes #${k + 1}: ${pct(p, 1)}"><span class="c" style="background:${h.bg};color:${h.fg}">${pct(p)}</span></td>`;
    }).join('');
    const inP = d.slice(0, P).reduce((a, b) => a + b, 0);
    return `<tr data-team="${t}" class="${state.selected === t ? 'sel' : ''}"><th class="rowh" scope="row" data-team="${t}">${esc(teamName(t))}</th>${cells}<td><b>${pct(inP)}</b></td></tr>`;
  }).join('');
  table.innerHTML = head + `<tbody>${body}</tbody>`;
  const r = RAMP_LIGHT.slice(0);
  const grad = (dark() ? RAMP_DARK : r).join(',');
  $('matrixLegend').innerHTML = `<span class="ramp">0% <i style="background:linear-gradient(90deg,${grad})"></i> 100%</span>
    <span><span class="line"></span>${B ? 'bye cutoff, then ' : ''}playoff cutoff</span>
    <span>${state.matrixMode === 'sim' ? 'Simulated: 20,000 seasons with scores drawn from each team\'s scoring so far.' : `Share of the ${fmtInt(state.res.scenarios)} win/loss outcomes${state.res.exact ? '' : ' sampled'}; points ties use projected points.`}</span>`;
}

function renderSchedule() {
  const byWeek = new Map();
  for (const g of state.remaining) {
    if (!byWeek.has(g.period)) byWeek.set(g.period, []);
    byWeek.get(g.period).push({ g, live: g });
  }
  if (!byWeek.size) { $('schedule').innerHTML = '<p class="muted">No regular-season games left.</p>'; return; }
  const html = [...byWeek.entries()].map(([week, games]) => `
    <div class="week"><h3>Week ${week}</h3>
    ${games.map(({ g, live }) => {
      const p = state.picks[g.i];
      const sub = (t, pts) => {
        const s = state.sim?.[t];
        const parts = [record(t)];
        if (pts != null && pts > 0) parts.push(`${pts.toFixed(1)} live`);
        if (s) parts.push(`${pct(s.playoff)} odds`);
        return parts.join(' · ');
      };
      return `<div class="game">
        <button type="button" class="pick ${p === 'H' ? 'won' : p === 'A' ? 'lost' : ''}" data-game="${g.i}" data-side="H" aria-pressed="${p === 'H'}">
          <span class="nm">${esc(teamName(g.h))}</span><span class="sm">${sub(g.h, live?.homeLive)}</span></button>
        <span class="vs">vs</span>
        <button type="button" class="pick away ${p === 'A' ? 'won' : p === 'H' ? 'lost' : ''}" data-game="${g.i}" data-side="A" aria-pressed="${p === 'A'}">
          <span class="nm">${esc(teamName(g.a))}</span><span class="sm">${sub(g.a, live?.awayLive)}</span></button>
      </div>`;
    }).join('')}</div>`).join('');
  $('schedule').innerHTML = html;
}

function renderPanel() {
  const t = state.selected;
  const r = state.res?.teams[t];
  const s = state.sim?.[t];
  const L = state.league;
  const T = state.model.T, P = L.rules.playoffTeamCount;
  const now = currentStandings(state.model);
  const st = statusOf(t);
  let html = `<h2>${esc(teamName(t))}</h2>
    <div class="meta">${esc([L.teams[t].owner, record(t), `${state.model.pf[t].toFixed(1)} PF`, `#${now.seedOf[t]} today`].filter(Boolean).join(' · '))}</div>
    ${badge(st)}`;
  if (!r || !s) { $('panelBody').innerHTML = html + '<p class="muted">Working out every outcome…</p>'; return; }
  const outcomes = fmtInt(state.res.scenarios);
  const pending = 1 - r.inCleanShare - r.outCleanShare;
  html += `<div class="stats">
      <div class="stat"><div class="k">Playoff odds</div><div class="v">${pct(s.playoff)}</div></div>
      <div class="stat"><div class="k">Outcomes in</div><div class="v">${pct(r.inShare)}</div></div>
      <div class="stat"><div class="k">Seed range</div><div class="v">${r.seedMin === r.seedMax ? `#${r.seedMin}` : `#${r.seedMin}–${r.seedMax}`}</div></div>
    </div>`;
  html += `<p class="say">${summarySentence(t, r, s, outcomes, pending)}</p>`;

  // Own games.
  if (r.games.length) {
    html += '<h3>Their games</h3><ul class="list">';
    for (const g of r.games) {
      const notes = [];
      if (g.clinchWithWin && r.playoff !== 'clinched') notes.push('<span class="badge good"><span class="ic">✓</span>A win clinches</span>');
      if (g.eliminatedWithLoss && r.playoff !== 'eliminated') notes.push('<span class="badge bad"><span class="ic">✕</span>A loss eliminates</span>');
      html += `<li>Week ${g.period} vs <b>${esc(teamName(g.opponent))}</b> ${notes.join(' ')}
        <div class="l2">With a win: in ${pct(g.ifWin)} of outcomes · with a loss: ${pct(g.ifLoss)}</div></li>`;
    }
    html += '</ul>';
  }

  // Rooting guide.
  const root = r.rooting.filter((x) => x.impact > 0.0005).slice(0, 8);
  if (r.playoff === 'alive' && root.length) {
    html += '<h3>Root for</h3><ul class="list">';
    for (const x of root) {
      const want = x.ifHome >= x.ifAway ? x.home : x.away;
      const other = want === x.home ? x.away : x.home;
      const clinch = want === x.home ? x.clinchH : x.clinchA;
      html += `<li>Week ${x.period}: <b>${esc(teamName(want))}</b> over ${esc(teamName(other))}
        <span class="delta" style="color:var(--good-text)">+${(x.impact * 100).toFixed(0)}%</span>
        ${clinch ? '<span class="badge good"><span class="ic">✓</span>clinches</span>' : ''}
        <div class="l2">In ${pct(Math.max(x.ifHome, x.ifAway))} of outcomes if ${esc(teamName(want))} wins, ${pct(Math.min(x.ifHome, x.ifAway))} if not</div></li>`;
    }
    html += '</ul>';
  }

  // Seed distribution.
  html += `<h3>Where they finish (simulated)</h3>
    <div class="bars" role="img" aria-label="Seed odds">${s.seeds.map((p, k) => `<div class="${k + 1 > P ? 'out' : ''}" style="height:${Math.max(1, p * 100)}%" data-tip="#${k + 1}: ${pct(p, 1)}"></div>`).join('')}</div>
    <div class="bars-x">${Array.from({ length: T }, (_, k) => `<span>${k + 1}</span>`).join('')}</div>`;
  $('panelBody').innerHTML = html;
}

function summarySentence(t, r, s, outcomes, pending) {
  const name = esc(teamName(t));
  const all = state.res.exact ? `all ${outcomes}` : `${outcomes} sampled`;
  if (r.playoff === 'clinched') {
    const extra = r.seedLocked ? ` They're locked into the #${r.seedMin} seed.` : ` They can finish anywhere from #${r.seedMin} to #${r.seedMax}.`;
    return `${name} are in the playoffs in ${all} win/loss outcomes.${extra}`;
  }
  if (r.playoff === 'eliminated') return `${name} miss the playoffs in ${all} win/loss outcomes.`;
  let txt = `${name} make the playoffs in ${pct(r.inShare, 1)} of ${all} win/loss outcomes.`;
  if (r.winOut === 'clinched') txt += ' If they win out, they\'re in no matter what else happens.';
  else if (r.winOut === 'alive') txt += ' Even winning out, they need help from other results.';
  else if (r.winOut === 'eliminated') txt += ' Even winning out isn\'t enough.';
  if (pending > 0.0005) txt += ` In ${pct(pending, 1)} of outcomes their spot comes down to a points tiebreaker that's still close.`;
  return txt;
}

// ---------- panel open/close ----------
function openPanel(t) {
  state.selected = t;
  $('panel').hidden = false; $('scrim').hidden = false;
  renderPanel();
  for (const el of document.querySelectorAll('[data-team]')) el.classList?.toggle('sel', Number(el.dataset.team) === t && el.tagName === 'TR');
}
function closePanel() {
  state.selected = null;
  $('panel').hidden = true; $('scrim').hidden = true;
  for (const el of document.querySelectorAll('tr.sel')) el.classList.remove('sel');
}

// ---------- rules dialog ----------
let draftChain = [];
function openRules() {
  const R = state.league.rules;
  $('ruleTeams').value = R.playoffTeamCount;
  $('ruleTeams').max = state.league.teams.length;
  $('ruleByes').value = R.byes;
  $('ruleDiv').checked = R.divisionWinnersTopSeeds;
  $('ruleDiv').disabled = state.league.divisions.length < 2;
  draftChain = R.chain.slice();
  $('rulesFrom').textContent = state.league.demo
    ? 'Demo league settings.'
    : `Loaded from ESPN${state.league.espnRule ? ` (seeding rule: ${state.league.espnRule})` : ''}. Change these if your league manager customized the playoffs.`;
  renderChain();
  $('rulesDialog').showModal();
}
function renderChain() {
  $('ruleChain').innerHTML = draftChain.map((r, k) => `<li><div class="row"><span>${RULE_LABELS[r]}</span><span>
    <button type="button" data-move="${k}" data-dir="-1" aria-label="Move up" ${k === 0 ? 'disabled' : ''}>↑</button>
    <button type="button" data-move="${k}" data-dir="1" aria-label="Move down" ${k === draftChain.length - 1 ? 'disabled' : ''}>↓</button></span></div></li>`).join('')
    + '<li class="muted">Coin flip</li>';
}

// ---------- events ----------
function showConnect(err) {
  $('loading').hidden = true;
  $('connect').hidden = false; $('dash').hidden = true; $('actions').hidden = true;
  $('leagueName').textContent = 'for ESPN fantasy football';
  const c = loadConn();
  $('seasonInput').value = c?.season || defaultSeason();
  if (c?.leagueId) $('leagueInput').value = c.leagueId;
  if (c?.espnS2) { $('s2Input').value = c.espnS2; $('swidInput').value = c.swid || ''; $('privateBox').open = true; }
  $('hostedBtn').hidden = !state.hosted;
  if (err) { $('connectError').textContent = err.message; $('connectError').hidden = false; if (err.private) $('privateBox').open = true; }
}
function showDash() {
  $('loading').hidden = true;
  $('connect').hidden = true; $('dash').hidden = false; $('actions').hidden = false;
  $('syncBtn').hidden = !!state.league.demo;
}

$('connectForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const parsed = parseLeagueInput($('leagueInput').value);
  const season = (parsed.season || $('seasonInput').value || '').trim();
  const conn = { leagueId: parsed.leagueId, season, espnS2: $('s2Input').value.trim(), swid: $('swidInput').value.trim() };
  $('connectError').hidden = true;
  if (!conn.leagueId) { showConnect(new Error('Enter your league ID, or paste the URL of your league page.')); return; }
  $('connectBtn').disabled = true; $('connectBtn').textContent = 'Loading…';
  try {
    const league = await fetchEspn(conn);
    state.conn = conn;
    saveConn(conn, $('rememberInput').checked);
    setLeague(league);
  } catch (err) {
    showConnect(err);
  } finally {
    $('connectBtn').disabled = false; $('connectBtn').textContent = 'Load league';
  }
});

$('hostedBtn').addEventListener('click', async () => {
  const h = state.hosted;
  if (!h) return;
  localStorage.removeItem(STORE);
  state.conn = { leagueId: h.leagueId, season: String(h.season || defaultSeason()) };
  showLoading();
  try { setLeague(await fetchEspn(state.conn)); } catch (err) { showConnect(err); }
});
$('demoBtn').addEventListener('click', () => { state.conn = null; setLeague(demoLeague()); });
$('changeBtn').addEventListener('click', () => { closePanel(); showConnect(); });
$('syncBtn').addEventListener('click', async () => {
  if (!state.conn) return;
  $('syncBtn').disabled = true; $('syncBtn').textContent = '↻ Syncing…';
  try { setLeague(await fetchEspn(state.conn), { keepPicks: true }); }
  catch (err) { showConnect(err); }
  finally { $('syncBtn').disabled = false; $('syncBtn').textContent = '↻ Sync'; }
});

$('standings').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-team]');
  if (tr) openPanel(Number(tr.dataset.team));
});
$('standings').addEventListener('keydown', (e) => {
  const tr = e.target.closest('tr[data-team]');
  if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openPanel(Number(tr.dataset.team)); }
});
$('matrix').addEventListener('click', (e) => {
  const th = e.target.closest('[data-team]');
  if (th) openPanel(Number(th.dataset.team));
});
$('panelClose').addEventListener('click', closePanel);
$('scrim').addEventListener('click', closePanel);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('panel').hidden) closePanel(); });

document.querySelector('.seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  state.matrixMode = b.dataset.mode;
  for (const x of document.querySelectorAll('.seg button')) x.classList.toggle('on', x === b);
  renderMatrix();
});

$('schedule').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-game]');
  if (!b) return;
  const gi = Number(b.dataset.game), side = b.dataset.side;
  if (state.picks[gi] === side) delete state.picks[gi]; else state.picks[gi] = side;
  renderBanner(); renderSchedule();
  run();
});
$('clearPicks').addEventListener('click', () => { state.picks = {}; renderBanner(); renderSchedule(); run(); });

$('rulesBtn').addEventListener('click', openRules);
$('ruleChain').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-move]');
  if (!b) return;
  const k = Number(b.dataset.move), d = Number(b.dataset.dir);
  [draftChain[k], draftChain[k + d]] = [draftChain[k + d], draftChain[k]];
  renderChain();
});
$('ruleTeams').addEventListener('input', () => {
  const n = Number($('ruleTeams').value);
  if (n >= 1) $('ruleByes').value = byeCount(n);
});
$('rulesReset').addEventListener('click', () => {
  const R = state.espnRules;
  $('ruleTeams').value = R.playoffTeamCount; $('ruleByes').value = R.byes; $('ruleDiv').checked = R.divisionWinnersTopSeeds;
  draftChain = R.chain.slice(); renderChain();
});
$('rulesForm').addEventListener('submit', () => {
  const T = state.league.teams.length;
  const teams = Math.min(T, Math.max(1, Math.round(Number($('ruleTeams').value) || 1)));
  const byes = Math.min(teams, Math.max(0, Math.round(Number($('ruleByes').value) || 0)));
  state.league.rules = {
    chain: draftChain.slice(), playoffTeamCount: teams, byes,
    divisionWinnersTopSeeds: $('ruleDiv').checked && state.league.divisions.length > 1,
  };
  rebuild();
});

// Team logos that fail to load fall back to the abbreviation.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.abbrev) return;
  const span = document.createElement('span');
  span.className = 'logo'; span.textContent = img.dataset.abbrev;
  img.replaceWith(span);
}, true);

// Tooltips for matrix cells and bars.
document.addEventListener('mouseover', (e) => {
  const el = e.target.closest('[data-tip]');
  const tip = $('tip');
  if (!el) { tip.hidden = true; return; }
  tip.textContent = el.dataset.tip;
  tip.hidden = false;
  const r = el.getBoundingClientRect();
  tip.style.left = `${Math.min(window.innerWidth - 270, Math.max(8, r.left + r.width / 2 - 60))}px`;
  tip.style.top = `${r.top - 34 < 0 ? r.bottom + 6 : r.top - 34}px`;
});
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => renderMatrix());

// ---------- start ----------
function showLoading() {
  $('loading').hidden = false; $('connect').hidden = true; $('dash').hidden = true; $('actions').hidden = true;
}

/** The league this site opens for everyone (set by the site owner), if any. */
async function hostedLeague() {
  try {
    const r = await fetch('/api/config', { cache: 'no-store' });
    if (!r.ok) return null;
    const c = await r.json();
    return c && c.leagueId ? c : null;
  } catch {
    return null;
  }
}

/** For the site owner: /?setup shows which Netlify settings the server sees. */
async function showSetup() {
  showConnect();
  const card = document.querySelector('.connect-card');
  let info;
  try { info = await (await fetch('/api/config?check', { cache: 'no-store' })).json(); }
  catch { card.innerHTML = '<h1>Setup check</h1><p class="error">Couldn\'t reach the site\'s server functions. Check the latest deploy in Netlify.</p>'; return; }
  const rows = Object.entries(info.setup || {}).map(([k, v]) =>
    `<tr><td><code>${esc(k)}</code></td><td>${v === 'ok' ? '<span class="badge good"><span class="ic">✓</span>ok</span>' : v === 'missing' || v.startsWith('not in') ? `<span class="badge bad"><span class="ic">✕</span>${esc(v)}</span>` : `<span class="muted">${esc(v)}</span>`}</td></tr>`).join('');
  card.innerHTML = `<h1>Setup check</h1>
    <p class="lead">What this site's server can see in Netlify's environment variables. Values are never shown.</p>
    <table class="standings"><tbody>${rows || '<tr><td>No setup information returned. The latest code may not be deployed yet.</td></tr>'}</tbody></table>
    <p class="hint" style="margin-top:14px">After changing a variable in Netlify, redeploy (Deploys → Trigger deploy → Deploy site), then reload this page.</p>
    <a class="btn primary" href="/">Open the site</a>`;
}

async function start() {
  const params = new URLSearchParams(location.search);
  if (params.has('demo')) { setLeague(demoLeague()); return; }
  if (params.has('setup')) { showSetup(); return; }
  const saved = loadConn();
  const hosted = await hostedLeague();
  state.hosted = hosted;
  // A visitor who picked a different league on this device keeps it; everyone
  // else gets the site's league, with the login handled by the server.
  let conn = null;
  if (saved?.leagueId && (!hosted || saved.leagueId !== hosted.leagueId)) conn = saved;
  else if (hosted) conn = { leagueId: hosted.leagueId, season: String(hosted.season || defaultSeason()) };
  if (!conn) { showConnect(); return; }
  state.conn = conn;
  showLoading();
  try { setLeague(await fetchEspn(conn)); } catch (err) { showConnect(err); }
}
start();
