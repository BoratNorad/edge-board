'use strict';
// Tennis Abstract (Jeff Sackmann): Elo-based tournament forecasts. Each current-tournament page
// (tennisabstract.com/current/<Year><Event>.html, linked from the home page) carries a table of every
// player's chance of reaching each later round ("projCurrent") and the list of upcoming matches. For an
// upcoming match A vs B, A's chance of winning = A's chance of reaching the next round, divided by A's
// chance of being in this one (100% for both players of a pending match). The pair must add to 100% at
// that column, which also proves they are each other's opponent; otherwise the match is skipped.
// Not market-derived. Measures the chance of winning the match; it does not model retirements, while
// Kalshi pays the player who advances on a mid-match retirement (and voids a walkover at a fair price).
//
// robots.txt allows /current/ and the home page (it disallows /jsfrags/, /jsmatches/, /jsplayers/, which we
// never request). Pages refresh at most every 30 minutes, home page hourly, 1 s apart.
const { fetchText, cached, mapLimit } = require('../util');
const { matchPlayer } = require('../names');

const HOME = 'https://www.tennisabstract.com/';

const strip = s => String(s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const jsVar = (html, name) => { const m = new RegExp(`var ${name} = '([\\s\\S]*?)';\\s*\\n`).exec(html); return m ? m[1] : ''; };
const playerName = cell => { const m = /<a[^>]*>([^<]+)<\/a>/.exec(cell); return m ? m[1].trim() : null; };

function tournamentLinks(homeHtml, tour) {
  const links = [...new Set([...String(homeHtml).matchAll(/href=["'](https?:\/\/(?:www\.)?tennisabstract\.com\/current\/[^"']+\.html)["']/gi)].map(m => m[1].replace(/^http:/, 'https:')))];
  return links.filter(u => (tour === 'wta') === /\/\d{4}WTA/i.test(u));
}

// Returns { name, rounds: [col names], players: Map(name -> [probabilities 0..1 per column]), upcoming: [{ round, a, b, live }] }
function parseTournament(html) {
  const title = (/<title>([^<]*)<\/title>/i.exec(html) || [])[1] || '';
  const proj = jsVar(html, 'projCurrent');
  const rows = proj.split(/<tr>/i).slice(1);
  if (!rows.length) return null;
  const head = rows[0].split(/<td[^>]*>/i).slice(1).map(strip);
  const players = new Map();
  for (const r of rows.slice(1)) {
    const cells = r.split(/<td[^>]*>/i).slice(1);
    const name = playerName(cells[0] || '');
    if (!name) continue;
    players.set(name, cells.slice(1).map(c => { const v = parseFloat(strip(c)); return Number.isFinite(v) ? v / 100 : null; }));
  }
  const upcoming = [];
  for (const line of jsVar(html, 'upcomingSingles').split(/<br\s*\/?>/i)) {
    const m = /^\s*([A-Z0-9]+):\s*(.*)$/.exec(strip(line.replace(/<a[^>]*>\[[^\]]*\]<\/a>/g, ' [score] ')));
    if (!m) continue;
    const names = [...line.matchAll(/<a[^>]*>([^<[]+)<\/a>/g)].map(x => x[1].trim());
    if (names.length < 2) continue;
    upcoming.push({ round: m[1], a: names[0], b: names[1], live: /\[score\]/.test(m[2]) });
  }
  return { name: title.replace(/\s*Forecast\s*$/i, '').trim(), rounds: head.slice(1), players, upcoming };
}

// A's chance of beating B in their pending match, from the forecast table, or null if it doesn't check out.
function matchProb(t, a, b) {
  const pa = t.players.get(a), pb = t.players.get(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < pa.length; i++) {
    const x = pa[i], y = pb[i];
    if (x == null || y == null) continue;
    if (x >= 0.9995 && y >= 0.9995) continue;          // both still certain to be here: the match is later
    const prevA = i > 0 && pa[i - 1] != null ? pa[i - 1] : 1, prevB = i > 0 && pb[i - 1] != null ? pb[i - 1] : 1;
    if (prevA < 0.9995 || prevB < 0.9995) return null; // not a pending match between these two
    if (Math.abs(x + y - 1) > 0.006) return null;       // they must split this round between them
    return x;
  }
  return null;
}

// "2026SanSalvadorChallenger.html" belongs to markets whose event says "ATP Challenger San Salvador Round Of 16".
const squash = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]/g, '');
function wanted(url, events) {
  if (!events.length) return true; // markets didn't say which tournament: fetch them all
  const page = decodeURIComponent(url.split('/').pop()).replace(/\.html$/i, '').replace(/^\d{4}/, '');
  const slug = squash(page.replace(/challenger|wta|atp|125|250|500|1000|\d/gi, ''));
  return slug.length >= 3 && events.some(e => squash(e).includes(slug));
}

async function tournaments(tour, events = []) {
  const home = await cached('ta:home', 3600e3, () => fetchText(HOME, { accept: 'text/html' }));
  const urls = tournamentLinks(home, tour).filter(u => wanted(u, events));
  const out = [];
  await mapLimit(urls, 1, async u => {
    const t = await cached(`ta:${u}`, 30 * 60e3, async () => parseTournament(await fetchText(u, { accept: 'text/html', ms: 15000 })));
    if (t) out.push({ ...t, url: u });
  });
  return out;
}

module.exports = {
  id: 'tennis-abstract',
  label: 'Tennis Abstract',
  marketDerived: false,
  describe: 'Tennis Abstract Elo forecast: chance of winning the match (retirements not modelled)',
  parseTournament, matchProb, tournamentLinks, wanted,
  async run(key, sport, games) {
    const events = [...new Set(games.map(g => g.event).filter(Boolean))];
    const ts = await tournaments(sport.tour, games.some(g => !g.event) ? [] : events);
    const pending = [];
    for (const t of ts) for (const u of t.upcoming) {
      if (u.live) continue; // forecast is pre-match; don't compare it with in-play prices
      const p = matchProb(t, u.a, u.b);
      if (p != null) pending.push({ a: u.a, b: u.b, p, t: t.name });
    }
    const out = new Map();
    for (const g of games) {
      if (g.state === 'in') continue;
      // both players must match the same forecast match, each uniquely among all forecast players
      const all = pending.flatMap(m => [{ name: m.a, m, side: 'a' }, { name: m.b, m, side: 'b' }]);
      const h = matchPlayer(g.home.name, all), a = matchPlayer(g.away.name, all);
      if (!h || !a || h.item.m !== a.item.m || h.item.side === a.item.side) continue;
      const pa = h.item.m.p; // chance that forecast player "a" wins
      const home = h.item.side === 'a' ? pa : 1 - pa;
      out.set(g.id, { home, away: 1 - home, source: 'pregame', updated: new Date().toISOString(), event: h.item.m.t });
    }
    return out;
  },
};
