// Netlify function: tells the page which league to open automatically.
// Returns the league ID and season only, never the ESPN cookies.
import { hostedLeague } from '../../playoffs/espn-proxy.js';

export default async () => Response.json(hostedLeague() || {}, { headers: { 'Cache-Control': 'no-store' } });

export const config = { path: '/api/config' };
