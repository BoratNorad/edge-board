'use strict';
/*
 * Edge Board
 * Pulls ESPN win probabilities plus Kalshi and Polymarket game prices for
 * NFL, college football and NBA, matches them up, and serves a phone-sized
 * web app. No dependencies: needs Node 18+ (built-in fetch).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const BOARD_TTL = Number(process.env.BOARD_TTL_MS || 45000);

const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const GAMMA = 'https://gamma-api.polymarket.com';

const LEAGUES = {
  // poly = Polymarket slug prefix; polyTag = Gamma tag id that /markets filters by (CBB's own tag 101178
  // returns nothing there, so it uses 100639 "games", all sports, narrowed by the slug prefix).
  // espnQuery groups: 80 = FBS, 50 = all of Division I.
  nfl: { label: 'NFL', espn: 'football/nfl', kalshi: 'KXNFLGAME', kalshiSlug: 'nfl-game', poly: 'nfl', polyTag: '450', daysAhead: 7 },
  cfb: { label: 'CFB', espn: 'football/college-football', espnQuery: '&groups=80', kalshi: 'KXNCAAFGAME', kalshiSlug: 'college-football-game', poly: 'cfb', polyTag: '100351', daysAhead: 7 },
  nba: { label: 'NBA', espn: 'basketball/nba', kalshi: 'KXNBAGAME', kalshiSlug: 'nba-game', poly: 'nba', polyTag: '745', daysAhead: 2 },
  cbb: { label: 'CBB', espn: 'basketball/mens-college-basketball', espnQuery: '&groups=50', kalshi: 'KXNCAAMBGAME', kalshiSlug: 'mens-college-basketball-game', poly: 'cbb', polyTag: '100639', daysAhead: 2 },
};

/* ---------- helpers ---------- */

async function getJSON(url, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: { accept: 'application/json', 'user-agent': 'edge-board/1.0' },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
    return await r.json();
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      try { await fn(items[k], k); } catch (_) { /* one bad item shouldn't sink the board */ }
    }
  });
  await Promise.all(workers);
}

const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
function etDay(d) { return isNaN(d) ? null : ET.format(d); } // "2026-11-24"
function dayDiff(a, b) {
  if (!a || !b) return 0;
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
}
const MONTHS = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
function kalshiDay(ticker) {
  const m = /-(\d{2})([A-Z]{3})(\d{2})/.exec(ticker || '');
  return m && MONTHS[m[2]] ? `20${m[1]}-${MONTHS[m[2]]}-${m[3]}` : null;
}
function num(x) { const v = typeof x === 'string' ? parseFloat(x) : x; return Number.isFinite(v) ? v : null; }
function validPrice(p) { return p != null && p > 0 && p < 1 ? Math.round(p * 10000) / 10000 : null; }
function parseArr(x) { if (Array.isArray(x)) return x; try { const v = JSON.parse(x); return Array.isArray(v) ? v : null; } catch (_) { return null; } }

/* ---------- team-name matching ---------- */

function norm(s) {
  const n = String(s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/\bst\.?(?=\s|$)/g, 'state')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^la(?= )/, 'los angeles'); // ESPN says "LA Clippers", Kalshi says "Los Angeles C"
  return ALIAS[n] || n;
}

// Market spellings that ESPN writes differently (keys and values are already normalized, so "St." is
// "state"). Applied to a whole label, and to the school part of a Polymarket "School Nickname" label.
// Never add a bare city that is also a pro team ("detroit"): aliases apply to every league.
const ALIAS = {
  'louisiana monroe': 'ul monroe',
  'miami fl': 'miami',
  'miami florida': 'miami',
  'miami ohio': 'miami oh',
  'umass': 'massachusetts',
  'fiu': 'florida international',
  'southern university': 'southern',
  'university at albany': 'ualbany',
  'albany': 'ualbany',
  'mississippi': 'ole miss',
  'hawaii': 'hawai i',
  'appalachian state': 'app state',
  'southeastern louisiana': 'se louisiana',
  'usc upstate': 'south carolina upstate',
  'connecticut': 'uconn',
  'csun': 'cal state northridge',
  'bakersfield': 'cal state bakersfield',
  'siue': 'siu edwardsville',
  'uncw': 'unc wilmington',
  'north carolina state': 'nc state',
  'state thomas mn': 'state thomas',
  'montreat college': 'montreat',
  'detroit titans': 'detroit mercy titans',
  'florida international golden panthers': 'florida international panthers',
};

function teamNames(t) {
  return [t.name, t.short, t.location, t.nick, `${t.location} ${t.nick}`].filter(Boolean);
}

