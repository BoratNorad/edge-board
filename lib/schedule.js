'use strict';
// Game lists. Every game has the same shape whatever the source:
//   { id, sport, league, kind, start, day, state: 'pre'|'in', detail, neutral, versus,
//     home, away,            team or player: { id, abbr, name, short, location, nick, logo, score, rank }
//     models: {},            filled by model adapters: { [modelId]: { home, away, draw?, source, updated } }
//     kalshi: null, poly: null,   filled by venue matching
//     espnLive }             ESPN's in-game win probability from the scoreboard (ESPN adapter uses it)
const { getJSON, cached, etDay, nextDays, num } = require('./util');

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';

function espnTeam(c) {
  const t = c.team || {};
  const rank = c.curatedRank && c.curatedRank.current;
  return {
    id: t.id,
    abbr: t.abbreviation || '',
    name: t.displayName || '',
    short: t.shortDisplayName || t.name || '',
    location: t.location || '',
    nick: t.name || '',
    logo: t.logo || (t.logos && t.logos[0] && t.logos[0].href) || '',
    score: c.score != null ? String(c.score) : '',
    rank: rank && rank <= 25 ? rank : null,
  };
}

// One ESPN scoreboard day. Cached briefly: scores and live probabilities change, schedules don't.
function espnDay(path, query, day) {
  return cached(`espn:sb:${path}:${query || ''}:${day}`, 30e3,
    () => getJSON(`${ESPN}/${path}/scoreboard?dates=${day}&limit=500${query || ''}`));
}

async function espnSchedule(key, sport) {
  const S = sport.schedule;
  const boards = await Promise.allSettled(nextDays(S.daysAhead).map(d => espnDay(S.path, S.query, d)));
  if (!boards.some(b => b.status === 'fulfilled')) throw boards[0].reason;
  const events = new Map();
  for (const b of boards) if (b.status === 'fulfilled') for (const ev of b.value.events || []) events.set(String(ev.id), ev);
  const games = [];
  for (const ev of events.values()) {
    const comp = ev.competitions && ev.competitions[0];
    if (!comp) continue;
    const state = (ev.status && ev.status.type && ev.status.type.state) || 'pre';
    if (state === 'post') continue;
    const h = (comp.competitors || []).find(c => c.homeAway === 'home');
    const a = (comp.competitors || []).find(c => c.homeAway === 'away');
    if (!h || !a) continue;
    const live = comp.situation && comp.situation.lastPlay && comp.situation.lastPlay.probability;
    const lh = live && num(live.homeWinPercentage);
    games.push({
      id: String(ev.id), sport: key, league: key, kind: sport.kind, start: ev.date, day: etDay(new Date(ev.date)), state,
      detail: (ev.status && ev.status.type && ev.status.type.shortDetail) || '',
      neutral: !!comp.neutralSite, versus: false, home: espnTeam(h), away: espnTeam(a),
      models: {}, kalshi: null, poly: null,
      espnLive: state === 'in' && lh != null && lh >= 0 && lh <= 1 ? lh : null,
    });
  }
  return games;
}

const SOURCES = { espn: espnSchedule };
function loadSchedule(key, sport) {
  const fn = SOURCES[sport.schedule.src];
  if (!fn) return Promise.reject(new Error(`no schedule source "${sport.schedule.src}"`));
  return fn(key, sport);
}

module.exports = { loadSchedule, SOURCES, espnTeam, ESPN };
