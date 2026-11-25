// Refresh test/fixtures/ from the live APIs.
//   node test/capture-fixtures.js                 # every league, every source
//   node test/capture-fixtures.js cbb             # one league
//   node test/capture-fixtures.js nfl --only=poly # one source (espn | kalshi | poly)
// Saves one real scoreboard day per league trimmed to a handful of games, the summary (predictor +
// winprobability only) for each, and the Kalshi and Polymarket markets for those games. Responses keep
// their real shape; lists are shortened and bulky fields the app never reads (ESPN odds, leaders,
// headlines, links, stats; Polymarket description text) are dropped. Every field server.js reads is
// left untouched. ESPN days in PLAN go stale, so update them (and the expected values in
// mock-test.js) when you refresh.
const fs = require('fs');
const path = require('path');
const { SPORTS, matchGame } = require('../server.js');

const OUT = path.join(__dirname, 'fixtures');
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const GAMMA = 'https://gamma-api.polymarket.com';

// Picked to cover: same-city teams on one day (NYJ, NYG, LAC), Miami (FL) vs Miami (OH), Louisiana vs
// UL Monroe vs Louisiana Tech, "X St." schools next to "X", live in-game probability (NBA), Penn State
// and Penn State Abington on one day, Southern vs Southern Miss, school aliases (UAlbany, UConn,
// Hawai'i), games ESPN doesn't list, and Kalshi codes that differ from ESPN abbreviations.
//   abbrs: ESPN teams whose games to keep. kalshiCodes: Kalshi ticker suffixes to keep (adds
//   markets with no ESPN game). polyKeep: extra Polymarket outcomes to keep that should NOT match.
const PLAN = {
  nfl: { date: '20261129', abbrs: ['NYJ', 'NYG', 'LAC', 'WSH', 'TEN'], kalshiCodes: ['NYJ', 'NYG', 'LAC', 'WAS', 'TEN'] },
  cfb: { date: '20261128', abbrs: ['OSU', 'MIA', 'ULM', 'UL', 'LT', 'KSU', 'OKST', 'MSU'], kalshiCodes: ['OSU', 'MIA', 'ULM', 'ULL', 'LT', 'KSU', 'OKST', 'MSU', 'GRAM'] },
  nba: { date: '20261124', abbrs: ['DEN', 'WSH', 'ORL'], kalshiCodes: ['DEN', 'WAS', 'ORL'] },
  cbb: { date: '20261125', abbrs: ['UALB', 'HAW', 'SOU', 'PSU', 'PSAB', 'JWU', 'CONN', 'MISS'], kalshiCodes: ['ALBY', 'HAW', 'SOU', 'PSU', 'PSAB', 'JWRI', 'CONN', 'MISS'], kalshiDay: '26NOV25', polyKeep: /Johnson & Wales/ },
};

const args = process.argv.slice(2);
const leagues = args.filter(a => !a.startsWith('--'));
const only = (args.find(a => a.startsWith('--only=')) || '--only=espn,kalshi,poly').slice(7).split(',');

async function get(url) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'edge-board-fixtures/1.0' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
const file = name => path.join(OUT, name);
const save = (name, obj) => { fs.writeFileSync(file(name), JSON.stringify(obj, null, 1) + '\n'); console.log('wrote', name); };

const DROP_COMP = ['odds', 'leaders', 'headlines', 'highlights', 'broadcasts', 'geoBroadcasts', 'notes', 'tickets', 'format', 'details'];
const DROP_TEAM = ['statistics', 'leaders', 'records', 'linescores'];
function slimEvent(e) {
  delete e.links; delete e.weather;
  for (const c of e.competitions || []) {
    for (const k of DROP_COMP) delete c[k];
    for (const t of c.competitors || []) { for (const k of DROP_TEAM) delete t[k]; if (t.team) delete t.team.links; }
  }
  return e;
}
function slimMarket(m) {
  delete m.description;
  for (const e of m.events || []) { delete e.description; delete e.series; }
  return m;
}

