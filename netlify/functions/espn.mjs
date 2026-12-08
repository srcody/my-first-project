// Netlify function: the ESPN proxy for the Playoff Picture app.
// Set ESPN_LEAGUE_ID, ESPN_S2 and ESPN_SWID in Netlify's environment variables
// to open a private league for everyone without them logging in.
import { fetchForVisitor } from '../../playoffs/espn-proxy.js';

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'Use POST.' }, { status: 405 });
  const body = await req.json().catch(() => ({}));
  const out = await fetchForVisitor(body);
  return Response.json(out.body, { status: out.status, headers: { 'Cache-Control': 'no-store' } });
};

export const config = { path: '/api/espn' };
