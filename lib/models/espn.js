'use strict';
// ESPN: pregame "Matchup Predictor" (summary.predictor.<side>.gameProjection, a percent string) or, once a
// game is live, its in-game win probability (scoreboard situation.lastPlay.probability, falling back to the
// last summary.winprobability entry). Covers whatever ESPN publishes for the league; not market-derived.
const { getJSON, cached, mapLimit, num } = require('../util');
const { ESPN } = require('../schedule');

async function summaryProb(path, g) {
  const live = g.state === 'in';
  return cached(`espn:sum:${g.id}:${live ? 'live' : 'pre'}`, live ? 30e3 : 10 * 60e3, async () => {
    const s = await getJSON(`${ESPN}/${path}/summary?event=${g.id}`, 15000);
    const wp = s.winprobability;
    if (live && Array.isArray(wp) && wp.length) {
      const x = num(wp[wp.length - 1].homeWinPercentage);
      if (x != null && x >= 0 && x <= 1) return { home: x, source: 'live' };
    }
    if (s.predictor) {
      const hp = num(s.predictor.homeTeam && s.predictor.homeTeam.gameProjection);
      const ap = num(s.predictor.awayTeam && s.predictor.awayTeam.gameProjection);
      // The two sides can leave room for a tie (55.3 + 44.3); this divides it between them.
      if (hp != null && ap != null && hp + ap > 0) return { home: hp / (hp + ap), source: 'pregame' };
      if (hp != null) return { home: hp / 100, source: 'pregame' };
    }
    return null;
  });
}

module.exports = {
  id: 'espn',
  label: 'ESPN',
  marketDerived: false,
  describe: 'ESPN Matchup Predictor before the game, ESPN win probability during it',
  async run(key, sport, games) {
    const out = new Map();
    const now = new Date().toISOString();
    for (const g of games) if (g.espnLive != null) out.set(g.id, { home: g.espnLive, away: 1 - g.espnLive, source: 'live', updated: now });
    await mapLimit(games.filter(g => !out.has(g.id)), 6, async g => {
      const v = await summaryProb(sport.schedule.path, g);
      if (v) out.set(g.id, { home: v.home, away: 1 - v.home, source: v.source, updated: now });
    });
    return out;
  },
};