// The same minimal game shape server.js builds, so matchGame can pick the Polymarket markets to keep.
const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
function gamesOf(sb) {
  return sb.events.map(ev => {
    const cs = ev.competitions[0].competitors;
    const t = c => ({ abbr: c.team.abbreviation, name: c.team.displayName, short: c.team.shortDisplayName, location: c.team.location, nick: c.team.name });
    return { day: ET.format(new Date(ev.date)), home: t(cs.find(c => c.homeAway === 'home')), away: t(cs.find(c => c.homeAway === 'away')) };
  });
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const [key, P] of Object.entries(PLAN)) {
    if (leagues.length && !leagues.includes(key)) continue;
    const S = SPORTS[key];
    const L = { espn: S.schedule.path, espnQuery: S.schedule.query, kalshi: S.kalshi[0].series, poly: S.poly.prefix, polyTag: S.poly.tag };

    if (only.includes('espn')) {
      const sb = await get(`${ESPN}/${L.espn}/scoreboard?dates=${P.date}&limit=500${L.espnQuery || ''}`);
      sb.events = sb.events.filter(e => e.competitions[0].competitors.some(c => P.abbrs.includes(c.team.abbreviation))).map(slimEvent);
      save(`espn-${key}-scoreboard.json`, sb);
      const summaries = {};
      for (const e of sb.events) {
        const s = await get(`${ESPN}/${L.espn}/summary?event=${e.id}`);
        summaries[e.id] = { predictor: s.predictor, winprobability: (s.winprobability || []).slice(-3), header: { id: s.header && s.header.id } };
      }
      save(`espn-${key}-summaries.json`, summaries);
    }

    if (only.includes('kalshi')) {
      const km = await get(`${KALSHI}/markets?series_ticker=${L.kalshi}&status=open&limit=1000`);
      const want = new Set(P.kalshiCodes);
      const events = new Set(km.markets
        .filter(m => want.has(m.ticker.split('-').pop()) && (!P.kalshiDay || m.event_ticker.includes(`-${P.kalshiDay}`)))
        .map(m => m.event_ticker));
      km.markets = km.markets.filter(m => events.has(m.event_ticker));
      km.cursor = '';
      save(`kalshi-${key}-markets.json`, km);
    }

    if (only.includes('poly')) {
      // Same request server.js makes, but a window around the fixture day instead of "now".
      const day = Date.parse(`${P.date.slice(0, 4)}-${P.date.slice(4, 6)}-${P.date.slice(6)}T12:00:00Z`);
      const qs = new URLSearchParams({ sports_market_types: 'moneyline', tag_id: L.polyTag, closed: 'false', limit: '100',
        end_date_min: new Date(Math.min(day - 864e5, Date.now() - 8 * 3600e3)).toISOString(), end_date_max: new Date(day + 2 * 864e5).toISOString() });
      const all = [];
      for (let page = 0; page < 20; page++) {
        qs.set('offset', String(page * 100));
        const batch = await get(`${GAMMA}/markets?${qs}`);
        all.push(...batch);
        if (batch.length < 100) break;
      }
      const games = gamesOf(JSON.parse(fs.readFileSync(file(`espn-${key}-scoreboard.json`), 'utf8')));
      const day0 = m => ET.format(new Date(String(m.gameStartTime || m.endDate || '').replace(' ', 'T').replace(/\+00$/, 'Z')));
      const keep = all.filter(m => {
        let o; try { o = JSON.parse(m.outcomes); } catch (_) { return false; }
        if (!m.slug.startsWith(`${L.poly}-`) || o.length !== 2) return false;
        return matchGame(o, ['', ''], day0(m), games) || (P.polyKeep && o.some(x => P.polyKeep.test(x)));
      });
      // Decoys the parser must reject: other sports under the same tag, and Yes/No "moneyline" futures.
      const decoys = all.filter(m => !m.slug.startsWith(`${L.poly}-`)).slice(0, 2);
      save(`poly-${key}-markets.json`, [...keep, ...decoys].map(slimMarket));
    }
  }
})().catch(e => { console.error(e); process.exit(1); });
