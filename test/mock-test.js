// Offline test of matching and pricing. No network.
//  1. Real responses saved from ESPN, Kalshi and Polymarket (test/fixtures/, refresh with
//     `node test/capture-fixtures.js`, then update the expected values below).
//  2. The original hand-made edge cases (Jets/Giants, tie market, Ohio St., Lakers/Clippers),
//     written in the field shapes the live APIs actually return.
//  3. A table of team names that must not be confused with each other.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const FIX = path.join(__dirname, 'fixtures');
const fx = name => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'));
const leagueOf = p => (p.includes('college') ? 'cfb' : p.includes('nfl') ? 'nfl' : 'nba');
const reply = body => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) });

function freshServer() {
  delete require.cache[require.resolve('../server.js')]; // server.js caches summaries and /sports
  return require('../server.js');
}

let failures = 0;
async function section(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failures++; console.error(`FAIL ${name}\n`, e); }
}
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

/* ---------- 1. real fixtures ---------- */

async function realFixtures() {
  const sports = fx('poly-sports.json');
  const seriesLeague = Object.fromEntries(sports.map(r => [String(r.series), r.sport]));
  const polyEvents = { nfl: fx('poly-nfl-events.json'), cfb: fx('poly-cfb-events.json'), nba: fx('poly-nba-events.json') };
  // Put the 1H moneyline ahead of the full-game one for Kansas St. at Iowa St.: it must still pick the full game.
  const ksu = polyEvents.cfb.find(e => e.slug === 'cfb-kanst-iowast-2026-11-28');
  ksu.markets.sort((a, b) => (a.sportsMarketType === 'moneyline') - (b.sportsMarketType === 'moneyline'));
  assert.strictEqual(ksu.markets[0].sportsMarketType, 'first_half_moneyline');

  global.fetch = async url => {
    const u = new URL(url);
    if (u.host === 'site.api.espn.com') {
      const lg = leagueOf(u.pathname);
      // The fixture is one real day; serve it for every date the server asks for (it dedupes by id).
      if (u.pathname.endsWith('/scoreboard')) {
        assert.match(u.searchParams.get('dates'), /^\d{8}$/, 'ESPN rejects date ranges; must ask one day at a time');
        return reply(fx(`espn-${lg}-scoreboard.json`));
      }
      return reply(fx(`espn-${lg}-summaries.json`)[u.searchParams.get('event')] || {});
    }
    if (u.host === 'api.elections.kalshi.com') {
      const lg = { KXNFLGAME: 'nfl', KXNCAAFGAME: 'cfb', KXNBAGAME: 'nba' }[u.searchParams.get('series_ticker')];
      return reply(lg ? fx(`kalshi-${lg}-markets.json`) : { markets: [], cursor: '' });
    }
    if (u.pathname === '/sports') return reply(sports);
    return reply(polyEvents[seriesLeague[u.searchParams.get('series_id')]] || []);
  };

  const b = await freshServer().buildBoard();
  const g = (away, home) => {
    const x = b.games.find(x => x.away.abbr === away && x.home.abbr === home);
    assert.ok(x, `game ${away}@${home} missing`);
    return x;
  };
  assert.deepStrictEqual(b.errors, []);
  assert.deepStrictEqual(b.stats, {
    nfl: { games: 5, kalshi: { listed: 8, matched: 5 }, poly: { listed: 8, matched: 5 } },
    cfb: { games: 8, kalshi: { listed: 10, matched: 8 }, poly: { listed: 12, matched: 8 } },
    nba: { games: 2, kalshi: { listed: 4, matched: 2 }, poly: { listed: 9, matched: 2 } },
  });
  assert.ok(b.games.every(x => x.espn), 'every fixture game has an ESPN probability');
  assert.ok(b.games.every(x => x.kalshi && x.poly), 'every fixture game matched on both venues');

  // NFL: three New York / Los Angeles teams on the same Sunday must each land in their own game.
  const nyj = g('NYJ', 'MIA'), nyg = g('NYG', 'IND'), lac = g('NE', 'LAC');
  assert.strictEqual(nyj.kalshi.away.label, 'New York J');
  assert.strictEqual(nyg.kalshi.away.label, 'New York G');
  assert.strictEqual(lac.kalshi.home.label, 'Los Angeles C');
  assert.strictEqual(nyj.kalshi.away.ask, 0.66);   // No on Miami at 66¢ beats Yes on Jets at 67¢
  assert.strictEqual(nyj.kalshi.away.via, 'no');
  assert.strictEqual(nyj.kalshi.away.ticker, 'KXNFLGAME-26NOV29NYJMIA-MIA');
  assert.strictEqual(nyj.kalshi.home.ask, 0.34);   // No on Jets at 34¢ beats Yes on Miami at 35¢
  assert.strictEqual(nyj.poly.away.ask, 0.66);     // Polymarket bestAsk is the first outcome (Jets)
  near(nyj.poly.home.ask, 0.35, 'Dolphins ask = 1 - Jets bid');
  near(nyj.espn.home, 30.4 / (30.4 + 69.3), 'predictor homeTeam.gameProjection (Miami) normalized');
  assert.strictEqual(nyj.espn.source, 'pregame');
  assert.strictEqual(nyj.kalshi.url, 'https://kalshi.com/markets/kxnflgame/nfl-game/kxnflgame-26nov29nyjmia');
  assert.strictEqual(nyj.poly.url, 'https://polymarket.com/event/nfl-nyj-mia-2026-11-29');
  assert.strictEqual(lac.poly.home.label, 'Chargers'); // slug says 11-30 (UTC), kickoff is 11-29 ET
  assert.strictEqual(g('WSH', 'ARI').kalshi.away.label, 'Washington'); // Kalshi code WAS vs ESPN WSH

  // CFB look-alikes.
  assert.strictEqual(g('BC', 'MIA').kalshi.home.label, 'Miami (FL)');
  assert.strictEqual(g('BC', 'MIA').poly.home.label, 'Miami (FL)');
  assert.strictEqual(g('MICH', 'OSU').kalshi.home.label, 'Ohio St.');
  assert.strictEqual(g('MRSH', 'ULM').kalshi.home.label, 'Louisiana-Monroe');
  assert.strictEqual(g('UL', 'GAST').kalshi.away.label, 'Louisiana');
  assert.strictEqual(g('LT', 'GASO').kalshi.away.label, 'Louisiana Tech');
  assert.strictEqual(g('KSU', 'ISU').kalshi.away.label, 'Kansas St.');
  assert.strictEqual(g('KU', 'OKST').kalshi.away.label, 'Kansas');
  assert.strictEqual(g('MSU', 'RUTG').kalshi.away.label, 'Michigan St.');
  assert.strictEqual(g('KSU', 'ISU').poly.away.ask, 0.38); // full-game line, not the 1H line listed first
  assert.strictEqual(g('MICH', 'OSU').kalshi.url, 'https://kalshi.com/markets/kxncaafgame/college-football-game/kxncaafgame-26nov28michosu');

  // NBA: finished game dropped, live probability from the scoreboard, 100¢ prices rejected.
  assert.ok(!b.games.some(x => x.away.abbr === 'DET' && x.home.abbr === 'ORL'), 'final games are skipped');
  const den = g('DAL', 'DEN'), was = g('BOS', 'WSH');
  assert.strictEqual(den.espn.source, 'live');
  assert.strictEqual(den.espn.home, 0.537);
  assert.strictEqual(den.kalshi.home.ask, 0.61);
  assert.strictEqual(den.kalshi.home.via, 'yes');  // tie at 61¢ goes to Yes
  assert.strictEqual(was.kalshi.home.ask, 0.01);
  assert.strictEqual(was.kalshi.away, null);       // Yes at $1.00 and No at $1.00 are not buyable prices
}

