// Refresh fixtures for the sports added after the first four (capture-fixtures.js covers NFL/CFB/NBA/CBB).
//   node test/capture-sources.js nhl soccer tennis
// One real sample per source, trimmed to a few games; fields the code reads are left untouched.
// After refreshing, update the expected values in mock-test.js.
const fs = require('fs');
const path = require('path');
const { SPORTS } = require('../server.js');

const OUT = path.join(__dirname, 'fixtures');
const UA = 'edge-board-fixtures/2.0 (personal, non-commercial)';
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const GAMMA = 'https://gamma-api.polymarket.com';
const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const today = ET.format(new Date()).replace(/-/g, '');

async function get(url, text) {
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return text ? r.text() : r.json();
}
const save = (name, body) => {
  fs.writeFileSync(path.join(OUT, name), typeof body === 'string' ? body : JSON.stringify(body, null, 1) + '\n');
  console.log('wrote', name);
};
const slimMarket = m => { delete m.description; for (const e of m.events || []) { delete e.description; delete e.series; } return m; };
function slimEspn(ev) {
  delete ev.links; delete ev.weather;
  for (const c of ev.competitions || []) {
    for (const k of ['odds', 'leaders', 'headlines', 'highlights', 'broadcasts', 'geoBroadcasts', 'notes', 'tickets', 'format', 'details']) delete c[k];
    for (const t of c.competitors || []) { for (const k of ['statistics', 'leaders', 'records', 'linescores']) delete t[k]; if (t.team) delete t.team.links; }
  }
  return ev;
}
async function polyWindow(tag, days) {
  const qs = new URLSearchParams({ sports_market_types: 'moneyline', tag_id: tag, closed: 'false', limit: '100',
    end_date_min: new Date(Date.now() - 8 * 3600e3).toISOString(), end_date_max: new Date(Date.now() + days * 864e5).toISOString() });
  const all = [];
  for (let page = 0; page < 20; page++) {
    qs.set('offset', String(page * 100));
    const b = await get(`https://gamma-api.polymarket.com/markets?${qs}`);
    all.push(...b);
    if (b.length < 100) break;
  }
  return all;
}

