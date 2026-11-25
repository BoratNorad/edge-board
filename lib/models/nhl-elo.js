'use strict';
// Edge Board NHL Elo: our own rating, fitted to NHL results from ESPN's scoreboard (regular season and
// playoffs, this season and last). Independent of MoneyPuck and of betting markets, and simpler than both;
// it is the backup when MoneyPuck is unavailable. Measures the chance of winning the game including
// overtime and shootout (NHL games always have a winner), matching how the markets settle.
//
// Parameters follow FiveThirtyEight's published NHL Elo: K = 6, home ice = 50 points, margin-of-victory
// multiplier 0.6686 * ln(goal diff) + 0.8048 damped by the winner's rating edge, and 70% of a team's
// rating carried into a new season (30% reverts to 1500). Games decided in overtime or a shootout count
// as one-goal wins.
const { getJSON, cached } = require('../util');
const { ESPN } = require('../schedule');

const K = 6, HFA = 50, CARRY = 0.7;
const expect = d => 1 / (1 + Math.pow(10, -d / 400));

function seasonMonths(now = new Date()) {
  // NHL season N runs Oct of year N-1 to Jun of year N. Fetch the previous season and the current one.
  const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  const start = m >= 9 ? y - 1 : y - 2; // previous season's October
  const months = [];
  for (let yy = start, mm = 10; yy < y || (yy === y && mm <= m); mm === 12 ? (yy++, mm = 1) : mm++) {
    if (mm >= 7 && mm <= 9) continue; // no NHL games July–September (preseason is excluded anyway)
    months.push(`${yy}${String(mm).padStart(2, '0')}`);
  }
  return months;
}

function results(boards) {
  const games = [];
  for (const b of boards) for (const ev of b.events || []) {
    const st = ev.status && ev.status.type;
    const type = ev.season && ev.season.type;
    if (!st || st.state !== 'post' || !(type === 2 || type === 3)) continue;
    const cs = ev.competitions && ev.competitions[0] && ev.competitions[0].competitors;
    const h = cs && cs.find(c => c.homeAway === 'home'), a = cs && cs.find(c => c.homeAway === 'away');
    if (!h || !a) continue;
    const hs = Number(h.score), as = Number(a.score);
    if (!Number.isFinite(hs) || !Number.isFinite(as) || hs === as) continue;
    games.push({ date: ev.date, season: ev.season.year, home: h.team.id, away: a.team.id, hs, as, ot: /OT|SO/.test(st.shortDetail || st.detail || '') });
  }
  games.sort((x, y) => Date.parse(x.date) - Date.parse(y.date));
  return games;
}

function fit(games) {
  const r = new Map(), get = id => (r.has(id) ? r.get(id) : 1500);
  let season = null;
  for (const g of games) {
    if (g.season !== season) {
      if (season != null) for (const [id, v] of r) r.set(id, 1500 + CARRY * (v - 1500));
      season = g.season;
    }
    const rh = get(g.home), ra = get(g.away);
    const homeWon = g.hs > g.as;
    const diff = rh + HFA - ra;
    const margin = g.ot ? 1 : Math.abs(g.hs - g.as);
    const winnerEdge = homeWon ? diff : -diff;
    const mult = (0.6686 * Math.log(Math.max(1, margin)) + 0.8048) * (2.05 / (winnerEdge * 0.001 + 2.05));
    const delta = K * mult * ((homeWon ? 1 : 0) - expect(diff));
    r.set(g.home, rh + delta);
    r.set(g.away, ra - delta);
  }
  return r;
}

async function ratings(path) {
  return cached(`nhl-elo:ratings`, 3600e3, async () => {
    const months = seasonMonths();
    const current = months[months.length - 1];
    // Cache each month as its parsed results only: the raw month scoreboard is several MB.
    // Three months at a time with a long timeout: on Render's free plan eleven parallel multi-MB
    // downloads timed out. Any month failing fails the fit (a gap would skew ratings); next build retries.
    const month = mo => cached(`nhl-elo:month:${path}:${mo}`, mo === current ? 3600e3 : 24 * 3600e3,
      async () => results([await getJSON(`${ESPN}/${path}/scoreboard?dates=${mo}&limit=1000`, 45000)]));
    const perMonth = [];
    for (let i = 0; i < months.length; i += 3) perMonth.push(...await Promise.all(months.slice(i, i + 3).map(month)));
    const games = perMonth.flat().sort((x, y) => Date.parse(x.date) - Date.parse(y.date));
    if (games.length < 100) throw new Error(`only ${games.length} NHL results found`);
    return { r: fit(games), n: games.length, last: games[games.length - 1].date };
  });
}

module.exports = {
  id: 'nhl-elo',
  label: 'Edge Board Elo',
  marketDerived: false,
  own: true,
  describe: 'Our own Elo rating from NHL results (FiveThirtyEight-style); win incl. OT/shootout',
  seasonMonths, results, fit, expect, HFA,
  async run(key, sport, games) {
    const { r, last } = await ratings(sport.schedule.path);
    const out = new Map();
    for (const g of games) {
      if (g.state !== 'pre') continue; // pregame only: it knows nothing about the score so far
      if (!r.has(g.home.id) || !r.has(g.away.id)) continue;
      const home = expect(r.get(g.home.id) + (g.neutral ? 0 : HFA) - r.get(g.away.id));
      out.set(g.id, { home, away: 1 - home, source: 'pregame', updated: last });
    }
    return out;
  },
};