/* ---------- 2. hand-made edge cases ---------- */

async function edgeCases() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
  const [Y, M, D] = today.split('-');
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][+M - 1];
  const kd = `${Y.slice(2)}${MON}${D}`;
  const iso = `${today}T23:30Z`;

  const T = (abbr, loc, nick, extra = {}) => ({ abbreviation: abbr, location: loc, name: nick, displayName: `${loc} ${nick}`, shortDisplayName: nick, logo: 'https://a.espncdn.com/x.png', ...extra });
  const ev = (id, away, home, state = 'pre', prob) => ({
    id, date: iso, status: { type: { state, shortDetail: state === 'in' ? 'Q3 5:12' : '7:30 PM' } },
    competitions: [{ competitors: [{ homeAway: 'home', team: home, score: '10' }, { homeAway: 'away', team: away, score: '7' }],
      situation: prob != null ? { lastPlay: { probability: { homeWinPercentage: prob } } } : undefined }],
  });
  const espn = {
    nfl: { events: [ev('1', T('NYJ', 'New York', 'Jets'), T('NYG', 'New York', 'Giants')), ev('2', T('KC', 'Kansas City', 'Chiefs'), T('DAL', 'Dallas', 'Cowboys'), 'in', 0.30)] },
    cfb: { events: [ev('3', T('OSU', 'Ohio State', 'Buckeyes'), T('MICH', 'Michigan', 'Wolverines'))] },
    nba: { events: [ev('4', T('LAL', 'Los Angeles', 'Lakers'), T('LAC', 'LA', 'Clippers', { displayName: 'LA Clippers' }))] },
  };
  const pred = { '1': [40, 60], '3': [70, 30], '4': [55, 45] };
  // Real Kalshi shape: prices only as 4-decimal dollar strings, volume as volume_fp.
  const $ = x => x.toFixed(4);
  const km = (evt, code, sub, ask, noAsk) => ({ event_ticker: evt, ticker: `${evt}-${code}`, yes_sub_title: sub, no_sub_title: sub, title: `${sub} wins`, status: 'active', yes_ask_dollars: $(ask), no_ask_dollars: $(noAsk), yes_bid_dollars: $(ask - 0.01), volume_fp: '100.00' });
  const kalshi = {
    KXNFLGAME: [km(`KXNFLGAME-${kd}NYJNYG`, 'NYJ', 'New York J', 0.45, 0.50), km(`KXNFLGAME-${kd}NYJNYG`, 'NYG', 'New York G', 0.52, 0.58),
                km(`KXNFLGAME-${kd}KCDAL`, 'KC', 'Kansas City', 0.60, 0.38), km(`KXNFLGAME-${kd}KCDAL`, 'DAL', 'Dallas', 0.41, 0.42),
                km(`KXNFLGAME-${kd}KCDAL`, 'TIE', 'Tie', 0.01, 0.99)],
    KXNCAAFGAME: [km(`KXNCAAFGAME-${kd}OSUMICH`, 'OSU', 'Ohio St.', 0.62, 0.36), km(`KXNCAAFGAME-${kd}OSUMICH`, 'MICH', 'Michigan', 0.38, 0.40)],
    KXNBAGAME: [km(`KXNBAGAME-${kd}LALLAC`, 'LAL', 'Los Angeles L', 0.48, 0.50), km(`KXNBAGAME-${kd}LALLAC`, 'LAC', 'Los Angeles C', 0.53, 0.51)],
  };
  // Real Gamma shape: the full-game line is sportsMarketType "moneyline"; look-alikes come first here on purpose.
  const pe = (slug, outcomes, bid, ask) => ({ slug, markets: [
    { question: 'Spread: X (-3.5)', sportsMarketType: 'spreads', outcomes: '["A","B"]', bestBid: 0.5, bestAsk: 0.51, active: true, closed: false },
    { question: 'x vs y: 1H Moneyline', sportsMarketType: 'first_half_moneyline', outcomes: JSON.stringify(outcomes), bestBid: 0.2, bestAsk: 0.8, active: true, closed: false },
    { question: 'x vs y', sportsMarketType: 'moneyline', outcomes: JSON.stringify(outcomes), bestBid: bid, bestAsk: ask, active: true, closed: false, acceptingOrders: true } ] });
  const poly = {
    '10': [pe(`nfl-nyj-nyg-${today}`, ['Jets', 'Giants'], 0.44, 0.46), { slug: 'super-bowl-champion-2027', markets: [{ question: 'Will X win?', outcomes: '["Yes","No"]', bestBid: 0.1, bestAsk: 0.11 }] }],
    '20': [pe(`cfb-osu-mich-${today}`, ['Ohio State', 'Michigan'], 0.60, 0.63)],
    '30': [pe(`nba-lal-lac-${today}`, ['Lakers', 'Clippers'], 0.47, 0.49)],
  };

  global.fetch = async url => {
    const u = new URL(url);
    if (u.host === 'site.api.espn.com') {
      const lg = leagueOf(u.pathname);
      if (u.pathname.endsWith('/scoreboard')) return reply(espn[lg]);
      const p = pred[u.searchParams.get('event')];
      return reply(p ? { predictor: { awayTeam: { gameProjection: String(p[0]) }, homeTeam: { gameProjection: String(p[1]) } } } : {});
    }
    if (u.host === 'api.elections.kalshi.com') return reply({ markets: kalshi[u.searchParams.get('series_ticker')] || [], cursor: '' });
    if (u.pathname === '/sports') return reply([{ sport: 'nfl', series: '10' }, { sport: 'cfb', series: '20' }, { sport: 'nba', series: '30' }]);
    return reply(poly[u.searchParams.get('series_id')] || []);
  };

  const b = await freshServer().buildBoard();
  const g = id => b.games.find(x => x.id === id);
  assert.deepStrictEqual(b.errors, []);
  // Jets at Giants: both "New York", must not cross
  assert.strictEqual(g('1').kalshi.home.label, 'New York G');
  assert.strictEqual(g('1').kalshi.away.ask, 0.45);          // YES 45 beats NO-on-Giants 58
  assert.strictEqual(g('1').kalshi.home.ask, 0.5);           // NO on Jets at 50 beats YES Giants 52
  assert.strictEqual(g('1').kalshi.home.via, 'no');
  assert.strictEqual(g('1').poly.home.ask, 0.56);            // 1 - Jets bid 0.44 (not the 1H line)
  near(g('1').espn.home, 0.6, 'predictor');
  // live game with a tie market: YES only
  assert.strictEqual(g('2').espn.source, 'live');
  assert.strictEqual(g('2').kalshi.away.ask, 0.6);
  assert.strictEqual(g('2').kalshi.away.via, 'yes');
  assert.ok(!g('2').poly);
  // Ohio St. normalization
  assert.strictEqual(g('3').kalshi.away.label, 'Ohio St.');
  assert.strictEqual(g('3').poly.away.ask, 0.63);
  // Lakers vs Clippers
  assert.strictEqual(g('4').kalshi.away.label, 'Los Angeles L');
  assert.strictEqual(g('4').kalshi.home.label, 'Los Angeles C');
  assert.strictEqual(g('4').poly.home.label, 'Clippers');
  assert.strictEqual(g('4').kalshi.url, `https://kalshi.com/markets/kxnbagame/nba-game/kxnbagame-${kd.toLowerCase()}lallac`);
}

