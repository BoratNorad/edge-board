'use strict';
// Assemble the board: for each sport, load games, attach Kalshi/Polymarket markets, run every model that
// covers it. Each piece is isolated: a broken source adds an error line for that sport, nothing more.
const { SPORTS } = require('./sports');
const { MODELS } = require('./models');
const { loadSchedule } = require('./schedule');
const { kalshiEvents, polyEvents } = require('./venues');
const { matchGame, matchSoccer, matchPlayer, playerTokens } = require('./names');
const { etDay } = require('./util');

// Pair each market with a game. A market whose date is exact (dayExact) must be on the game's own day;
// if two markets still claim one game, the closer date wins, never simply the last one read.
function attach(games, events, venue, kind = 'two') {
  const claim = new Map(); // game -> day difference of the market attached to it
  for (const ev of events) {
    const labels = ev.sides.map(s => s.label);
    const maxDiff = ev.dayExact ? 0 : 1;
    const hit = kind === 'three' ? matchSoccer(labels, ev.day, games, maxDiff) : matchGame(labels, ev.sides.map(s => s.code), ev.day, games, maxDiff);
    if (!hit) continue;
    const dd = hit.dd || 0;
    if (claim.has(hit.game) && claim.get(hit.game) <= dd) continue;
    claim.set(hit.game, dd);
    const rec = { url: ev.url, ticker: ev.ticker || null, home: null, away: null };
    ev.sides.forEach((s, i) => { rec[hit.sideOf[i]] = s.price ? { ...s.price, label: s.label } : null; });
    if (ev.draw !== undefined) rec.draw = ev.draw;
    hit.game[venue] = rec;
  }
  return { listed: events.length, matched: claim.size };
}

const msg = e => (e && e.message) || String(e);

// Tennis has no schedule source we can use, so its games are the markets themselves: every Kalshi match is
// a game (its two players as away/home, in Kalshi's order); a Polymarket match joins the Kalshi game whose
// two players both match it (each uniquely, within a day), or becomes a game of its own.
function player(label, code) {
  const t = playerTokens(label);
  return { id: t.join('-'), abbr: code || '', name: label, short: label.trim(), location: '', nick: '', logo: '', score: '', rank: null };
}
function marketGames(key, sport, kEvents, pEvents) {
  const games = [];
  const now = Date.now();
  const mk = (id, ev, a, b) => {
    const start = ev.start || (ev.day ? ev.day + 'T12:00:00Z' : new Date().toISOString());
    return { id, sport: key, league: key, kind: sport.kind, start, day: ev.day || etDay(new Date(start)),
      state: Date.parse(start) <= now ? 'in' : 'pre', detail: ev.event || '', neutral: true, versus: true,
      away: a, home: b, models: {}, kalshi: null, poly: null, event: ev.event || null };
  };
  const kStats = { listed: kEvents.length, matched: 0 }, pStats = { listed: pEvents.length, matched: 0 };
  for (const ev of kEvents) {
    const g = mk(ev.ticker, ev, player(ev.sides[0].label, ev.sides[0].code), player(ev.sides[1].label, ev.sides[1].code));
    g.kalshi = { url: ev.url, ticker: ev.ticker,
      away: ev.sides[0].price ? { ...ev.sides[0].price, label: ev.sides[0].label } : null,
      home: ev.sides[1].price ? { ...ev.sides[1].price, label: ev.sides[1].label } : null };
    games.push(g);
    kStats.matched++;
  }
  for (const ev of pEvents) {
    const near = games.filter(g => !ev.day || Math.abs(Date.parse(g.day) - Date.parse(ev.day)) <= 864e5);
    const people = near.flatMap(g => [{ name: g.away.name, g, side: 'away' }, { name: g.home.name, g, side: 'home' }]);
    const x = matchPlayer(ev.sides[0].label, people), y = matchPlayer(ev.sides[1].label, people);
    let g = x && y && x.item.g === y.item.g && x.item.side !== y.item.side ? x.item.g : null;
    const sideOf = g ? [x.item.side, y.item.side] : ['away', 'home'];
    if (g) pStats.matched++;
    else { g = mk('poly:' + ev.slug, ev, player(ev.sides[0].label), player(ev.sides[1].label)); games.push(g); }
    const rec = { url: ev.url, ticker: null, home: null, away: null };
    ev.sides.forEach((s, i) => { rec[sideOf[i]] = s.price ? { ...s.price, label: s.label } : null; });
    g.poly = rec;
  }
  return { games, kStats, pStats };
}

async function buildSport(key, sport, errors) {
  const days = sport.schedule.daysAhead || 2;
  const fromMarkets = sport.schedule.src === 'markets';
  const [g, k, p] = await Promise.allSettled([fromMarkets ? Promise.resolve(null) : loadSchedule(key, sport), kalshiEvents(sport), polyEvents(sport, days)]);
  if (k.status !== 'fulfilled') errors.push(`${sport.label}: couldn’t load Kalshi (${msg(k.reason)})`);
  if (p.status !== 'fulfilled') errors.push(`${sport.label}: couldn’t load Polymarket (${msg(p.reason)})`);
  let games, stats;
  if (fromMarkets) {
    const r = marketGames(key, sport, k.status === 'fulfilled' ? k.value : [], p.status === 'fulfilled' ? p.value : []);
    games = r.games;
    stats = { games: games.length, models: {} };
    if (k.status === 'fulfilled') stats.kalshi = r.kStats;
    if (p.status === 'fulfilled') stats.poly = r.pStats;
  } else {
    if (g.status !== 'fulfilled') { errors.push(`${sport.label}: couldn’t load the schedule (${msg(g.reason)})`); return { games: [], stats: null }; }
    games = g.value;
    stats = { games: games.length, models: {} };
    if (k.status === 'fulfilled') stats.kalshi = attach(games, k.value, 'kalshi', sport.kind);
    if (p.status === 'fulfilled') stats.poly = attach(games, p.value, 'poly', sport.kind);
  }
  await Promise.all(sport.models.map(async id => {
    const M = MODELS[id];
    if (!M) return;
    try {
      const probs = await M.run(key, sport, games);
      for (const gm of games) {
        const v = probs.get(gm.id);
        if (v) gm.models[id] = { ...v, label: M.label, marketDerived: !!M.marketDerived };
      }
      stats.models[id] = probs.size;
    } catch (e) {
      errors.push(`${sport.label}: ${M.label} unavailable (${msg(e)})`);
      stats.models[id] = 0;
    }
  }));
  return { games, stats };
}

async function buildBoard(sports = SPORTS) {
  const errors = [];
  const stats = {};
  const all = [];
  await Promise.all(Object.entries(sports).map(async ([key, sport]) => {
    const r = await buildSport(key, sport, errors);
    if (r.stats) stats[key] = r.stats;
    all.push(...r.games);
  }));
  all.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const models = Object.fromEntries(Object.values(MODELS).map(m => [m.id, { label: m.label, marketDerived: !!m.marketDerived, describe: m.describe }]));
  const sportList = Object.fromEntries(Object.entries(sports).map(([k, s]) => [k, { label: s.label, kind: s.kind, models: s.models }]));
  return { updated: new Date().toISOString(), games: all, stats, errors, models, sports: sportList };
}

module.exports = { buildBoard, buildSport, attach, marketGames };