const JOBS = {
  async nhl() {
    const S = SPORTS.nhl;
    // First of the next three ET days with a full slate (late evening, "today" may be one finished game).
    let sb, day;
    for (let i = 0; i < 3; i++) {
      day = ET.format(new Date(Date.now() + i * 864e5)).replace(/-/g, '');
      sb = await get(`${ESPN}/${S.schedule.path}/scoreboard?dates=${day}&limit=500`);
      if (sb.events.filter(e => e.status.type.state === 'pre').length >= 6) break;
    }
    sb.events = sb.events.slice(0, 6).map(slimEspn);
    save('espn-nhl-scoreboard.json', sb);
    const abbrs = new Set(sb.events.flatMap(e => e.competitions[0].competitors.map(c => c.team.abbreviation)));
    save('moneypuck-day.htm', await get(`https://moneypuck.com/moneypuck/dates/${day}.htm`, true));
    const km = await get(`${KALSHI}/markets?series_ticker=KXNHLGAME&status=open&limit=1000`);
    const tag = `-${day.slice(2, 4)}${['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][+day.slice(4, 6) - 1]}${day.slice(6)}`;
    km.markets = km.markets.filter(m => m.event_ticker.includes(tag) && [...abbrs].some(a => m.event_ticker.includes(a)));
    km.cursor = '';
    save('kalshi-nhl-markets.json', km);
    const iso = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
    const pm = (await polyWindow(S.poly.tag, 3)).filter(m => m.slug.startsWith('nhl-') && m.slug.endsWith(iso)).map(slimMarket);
    save('poly-nhl-markets.json', pm);
    // Elo input: one real month of results, each event cut to what nhl-elo.js reads.
    const mo = today.slice(0, 6);
    const month = await get(`${ESPN}/${S.schedule.path}/scoreboard?dates=${mo}&limit=1000`);
    month.events = month.events.map(e => ({ id: e.id, date: e.date, season: e.season, status: { type: e.status.type },
      competitions: [{ competitors: e.competitions[0].competitors.map(c => ({ homeAway: c.homeAway, score: c.score, team: { id: c.team.id, abbreviation: c.team.abbreviation } })) }] }));
    delete month.leagues;
    save('espn-nhl-month.json', month);
  },
  async soccer() {
    // EPL end to end (ESPN week, football-data files, Kalshi, Polymarket) plus Bundesliga markets for names.
    const X = require('../lib/models/soccer-xg');
    for (const key of ['epl', 'bundesliga']) {
      const S = SPORTS[key];
      const evs = new Map();
      for (let i = 0; i <= 7; i++) {
        const d = ET.format(new Date(Date.now() + i * 864e5)).replace(/-/g, '');
        for (const e of (await get(`${ESPN}/${S.schedule.path}/scoreboard?dates=${d}&limit=500`)).events || []) evs.set(e.id, e);
      }
      const pre = [...evs.values()].filter(e => e.status.type.state === 'pre').map(slimEspn);
      save(`espn-${key}-scoreboard.json`, { events: pre });
      // Keep only markets inside the ESPN window (later ones can't match anything).
      const last = Math.max(...pre.map(e => Date.parse(e.date))) + 864e5;
      const { kalshiDay, polyTime } = require('../lib/util');
      const km = await get(`${KALSHI}/markets?series_ticker=${S.kalshi[0].series}&status=open&limit=1000`);
      km.markets = km.markets.filter(m => Date.parse(kalshiDay(m.event_ticker) + 'T12:00:00Z') <= last);
      km.cursor = '';
      save(`kalshi-${key}-week.json`, km);
      save(`poly-${key}-week.json`, (await polyWindow(S.poly.tag, 8))
        .filter(m => m.slug.startsWith(S.poly.prefix + '-') && polyTime(m.gameStartTime).getTime() <= last).map(slimMarket));
    }
    const [cur, prev] = X.seasonCodes();
    save(`fd-E0-${cur}.csv`, await get(`https://football-data.co.uk/mmz4281/${cur}/E0.csv`, true));
    save(`fd-E0-${prev}.csv`, await get(`https://football-data.co.uk/mmz4281/${prev}/E0.csv`, true));
  },
  async tennis() {
    // Tennis Abstract home + one Challenger page, and the Kalshi matches of that tournament.
    const home = await get('https://www.tennisabstract.com/', true);
    save('tennisabstract-home.htm', home);
    const TA = require('../lib/models/tennis-abstract');
    const links = TA.tournamentLinks(home, 'atp');
    const km = await get(`${KALSHI}/markets?series_ticker=KXATPCHALLENGERMATCH&status=open&limit=1000`);
    // pick the tournament with the most open Kalshi matches that also has a forecast page
    const byEvent = {};
    for (const m of km.markets) { const e = (/ in the (.+?) after /.exec(m.rules_primary || '') || [])[1]; if (e) (byEvent[e] = byEvent[e] || []).push(m); }
    const best = Object.entries(byEvent).map(([e, ms]) => [e, ms, links.find(u => TA.wanted(u, [e]))]).filter(x => x[2]).sort((a, b) => b[1].length - a[1].length)[0];
    if (!best) throw new Error('no Challenger with both markets and a forecast page');
    save('tennisabstract-tournament.htm', await get(best[2], true));
    save('kalshi-atp-markets.json', { markets: best[1], cursor: '' });
    console.log('tournament:', best[0], best[2]);
  },
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const which = process.argv.slice(2);
  for (const k of which.length ? which : Object.keys(JOBS)) {
    if (!JOBS[k]) { console.error('unknown job', k); continue; }
    await JOBS[k]();
  }
})().catch(e => { console.error(e); process.exit(1); });
