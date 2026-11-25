'use strict';
// Assemble the board: for each sport, load games, attach Kalshi/Polymarket markets, run every model that
// covers it. Each piece is isolated: a broken source adds an error line for that sport, nothing more.
const { SPORTS } = require('./sports');
const { MODELS } = require('./models');
const { loadSchedule } = require('./schedule');
const { kalshiEvents, polyEvents } = require('./venues');
const { matchGame, matchSoccer } = require('./names');

function attach(games, events, venue, kind = 'two') {
  let matched = 0;
  for (const ev of events) {
    const labels = ev.sides.map(s => s.label);
    const hit = kind === 'three' ? matchSoccer(labels, ev.day, games) : matchGame(labels, ev.sides.map(s => s.code), ev.day, games);
    if (!hit) continue;
    matched++;
    const rec = { url: ev.url, ticker: ev.ticker || null, home: null, away: null };
    ev.sides.forEach((s, i) => { rec[hit.sideOf[i]] = s.price ? { ...s.price, label: s.label } : null; });
    if (ev.draw !== undefined) rec.draw = ev.draw;
    hit.game[venue] = rec;
  }
  return { listed: events.length, matched };
}

const msg = e => (e && e.message) || String(e);

async function buildSport(key, sport, errors) {
  const days = sport.schedule.daysAhead || 2;
  const [g, k, p] = await Promise.allSettled([loadSchedule(key, sport), kalshiEvents(sport), polyEvents(sport, days)]);
  if (g.status !== 'fulfilled') { errors.push(`${sport.label}: couldn’t load the schedule (${msg(g.reason)})`); return { games: [], stats: null }; }
  const games = g.value;
  const stats = { games: games.length, models: {} };
  if (k.status === 'fulfilled') stats.kalshi = attach(games, k.value, 'kalshi', sport.kind);
  else errors.push(`${sport.label}: couldn’t load Kalshi (${msg(k.reason)})`);
  if (p.status === 'fulfilled') stats.poly = attach(games, p.value, 'poly', sport.kind);
  else errors.push(`${sport.label}: couldn’t load Polymarket (${msg(p.reason)})`);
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
  // Until the UI reads `models`, expose the sport's first model that has a number as `espn`.
  for (const gm of games) {
    const first = sport.kind === 'two' && sport.models.map(id => gm.models[id]).find(Boolean);
    gm.espn = first ? { home: first.home, source: first.source } : null;
  }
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

module.exports = { buildBoard, buildSport, attach };