/* ---------- 3. names that must not be confused ---------- */

function nameTable() {
  const { nameScore } = freshServer();
  const T = (abbr, location, nick, name, short) => ({ abbr, location, nick, name: name || `${location} ${nick}`, short: short || location });
  const cases = [
    // label, ESPN team, expected score (0 = must not match)
    ['Louisiana-Monroe', T('ULM', 'UL Monroe', 'Warhawks'), 3], ['Louisiana-Monroe', T('LOU', 'Louisville', 'Cardinals'), 0],
    ['Louisiana', T('LT', 'Louisiana Tech', 'Bulldogs'), 0], ['Louisiana', T('UL', 'Louisiana', "Ragin' Cajuns"), 3],
    ['Illinois State', T('ILL', 'Illinois', 'Fighting Illini'), 0], ['Iowa St.', T('IOWA', 'Iowa', 'Hawkeyes'), 0],
    ['Ohio', T('OSU', 'Ohio State', 'Buckeyes'), 0], ['Ohio St.', T('OSU', 'Ohio State', 'Buckeyes'), 3],
    ['Michigan', T('MSU', 'Michigan State', 'Spartans'), 0], ['Kent', T('UK', 'Kentucky', 'Wildcats'), 0],
    ['Southern University', T('USM', 'Southern Miss', 'Golden Eagles'), 0], ['Appalachian St.', T('APP', 'App State', 'Mountaineers'), 3],
    ['Miami (FL)', T('MIA', 'Miami', 'Hurricanes'), 3], ['Miami (FL)', T('M-OH', 'Miami (OH)', 'RedHawks', null, 'Miami OH'), 0],
    ['Miami (OH)', T('M-OH', 'Miami (OH)', 'RedHawks', null, 'Miami OH'), 3], ['Miami (OH)', T('MIA', 'Miami', 'Hurricanes'), 0],
    ['Texas', T('TA&M', 'Texas A&M', 'Aggies'), 0], ['Texas A&M', T('TA&M', 'Texas A&M', 'Aggies'), 3],
    ['Hawaii', T('HAW', "Hawai'i", 'Rainbow Warriors'), 3], ['UMass', T('MASS', 'Massachusetts', 'Minutemen', null, 'UMass'), 3],
    ['Los Angeles L', T('LAL', 'Los Angeles', 'Lakers'), 2], ['Los Angeles C', T('LAL', 'Los Angeles', 'Lakers'), 0],
    ['Los Angeles C', T('LAC', 'LA', 'Clippers', 'LA Clippers', 'Clippers'), 2], ['New York J', T('NYG', 'New York', 'Giants'), 0],
    ['New York G', T('NYG', 'New York', 'Giants'), 2], ['New York', T('NY', 'New York', 'Knicks'), 3],
    ['Kansas City', T('KC', 'Kansas City', 'Chiefs'), 3], ['Golden State', T('GS', 'Golden State', 'Warriors'), 3],
  ];
  const wrong = cases.filter(([l, t, want]) => nameScore(l, t) !== want).map(([l, t, want]) => `${l} -> ${t.name}: got ${nameScore(l, t)}, want ${want}`);
  assert.deepStrictEqual(wrong, []);
}

(async () => {
  await section('real ESPN/Kalshi/Polymarket fixtures', realFixtures);
  await section('hand-made edge cases', edgeCases);
  await section('team-name confusion table', nameTable);
  if (failures) { console.error(`${failures} section(s) failed`); process.exit(1); }
  console.log('All checks passed');
})();
