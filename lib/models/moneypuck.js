'use strict';
// MoneyPuck (NHL). Source: the day page its home page loads, moneypuck.com/moneypuck/dates/YYYYMMDD.htm,
// which prints "Chance of Winning: NN.N%" for both teams of every game. Probabilities are for winning the
// game including overtime and the shootout (the two sides sum to 100%), which is how Kalshi and
// Polymarket NHL game markets settle. Not market-derived.
//
// MoneyPuck asks that scraping beyond its download page be approved first; the owner of this app chose to
// use it anyway for personal use. So: one request per day page per 10 minutes (1 minute while a game on that
// day is live), an honest user-agent, and if MoneyPuck refuses (403/429) we stop asking for an hour and the
// Elo backup carries NHL. Never work around a block. Credit: MoneyPuck.com.
const { fetchText, cached, nextDays } = require('../util');
const { norm } = require('../names');

const BASE = 'https://moneypuck.com/moneypuck/dates/';
let blockedUntil = 0;

const pct = s => { const v = parseFloat(String(s).replace('%', '')); return Number.isFinite(v) ? Math.round(v * 10) / 1000 : null; };

// One <tr> per game: [% | logo(alt = TEAM NAME) | time + preview?id= | logo | %]. Returns games whose two
// numbers were found and add up to 100% (± rounding); anything else is skipped rather than guessed.
function parseDay(html) {
  const out = [];
  for (const row of String(html).split(/<tr\b/i).slice(1)) {
    const teams = [...row.matchAll(/<img[^>]*logos\/([A-Z.]+)\.png["'][^>]*alt=["']([^"']+)["']/gi)].map(m => ({ code: m[1], name: m[2] }));
    const probs = [...row.matchAll(/<h2>\s*([\d.]+)%\s*<\/h2>/gi)].map(m => pct(m[1]));
    const id = (/preview\.htm\?id=(\d+)/.exec(row) || [])[1] || null;
    if (teams.length !== 2 || probs.length !== 2 || probs.some(p => p == null)) continue;
    if (Math.abs(probs[0] + probs[1] - 1) > 0.011) continue;
    out.push({ id, teams, probs });
  }
  return out;
}

async function dayPage(day, live) {
  return cached(`moneypuck:${day}`, live ? 60e3 : 10 * 60e3, async () => {
    if (Date.now() < blockedUntil) throw new Error('MoneyPuck refused recent requests; paused');
    try {
      return parseDay(await fetchText(`${BASE}${day}.htm`, { accept: 'text/html' }));
    } catch (e) {
      if (/HTTP (403|429)/.test(e.message)) blockedUntil = Date.now() + 3600e3;
      throw e;
    }
  });
}

const same = (mpName, team) => norm(mpName) === norm(team.name);

module.exports = {
  id: 'moneypuck',
  label: 'MoneyPuck',
  marketDerived: false,
  describe: 'MoneyPuck chance of winning, including overtime and shootout',
  parseDay,
  async run(key, sport, games) {
    const out = new Map();
    const days = nextDays(sport.schedule.daysAhead).filter(d => games.some(g => g.day && g.day.replace(/-/g, '') === d));
    const errs = [];
    for (const d of days) {
      const live = games.some(g => g.state === 'in' && g.day.replace(/-/g, '') === d);
      let rows;
      try { rows = await dayPage(d, live); } catch (e) { errs.push(e); continue; }
      for (const r of rows) {
        // Find the ESPN game with exactly these two teams on this day; orientation comes from the names.
        const g = games.find(x => x.day.replace(/-/g, '') === d &&
          ((same(r.teams[0].name, x.away) && same(r.teams[1].name, x.home)) || (same(r.teams[0].name, x.home) && same(r.teams[1].name, x.away))));
        if (!g) continue;
        const homeIdx = same(r.teams[0].name, g.home) ? 0 : 1;
        out.set(g.id, { home: r.probs[homeIdx], away: r.probs[1 - homeIdx], source: g.state === 'in' ? 'live' : 'pregame', updated: new Date().toISOString() });
      }
    }
    if (!out.size && errs.length) throw errs[0];
    return out;
  },
};