// Kalshi abbreviates same-city teams as city + first letter of the nickname ("Los Angeles L",
// "New York J"). Accept a label only if it is the ESPN city followed by the start of the nickname,
// where each nickname word is complete or a single letter. Never accept a bare prefix of a longer
// school name, which is how "Ohio" ≠ "Ohio State", "Southern" ≠ "Southern Miss", "Kent" ≠ "Kentucky".
function cityPlusNick(lt, team) {
  const nick = norm(team.nick).split(' ').filter(Boolean);
  if (!nick.length) return false;
  for (const full of [team.name, `${team.location} ${team.nick}`]) {
    const ft = norm(full).split(' ');
    const base = ft.length - nick.length;
    if (base < 1 || ft.slice(base).join(' ') !== nick.join(' ')) continue;
    const rest = lt.slice(base);
    if (lt.length <= base || rest.length > nick.length) continue;
    if (ft.slice(0, base).join(' ') !== lt.slice(0, base).join(' ')) continue;
    if (rest.every((w, i) => w === nick[i] || (i === rest.length - 1 && w.length === 1 && nick[i].startsWith(w)))) return true;
  }
  return false;
}

// Polymarket college labels are "School Nickname" ("Hawaii Rainbow Warriors"). If the nickname is
// exactly ESPN's, compare the school part through ALIAS. A different nickname never matches.
function schoolPlusNick(lt, team) {
  const nick = norm(team.nick).split(' ').filter(Boolean);
  if (!nick.length || lt.length <= nick.length || lt.slice(-nick.length).join(' ') !== nick.join(' ')) return false;
  const school = lt.slice(0, -nick.length).join(' ');
  return (ALIAS[school] || school) === norm(team.location);
}

// How well a market's label ("Los Angeles L", "Ohio St.", "Chiefs") fits an ESPN team.
// 3 = same name, 2.5 = same abbreviation, 2 = city + partial nickname, 0 = no match.
function nameScore(label, team, code) {
  const L = norm(label);
  if (!L) return 0;
  let best = 0;
  for (const n of teamNames(team)) if (L === norm(n)) best = 3;
  if (!best && schoolPlusNick(L.split(' '), team)) best = 3;
  if (!best && cityPlusNick(L.split(' '), team)) best = 2;
  if (team.abbr && label.trim().toUpperCase() === team.abbr.toUpperCase()) best = Math.max(best, 2.5);
  if (best > 0 && code && team.abbr && code.toUpperCase() === team.abbr.toUpperCase()) best += 0.5;
  return best;
}

// Find the ESPN game for a two-sided market. Returns { game, sideOf: ['home'|'away', ...] }.
function matchGame(labels, codes, day, games) {
  let best = null;
  for (const g of games) {
    const dd = Math.abs(dayDiff(day, g.day));
    if (day && dd > 1) continue;
    const a0 = nameScore(labels[0], g.away, codes[0]), h1 = nameScore(labels[1], g.home, codes[1]);
    const h0 = nameScore(labels[0], g.home, codes[0]), a1 = nameScore(labels[1], g.away, codes[1]);
    const opts = [];
    if (a0 > 0 && h1 > 0) opts.push({ s: a0 + h1, sideOf: ['away', 'home'] });
    if (h0 > 0 && a1 > 0) opts.push({ s: h0 + a1, sideOf: ['home', 'away'] });
    for (const o of opts) {
      const score = o.s - dd * 0.25;
      if (o.s >= 3 && (!best || score > best.score)) best = { game: g, sideOf: o.sideOf, score };
    }
  }
  return best;
}

/* ---------- ESPN ---------- */

