// Netlify function: tells the page which league to open automatically.
// Returns the league ID and season only, never the ESPN cookies.
// /api/config?check also reports which settings are present (not their values).
import { hostedLeague, setupCheck } from '../../playoffs/espn-proxy.js';

export default async (req) => {
  const body = hostedLeague() || {};
  if (new URL(req.url).searchParams.has('check')) body.setup = setupCheck();
  return Response.json(body, { headers: { 'Cache-Control': 'no-store' } });
};

export const config = { path: '/api/config' };
