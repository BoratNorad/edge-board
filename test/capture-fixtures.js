// Refresh test/fixtures/ from the live APIs: `node test/capture-fixtures.js`
// Saves one real scoreboard day per league trimmed to a handful of games, the summary (predictor +
// winprobability only) for each, and the matching Kalshi and Polymarket markets. Responses keep
// their real shape; only the lists are shortened and the huge per-event Polymarket market list is
// cut down to the moneyline plus the 1H moneyline look-alike that must be skipped.
// Bulky fields the app never reads (ESPN odds/leaders/headlines/links/stats, Polymarket description
// text) are dropped to keep the fixtures small; every field server.js reads is left untouched.
// After refreshing, update the expected values in mock-test.js.
const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, 'fixtures');
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const GAMMA = 'https://gamma-api.polymarket.com';

// Picked to cover: same-city teams on one day (NYJ, NYG, LAC), Miami (FL) vs Miami (OH), Louisiana vs
// UL Monroe vs Louisiana Tech, "X St." schools next to "X", live in-game probability (NBA), an FCS
// Kalshi market with no ESPN game, and Kalshi codes that differ from ESPN abbreviations.
const PLAN = {
  nfl: { espn: 'football/nfl', date: '20261129', abbrs: ['NYJ', 'NYG', 'LAC', 'WSH', 'TEN'], kalshi: 'KXNFLGAME', poly: '12185' },
  cfb: { espn: 'football/college-football', q: '&groups=80', date: '20261128', abbrs: ['OSU', 'MIA', 'ULM', 'UL', 'LT', 'KSU', 'OKST', 'MSU'], kalshi: 'KXNCAAFGAME', poly: '12756', extraKalshi: ['GRAM'] },
  nba: { espn: 'basketball/nba', date: '20261124', abbrs: ['DEN', 'WSH', 'ORL'], kalshi: 'KXNBAGAME', poly: '10345' },
};

async function get(url) {
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'edge-board-fixtures/1.0' } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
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
const save = (name, obj) => { fs.writeFileSync(path.join(OUT, name), JSON.stringify(obj, null, 1) + '\n'); console.log('wrote', name); };

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const sports = await get(`${GAMMA}/sports`);
  save('poly-sports.json', sports.filter(r => ['nfl', 'cfb', 'nba', 'cbb'].includes(r.sport)));

  for (const [key, P] of Object.entries(PLAN)) {
    const sb = await get(`${ESPN}/${P.espn}/scoreboard?dates=${P.date}&limit=500${P.q || ''}`);
    sb.events = sb.events.filter(e => e.competitions[0].competitors.some(c => P.abbrs.includes(c.team.abbreviation))).map(slimEvent);
    save(`espn-${key}-scoreboard.json`, sb);

    const summaries = {};
    for (const e of sb.events) {
      const s = await get(`${ESPN}/${P.espn}/summary?event=${e.id}`);
      summaries[e.id] = { predictor: s.predictor, winprobability: (s.winprobability || []).slice(-3), header: { id: s.header && s.header.id } };
    }
    save(`espn-${key}-summaries.json`, summaries);

    const km = await get(`${KALSHI}/markets?series_ticker=${P.kalshi}&status=open&limit=1000`);
    const codes = [...P.abbrs, ...(P.extraKalshi || [])];
    const kAbbr = { WSH: 'WAS', UL: 'ULL' }; // Kalshi ticker codes that differ from ESPN's
    const want = new Set(codes.map(c => kAbbr[c] || c));
    const events = new Set(km.markets.filter(m => want.has(m.ticker.split('-').pop())).map(m => m.event_ticker));
    km.markets = km.markets.filter(m => events.has(m.event_ticker));
    km.cursor = '';
    save(`kalshi-${key}-markets.json`, km);

    const evs = [];
    for (let off = 0; ; off += 100) {
      const page = await get(`${GAMMA}/events?series_id=${P.poly}&active=true&closed=false&limit=100&offset=${off}`);
      evs.push(...page);
      if (page.length < 100) break;
    }
    const names = new Set(sb.events.flatMap(e => e.competitions[0].competitors.map(c => c.team.location)));
    const keepTypes = new Set(['moneyline', 'first_half_moneyline']);
    const pe = evs
      .filter(e => (e.markets || []).some(m => m.sportsMarketType === 'moneyline' && !m.closed))
      .filter(e => {
        const ml = e.markets.find(m => m.sportsMarketType === 'moneyline');
        const t = String(e.title || '');
        return [...names].some(n => t.includes(n)) || /Ohio State|Miami|Louisiana|Kansas|Michigan|Nuggets|Wizards|Jets|Giants|Chargers|Commanders|Titans/.test(ml.question || '');
      })
      .map(e => {
        const seen = new Set();
        e.markets = e.markets.filter(m => keepTypes.has(m.sportsMarketType) && !seen.has(m.sportsMarketType) && seen.add(m.sportsMarketType));
        delete e.description; for (const m of e.markets) delete m.description;
        return e;
      });
    // one already-resolved event the parser must skip
    const done = evs.find(e => (e.markets || []).some(m => m.sportsMarketType === 'moneyline' && m.closed));
    if (done) { done.markets = done.markets.filter(m => m.sportsMarketType === 'moneyline'); delete done.description; for (const m of done.markets) delete m.description; pe.push(done); }
    save(`poly-${key}-events.json`, pe);
  }
})().catch(e => { console.error(e); process.exit(1); });