function team(c) {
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

const summaryCache = new Map();
async function espnProb(L, g) {
  const ttl = g.state === 'in' ? 30e3 : 10 * 60e3;
  const hit = summaryCache.get(g.id);
  if (hit && Date.now() - hit.t < ttl) return hit.v;
  let v = null;
  try {
    const s = await getJSON(`${ESPN}/${L.espn}/summary?event=${g.id}`, 15000);
    const wp = s.winprobability;
    if (g.state === 'in' && Array.isArray(wp) && wp.length) {
      const x = num(wp[wp.length - 1].homeWinPercentage);
      if (x != null && x >= 0 && x <= 1) v = { home: x, source: 'live' };
    }
    if (!v && s.predictor) {
      const hp = num(s.predictor.homeTeam && s.predictor.homeTeam.gameProjection);
      const ap = num(s.predictor.awayTeam && s.predictor.awayTeam.gameProjection);
      if (hp != null && ap != null && hp + ap > 0) v = { home: hp / (hp + ap), source: 'pregame' };
      else if (hp != null) v = { home: hp / 100, source: 'pregame' };
    }
    summaryCache.set(g.id, { t: Date.now(), v });
  } catch (_) {
    if (hit) return hit.v;
  }
  return v;
}

async function espnGames(key) {
  const L = LEAGUES[key];
  // ESPN's scoreboard no longer accepts dates=YYYYMMDD-YYYYMMDD (HTTP 400), so fetch one ET day at a time.
  const now = Date.now();
  const days = [...new Set(Array.from({ length: L.daysAhead + 1 }, (_, i) => etDay(new Date(now + i * 864e5)).replace(/-/g, '')))];
  const boards = await Promise.allSettled(days.map(d => getJSON(`${ESPN}/${L.espn}/scoreboard?dates=${d}&limit=500${L.espnQuery || ''}`)));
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
    const g = {
      id: String(ev.id), league: key, start: ev.date, day: etDay(new Date(ev.date)), state,
      detail: (ev.status && ev.status.type && ev.status.type.shortDetail) || '',
      neutral: !!comp.neutralSite, home: team(h), away: team(a), espn: null, kalshi: null, poly: null,
    };
    const live = comp.situation && comp.situation.lastPlay && comp.situation.lastPlay.probability;
    const lh = live && num(live.homeWinPercentage);
    if (state === 'in' && lh != null) g.espn = { home: lh, source: 'live' };
    games.push(g);
  }
  await mapLimit(games.filter(g => !g.espn), 6, async g => { g.espn = await espnProb(L, g); });
  return games;
}

/* ---------- Kalshi ---------- */

function kPrice(m, key) {
  const d = num(m[key + '_dollars']);
  if (d != null) return validPrice(d);
  const c = num(m[key]);
  return c != null ? validPrice(c / 100) : null;
}

