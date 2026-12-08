// Netlify function: the ESPN proxy for the deployed Playoff Picture app.
import { fetchLeague } from '../../playoffs/espn-proxy.js';

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'Use POST.' }, { status: 405 });
  const body = await req.json().catch(() => ({}));
  const out = await fetchLeague(body);
  return Response.json(out.body, { status: out.status, headers: { 'Cache-Control': 'no-store' } });
};

export const config = { path: '/api/espn' };
