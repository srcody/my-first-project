// Local server: serves the app and the ESPN proxy. Run with `node server.js`
// (Node 18+), then open http://localhost:8787/
// To open one league automatically, set ESPN_LEAGUE_ID (and ESPN_S2 / ESPN_SWID
// for a private league), e.g. ESPN_LEAGUE_ID=123 ESPN_S2=... ESPN_SWID=... node server.js
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchForVisitor, hostedLeague, setupCheck } from './espn-proxy.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
};
const PUBLIC = new Set(['index.html', 'app.js', 'engine.js', 'espn.js', 'worker.js', 'demo.js', 'style.css']);

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/config') {
    return send(res, 200, url.searchParams.has('check') ? { ...(hostedLeague() || {}), setup: setupCheck() } : hostedLeague() || {});
  }
  if (url.pathname === '/api/espn') {
    if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 10000) return send(res, 413, { error: 'Too large.' }); }
    let body = {};
    try { body = JSON.parse(raw || '{}'); } catch { return send(res, 400, { error: 'Bad JSON.' }); }
    const out = await fetchForVisitor(body);
    return send(res, out.status, out.body);
  }
  // The app lives at /playoffs/ when deployed next to the weather app; accept both.
  let name = url.pathname.replace(/^\/playoffs/, '').replace(/^\//, '') || 'index.html';
  if (!PUBLIC.has(name)) return send(res, 404, 'Not found', 'text/plain');
  try {
    send(res, 200, await readFile(path.join(ROOT, name)), TYPES[path.extname(name)]);
  } catch {
    send(res, 404, 'Not found', 'text/plain');
  }
});

server.listen(PORT, () => console.log(`Playoff Picture running at http://localhost:${PORT}/`));