async function kalshiEvents(key) {
  const L = LEAGUES[key];
  const markets = [];
  let cursor = '';
  for (let i = 0; i < 5; i++) {
    const d = await getJSON(`${KALSHI}/markets?series_ticker=${L.kalshi}&status=open&limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    const batch = d.markets || [];
    markets.push(...batch);
    cursor = d.cursor;
    if (!cursor || !batch.length) break;
  }
  const byEvent = new Map();
  for (const m of markets) {
    if (!m.event_ticker) continue;
    if (!byEvent.has(m.event_ticker)) byEvent.set(m.event_ticker, []);
    byEvent.get(m.event_ticker).push(m);
  }
  const out = [];
  for (const [ticker, ms] of byEvent) {
    const sides = ms
      .filter(m => !/^(tie|draw)$/i.test(String(m.yes_sub_title || '').trim()))
      .map(m => ({ label: String(m.yes_sub_title || '').trim() || m.ticker.split('-').pop(), code: m.ticker.split('-').pop(), m }));
    if (sides.length !== 2) continue;
    const hasTie = ms.length > 2;
    sides.forEach((s, i) => {
      const yes = kPrice(s.m, 'yes_ask');
      const noOther = hasTie ? null : kPrice(sides[1 - i].m, 'no_ask'); // NO on the opponent = YES on this team
      s.price = yes != null && (noOther == null || yes <= noOther)
        ? { ask: yes, via: 'yes', ticker: s.m.ticker }
        : noOther != null ? { ask: noOther, via: 'no', ticker: sides[1 - i].m.ticker } : null;
      s.volume = num(s.m.volume_fp) || num(s.m.volume) || 0;
    });
    // Game page: kalshi.com/markets/<series>/<series-title-slug>/<event>, e.g. /markets/kxnflgame/nfl-game/kxnflgame-26dec07dalsea
    const url = `https://kalshi.com/markets/${L.kalshi.toLowerCase()}/${L.kalshiSlug}/${ticker.toLowerCase()}`;
    out.push({ ticker, day: kalshiDay(ticker), sides, url });
  }
  return out;
}

/* ---------- Polymarket ---------- */

// Full-game moneylines only. /events carries every prop market (one page of 100 college basketball
// events is ~17 MB) and caps pages at 100, so ask /markets for sportsMarketType=moneyline inside the
// league's date window and page through it. endDate is the scheduled start, so the window starts
// 8 hours back to keep games in progress.
function isGameLine(m, prefix) {
  if (!m || m.closed === true || m.active === false || m.acceptingOrders === false) return false;
  if (String(m.sportsMarketType || '').toLowerCase() !== 'moneyline') return false; // not first_half_moneyline etc.
  if (!String(m.slug || '').startsWith(prefix)) return false;                     // drops other sports and futures
  const o = parseArr(m.outcomes);
  return !!o && o.length === 2 && !/^(yes|no)$/i.test(String(o[0]));
}

async function polyEvents(key) {
  const L = LEAGUES[key];
  const now = Date.now();
  const qs = new URLSearchParams({
    sports_market_types: 'moneyline', tag_id: L.polyTag, closed: 'false', limit: '100',
    end_date_min: new Date(now - 8 * 3600e3).toISOString(),
    end_date_max: new Date(now + (L.daysAhead + 1) * 864e5).toISOString(),
  });
  const markets = new Map();
  for (let page = 0; page < 20; page++) {
    qs.set('offset', String(page * 100));
    const batch = await getJSON(`${GAMMA}/markets?${qs}`);
    if (!Array.isArray(batch)) break;
    for (const m of batch) if (isGameLine(m, `${L.poly}-`)) markets.set(m.slug, m);
    if (batch.length < 100) break;
  }
  const out = [];
  for (const m of markets.values()) {
    const outcomes = parseArr(m.outcomes);
    const ev = (Array.isArray(m.events) && m.events[0]) || { slug: m.slug };
    const bid0 = validPrice(num(m.bestBid)), ask0 = validPrice(num(m.bestAsk));
    let prices;
    if (ask0 != null && bid0 != null) {
      prices = [{ ask: ask0, approx: false }, { ask: validPrice(1 - bid0), approx: false }];
    } else {
      const last = (parseArr(m.outcomePrices) || []).map(num);
      prices = last.map(p => ({ ask: validPrice(p != null ? p + 0.01 : null), approx: true }));
    }
    // Slug dates are UTC ("nfl-gb-la-2026-11-26" kicks off 8pm ET on the 25th), so prefer the start time in ET.
    const slugDay = /(\d{4}-\d{2}-\d{2})/.exec(ev.slug || '');
    const startRaw = m.gameStartTime || ev.startTime;
    const day = etDay(new Date(String(startRaw || '').replace(' ', 'T').replace(/\+00$/, 'Z'))) || (slugDay && slugDay[1]);
    out.push({
      slug: ev.slug, day, url: ev.slug ? `https://polymarket.com/event/${ev.slug}` : 'https://polymarket.com/sports',
      sides: outcomes.map((label, i) => ({ label: String(label), code: '', price: prices[i] && prices[i].ask != null ? prices[i] : null })),
      volume: num(m.volume) || num(ev.volume) || 0,
    });
  }
  return out;
}

/* ---------- board ---------- */

function attach(games, events, venue) {
  let matched = 0;
  for (const ev of events) {
    const hit = matchGame(ev.sides.map(s => s.label), ev.sides.map(s => s.code), ev.day, games);
    if (!hit) continue;
    matched++;
    const rec = { url: ev.url, ticker: ev.ticker || null, home: null, away: null };
    ev.sides.forEach((s, i) => { rec[hit.sideOf[i]] = s.price ? { ...s.price, label: s.label } : null; });
    hit.game[venue] = rec;
  }
  return { listed: events.length, matched };
}

async function buildBoard() {
  const errors = [];
  const stats = {};
  const all = [];
  await Promise.all(Object.keys(LEAGUES).map(async key => {
    const L = LEAGUES[key];
    const [g, k, p] = await Promise.allSettled([espnGames(key), kalshiEvents(key), polyEvents(key)]);
    if (g.status !== 'fulfilled') { errors.push(`${L.label}: couldn’t load ESPN games (${g.reason && g.reason.message})`); return; }
    const games = g.value;
    stats[key] = { games: games.length };
    if (k.status === 'fulfilled') stats[key].kalshi = attach(games, k.value, 'kalshi');
    else errors.push(`${L.label}: couldn’t load Kalshi (${k.reason && k.reason.message})`);
    if (p.status === 'fulfilled') stats[key].poly = attach(games, p.value, 'poly');
    else errors.push(`${L.label}: couldn’t load Polymarket (${p.reason && p.reason.message})`);
    all.push(...games);
  }));
  all.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return { updated: new Date().toISOString(), games: all, stats, errors };
}

let board = null, boardAt = 0, inflight = null;
function getBoard(force) {
  const age = Date.now() - boardAt;
  if (board && (age < BOARD_TTL || (force && age < 10e3))) return Promise.resolve(board);
  if (!inflight) {
    inflight = buildBoard()
      .then(b => { board = b; boardAt = Date.now(); return b; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/* ---------- http ---------- */

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.js': 'text/javascript' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (url.pathname === '/api/board') {
    try {
      const b = await getBoard(url.searchParams.has('fresh'));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(b));
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: String(e.message || e) }));
    }
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Edge Board on http://localhost:${PORT}`));
}

module.exports = { buildBoard, matchGame, nameScore, norm, kalshiDay, LEAGUES, espnGames, kalshiEvents, polyEvents };
