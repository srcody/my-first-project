// Turn ESPN's league JSON into the normalized league the engine uses.
import { chainFromEspnRule, byeCount } from './engine.js';

export function defaultSeason(now = new Date()) {
  // ESPN football seasons are named for the year they start; Jan-Jul still belongs to last season.
  return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
}

/** Pull leagueId / seasonId out of a pasted ESPN league URL, or accept a bare ID. */
export function parseLeagueInput(text) {
  const raw = String(text || '').trim();
  if (/^\d+$/.test(raw)) return { leagueId: raw };
  try {
    const u = new URL(raw);
    const leagueId = u.searchParams.get('leagueId');
    const season = u.searchParams.get('seasonId');
    return { leagueId: leagueId && /^\d+$/.test(leagueId) ? leagueId : '', season: season || '' };
  } catch {
    const m = raw.match(/leagueId=(\d+)/);
    return { leagueId: m ? m[1] : '' };
  }
}

export function normalizeEspn(data, { leagueId, season } = {}) {
  const settings = data.settings || {};
  const ss = settings.scheduleSettings || {};
  const members = new Map((data.members || []).map((m) => [m.id, m]));
  const ownerName = (id) => {
    const m = members.get(id);
    if (!m) return '';
    return [m.firstName, m.lastName].filter(Boolean).join(' ') || m.displayName || '';
  };

  const teams = (data.teams || []).map((t) => ({
    id: t.id,
    name: (t.name || [t.location, t.nickname].filter(Boolean).join(' ') || `Team ${t.id}`).trim(),
    abbrev: t.abbrev || '',
    divisionId: t.divisionId ?? 0,
    logo: typeof t.logo === 'string' && /^https:\/\//.test(t.logo) ? t.logo : '',
    owner: ownerName(t.primaryOwner || (t.owners || [])[0]),
  }));

  const usedDivs = new Set(teams.map((t) => t.divisionId));
  const divisions = (ss.divisions || [])
    .filter((d) => usedDivs.has(d.id))
    .map((d) => ({ id: d.id, name: d.name || `Division ${d.id + 1}` }));

  const regular = ss.matchupPeriodCount
    || Math.max(0, ...(data.schedule || []).filter((m) => !m.playoffTierType || m.playoffTierType === 'NONE').map((m) => m.matchupPeriodId));

  const games = [];
  for (const m of data.schedule || []) {
    if (m.matchupPeriodId > regular) continue;
    if (m.playoffTierType && m.playoffTierType !== 'NONE') continue;
    if (!m.home || !m.away) continue; // bye
    const final = m.winner === 'HOME' || m.winner === 'AWAY' || m.winner === 'TIE';
    games.push({
      period: m.matchupPeriodId,
      homeId: m.home.teamId,
      awayId: m.away.teamId,
      homePts: final ? m.home.totalPoints ?? 0 : 0,
      awayPts: final ? m.away.totalPoints ?? 0 : 0,
      homeLive: final ? null : m.home.totalPointsLive ?? null,
      awayLive: final ? null : m.away.totalPointsLive ?? null,
      winner: final ? m.winner : null,
    });
  }

  const playoffTeamCount = Math.min(teams.length, ss.playoffTeamCount || 4);
  return {
    id: String(leagueId ?? data.id ?? ''),
    name: settings.name || `League ${leagueId ?? data.id}`,
    season: Number(season ?? data.seasonId),
    currentPeriod: data.status?.currentMatchupPeriod ?? null,
    regularSeasonPeriods: regular,
    playoffTeamCount,
    teams, divisions, games,
    espnRule: ss.playoffSeedingRule || '',
    rules: {
      chain: chainFromEspnRule(ss.playoffSeedingRule),
      divisionWinnersTopSeeds: divisions.length > 1,
      playoffTeamCount,
      byes: byeCount(playoffTeamCount),
    },
  };
}
