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
const { SPORTS } = require('../server.js');
// "/apis/site/v2/sports/basketball/mens-college-basketball/scoreboard" -> "cbb"
const leagueOf = p => Object.keys(SPORTS).find(k => p.includes(`/${SPORTS[k].schedule.path}/`));
// Fake fetch response: JSON bodies are serialized, strings (HTML/CSV fixtures) are passed through.
const reply = body => {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
};

function freshServer() {
  // server.js and lib/ cache responses in module state: start each section from a clean slate
  const root = path.resolve(__dirname, '..');
  for (const k of Object.keys(require.cache)) if (k.startsWith(root) && !k.includes(`${path.sep}test${path.sep}`)) delete require.cache[k];
  return require('../server.js');
}

let failures = 0;
async function section(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); }
  catch (e) { failures++; console.error(`FAIL ${name}\n`, e); }
}
// The four original sports; sections written before later sports were added build only these.
const core = SP => ({ nfl: SP.nfl, cfb: SP.cfb, nba: SP.nba, cbb: SP.cbb });
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);

/* ---------- 1. real fixtures ---------- */

async function realFixtures() {
  const tagLeague = Object.fromEntries(Object.entries(SPORTS).map(([k, S]) => [S.poly.tag, k]));
  const seriesLeague = Object.fromEntries(Object.entries(SPORTS).flatMap(([k, S]) => S.kalshi.map(x => [x.series, k])));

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
      const lg = seriesLeague[u.searchParams.get('series_ticker')];
      return reply(lg ? fx(`kalshi-${lg}-markets.json`) : { markets: [], cursor: '' });
    }
    assert.strictEqual(u.pathname, '/markets', 'Polymarket: /markets only (/events pages are ~17 MB)');
    assert.strictEqual(u.searchParams.get('sports_market_types'), 'moneyline');
    assert.ok(u.searchParams.get('end_date_min') && u.searchParams.get('end_date_max'), 'date window is set');
    const lg = tagLeague[u.searchParams.get('tag_id')];
    assert.ok(lg, 'known tag_id');
    return reply(Number(u.searchParams.get('offset')) ? [] : fx(`poly-${lg}-markets.json`));
  };

  const b = await (S => S.buildBoard(core(S.SPORTS)))(freshServer());
  const g = (away, home) => {
    const x = b.games.find(x => x.away.abbr === away && x.home.abbr === home);
    assert.ok(x, `game ${away}@${home} missing`);
    return x;
  };
  assert.deepStrictEqual(b.errors, []);
  assert.deepStrictEqual(b.stats, {
    nfl: { games: 5, models: { espn: 5 }, kalshi: { listed: 8, matched: 5 }, poly: { listed: 5, matched: 5 } },
    cfb: { games: 8, models: { espn: 8 }, kalshi: { listed: 10, matched: 8 }, poly: { listed: 8, matched: 8 } },
    nba: { games: 2, models: { espn: 2 }, kalshi: { listed: 4, matched: 2 }, poly: { listed: 2, matched: 2 } },
    cbb: { games: 8, models: { espn: 7 }, kalshi: { listed: 6, matched: 5 }, poly: { listed: 8, matched: 7 } }, // soccer decoys dropped
  });
  const big = b.games.filter(x => x.league !== 'cbb');
  assert.ok(big.every(x => x.models.espn), 'every NFL/CFB/NBA fixture game has an ESPN probability');
  assert.ok(big.every(x => x.kalshi && x.poly), 'every NFL/CFB/NBA fixture game matched on both venues');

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
  near(nyj.models.espn.home, 30.4 / (30.4 + 69.3), 'predictor homeTeam.gameProjection (Miami) normalized');
  assert.strictEqual(nyj.models.espn.source, 'pregame');
  near(nyj.models.espn.away, 1 - nyj.models.espn.home, 'two-way model gives both sides');
  assert.strictEqual(nyj.models.espn.label, 'ESPN');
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
  assert.strictEqual(g('KSU', 'ISU').poly.away.ask, 0.38);
  assert.strictEqual(g('MICH', 'OSU').kalshi.url, 'https://kalshi.com/markets/kxncaafgame/college-football-game/kxncaafgame-26nov28michosu');

  // NBA: finished game dropped, live probability from the scoreboard, 100¢ prices rejected.
  assert.ok(!b.games.some(x => x.away.abbr === 'DET' && x.home.abbr === 'ORL'), 'final games are skipped');
  const den = g('DAL', 'DEN'), was = g('BOS', 'WSH');
  assert.strictEqual(den.models.espn.source, 'live');
  assert.strictEqual(den.models.espn.home, 0.537);
  assert.strictEqual(den.kalshi.home.ask, 0.61);
  assert.strictEqual(den.kalshi.home.via, 'yes');  // tie at 61¢ goes to Yes
  assert.strictEqual(was.kalshi.home.ask, 0.01);
  assert.strictEqual(was.kalshi.away, null);       // Yes at $1.00 and No at $1.00 are not buyable prices
  assert.strictEqual(den.poly.home.ask, 0.56);     // 1 - Mavericks bid 0.44

  // College basketball: Polymarket uses "School Nickname", Kalshi the school; aliases bridge ESPN's spelling.
  const syr = g('UALB', 'SYR'), duke = g('CONN', 'DUKE'), psu = g('MEM', 'PSU'), sou = g('SOU', 'NEB');
  assert.strictEqual(syr.kalshi.away.label, 'University at Albany');
  assert.strictEqual(syr.poly.away.label, 'Albany Great Danes');
  assert.strictEqual(duke.poly.away.label, 'Connecticut Huskies');
  assert.strictEqual(duke.kalshi.away.label, 'UConn');
  assert.strictEqual(duke.kalshi.away.ask, 0.57);   // Yes UConn 57¢ beats No on Duke 58¢
  assert.strictEqual(psu.kalshi.home.label, 'Penn St.');               // Penn State, not Penn State Abington
  assert.strictEqual(psu.poly.home.label, 'Penn State Nittany Lions');
  assert.strictEqual(g('PSAB', 'JOES').poly.away.label, 'Penn State-Abington Nittany Lions');
  assert.strictEqual(sou.kalshi.away.label, 'Southern University');   // Southern Jaguars, not Southern Miss
  assert.strictEqual(g('UIW', 'HAW').poly.home.label, 'Hawaii Rainbow Warriors');
  assert.ok(!g('MISS', 'ARIZ').models.espn);                   // ESPN has no predictor for this one
  const jw = g('JWU', 'BRWN');                                        // ESPN "Griffins", Polymarket "Wildcats": left unmatched
  assert.ok(!jw.kalshi && !jw.poly, 'Johnson & Wales: different nicknames, no match');
  assert.strictEqual(duke.kalshi.url, 'https://kalshi.com/markets/kxncaambgame/mens-college-basketball-game/kxncaambgame-26nov25connduke');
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
    cbb: { events: [] }, // a league with nothing scheduled must not error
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
  // Real Gamma /markets shape, plus look-alikes the parser must drop: a Yes/No future typed "moneyline",
  // a closed game, another sport under the same tag, and a 1H moneyline listed after the real line
  // (if it got through, it would overwrite the full-game prices).
  const pm = (slug, outcomes, bid, ask, extra = {}) => ({ slug, question: 'x vs y', sportsMarketType: 'moneyline', outcomes: JSON.stringify(outcomes),
    bestBid: bid, bestAsk: ask, active: true, closed: false, acceptingOrders: true, gameStartTime: `${today} 23:30:00+00`, events: [{ slug }], ...extra });
  const poly = {
    nfl: [pm('nfl-will-the-jets-win-the-afc-east', ['Yes', 'No'], 0.1, 0.11),
          pm(`nfl-kc-dal-${today}`, ['Chiefs', 'Cowboys'], 0.5, 0.52, { closed: true }),
          pm(`nfl-nyj-nyg-${today}`, ['Jets', 'Giants'], 0.44, 0.46),
          pm(`nfl-nyj-nyg-${today}-1h-moneyline`, ['Jets', 'Giants'], 0.2, 0.8, { sportsMarketType: 'first_half_moneyline', events: [{ slug: `nfl-nyj-nyg-${today}` }] })],
    cfb: [pm(`cbb-osu-mich-${today}`, ['Ohio State Buckeyes', 'Michigan Wolverines'], 0.1, 0.9), pm(`cfb-osu-mich-${today}`, ['Ohio State', 'Michigan'], 0.60, 0.63)],
    nba: [pm(`nba-lal-lac-${today}`, ['Lakers', 'Clippers'], 0.47, 0.49)],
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
    const lg = Object.keys(SPORTS).find(k => SPORTS[k].poly.tag === u.searchParams.get('tag_id'));
    return reply(poly[lg] || []);
  };

  const b = await (S => S.buildBoard(core(S.SPORTS)))(freshServer());
  const g = id => b.games.find(x => x.id === id);
  assert.deepStrictEqual(b.errors, []);
  // Jets at Giants: both "New York", must not cross
  assert.strictEqual(g('1').kalshi.home.label, 'New York G');
  assert.strictEqual(g('1').kalshi.away.ask, 0.45);          // YES 45 beats NO-on-Giants 58
  assert.strictEqual(g('1').kalshi.home.ask, 0.5);           // NO on Jets at 50 beats YES Giants 52
  assert.strictEqual(g('1').kalshi.home.via, 'no');
  assert.strictEqual(g('1').poly.home.ask, 0.56);            // 1 - Jets bid 0.44 (not the 1H line)
  assert.strictEqual(g('1').poly.url, `https://polymarket.com/event/nfl-nyj-nyg-${today}`);
  near(g('1').models.espn.home, 0.6, 'predictor');
  // live game with a tie market: YES only
  assert.strictEqual(g('2').models.espn.source, 'live');
  assert.strictEqual(g('2').kalshi.away.ask, 0.6);
  assert.strictEqual(g('2').kalshi.away.via, 'yes');
  assert.ok(!g('2').poly);                                   // its Polymarket line is closed
  // Ohio St. normalization
  assert.strictEqual(g('3').kalshi.away.label, 'Ohio St.');
  assert.strictEqual(g('3').poly.away.ask, 0.63);            // not the cbb- market under the shared tag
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
    // college basketball, Polymarket "School Nickname" labels
    ['Hawaii Rainbow Warriors', T('HAW', "Hawai'i", 'Rainbow Warriors'), 3], ['Connecticut Huskies', T('CONN', 'UConn', 'Huskies'), 3],
    ['Penn State Nittany Lions', T('PSAB', 'Penn State Abington', 'Nittany Lions'), 0], ['Penn State-Abington Nittany Lions', T('PSU', 'Penn State', 'Nittany Lions'), 0],
    ['Southern Jaguars', T('USM', 'Southern Miss', 'Golden Eagles'), 0], ['Bethesda Lion Angels', T('BTHS', 'Bethesda', 'Flames'), 0],
    ['Detroit Titans', T('DETM', 'Detroit Mercy', 'Titans'), 3], ['Detroit', T('DETM', 'Detroit Mercy', 'Titans'), 0], ['Detroit', T('DET', 'Detroit', 'Pistons'), 3],
    ['Miami (OH) RedHawks', T('MIA', 'Miami', 'Hurricanes'), 0], ['Albany Great Danes', T('UALB', 'UAlbany', 'Great Danes'), 3],
  ];
  const wrong = cases.filter(([l, t, want]) => nameScore(l, t) !== want).map(([l, t, want]) => `${l} -> ${t.name}: got ${nameScore(l, t)}, want ${want}`);
  assert.deepStrictEqual(wrong, []);
}

/* ---------- 5. three-way (soccer) pricing ---------- */

function threeWay() {
  freshServer();
  const { kalshiParse, polyParse, polyParse3 } = require('../lib/venues');
  const { attach } = require('../lib/board');
  const EV = require('../public/ev.js');

  // Kalshi, real EPL markets: three outcomes, each at its own Yes ask.
  const km = fx('kalshi-epl-markets.json').markets;
  const k3 = kalshiParse(km, { series: 'KXEPLGAME', slug: 'english-premier-league-game' }, 'three');
  const nm = k3.find(e => e.ticker === 'KXEPLGAME-26DEC02NEWMUN');
  assert.deepStrictEqual(nm.sides.map(x => [x.label, x.price.ask, x.price.via]), [['Newcastle', 0.38, 'yes'], ['Manchester United', 0.39, 'yes']]);
  assert.deepStrictEqual(nm.draw, { ask: 0.25, via: 'yes', ticker: 'KXEPLGAME-26DEC02NEWMUN-TIE', label: 'Draw' });
  assert.strictEqual(nm.url, 'https://kalshi.com/markets/kxeplgame/english-premier-league-game/kxeplgame-26dec02newmun');
  // Everton–Fulham: No on Everton (90¢) is cheaper than Yes on Fulham (91¢), but it also wins on a draw,
  // so it is not the same bet. Three-way must keep 91¢ Yes; the two-way shortcut would wrongly pick 90¢.
  const ef3 = k3.find(e => e.ticker === 'KXEPLGAME-26DEC06EVEFUL').sides.find(x => x.label === 'Fulham');
  assert.deepStrictEqual([ef3.price.ask, ef3.price.via], [0.91, 'yes']);
  const ef2 = kalshiParse(km, { series: 'KXEPLGAME', slug: 'x' }, 'two').find(e => e.ticker === 'KXEPLGAME-26DEC06EVEFUL');
  assert.strictEqual(ef2.draw, undefined, 'two-way parse has no draw field');
  assert.ok(k3.every(e => e.draw), 'every three-way event has its draw price');

  // Polymarket, real EPL markets: three Yes/No markets per match grouped into one event.
  const pm = fx('poly-epl-markets.json');
  assert.deepStrictEqual(polyParse(pm, 'epl'), [], 'two-way parser ignores Yes/No soccer markets');
  const p3 = polyParse3(pm, 'epl');
  assert.strictEqual(p3.length, 3);
  const nc = p3.find(e => e.slug === 'epl-not-che-2026-11-27');
  assert.deepStrictEqual(nc.sides.map(x => [x.label, x.price.ask]), [['Nottingham Forest FC', 0.38], ['Chelsea FC', 0.35]]);
  assert.deepStrictEqual(nc.draw, { ask: 0.28, approx: false, label: 'Draw' });
  assert.strictEqual(nc.day, '2026-11-27');
  assert.strictEqual(nc.url, 'https://polymarket.com/event/epl-not-che-2026-11-27');

  // Attaching keeps the draw price with the game.
  const T = (abbr, name) => ({ abbr, name, short: name, location: name, nick: name });
  const games = [{ id: 'g', day: '2026-11-27', home: T('NFO', 'Nottingham Forest FC'), away: T('CHE', 'Chelsea FC'), kind: 'three' }];
  assert.deepStrictEqual(attach(games, p3, 'poly'), { listed: 3, matched: 1 });
  assert.strictEqual(games[0].poly.draw.ask, 0.28);
  assert.strictEqual(games[0].poly.home.label, 'Nottingham Forest FC');

  // EV per outcome. Model: home 40%, draw 27%, away 33%. Prices: the Polymarket asks above.
  assert.deepStrictEqual(EV.outcomes({ kind: 'three' }), ['home', 'draw', 'away']);
  assert.deepStrictEqual(EV.outcomes({ kind: 'two' }), ['home', 'away']);
  const model = { home: 0.40, draw: 0.27, away: 0.33 };
  const S0 = { kFee: true, pFee: 0 };
  const home = EV.price(0.38, EV.prob(model, 'home'), 'poly', S0);
  near(home.cost, 0.38, 'no Polymarket fee by default'); near(home.ev, 0.02, 'home edge'); near(home.roi, 0.02 / 0.38, 'home return');
  near(home.kelly, 0.02 / 0.62, 'home Kelly');
  const draw = EV.price(0.28, EV.prob(model, 'draw'), 'poly', S0);
  near(draw.ev, -0.01, 'draw edge is q(draw) - price, not derived from the other sides');
  // Kalshi fee on the 25¢ draw: 0.07 × 0.25 × 0.75 = 1.3125¢
  const kd = EV.price(0.25, 0.30, 'kalshi', S0);
  near(kd.cost, 0.25 + 0.013125, 'Kalshi taker fee'); near(kd.ev, 0.30 - 0.263125, 'edge after fee');
  near(EV.price(0.25, 0.30, 'kalshi', { kFee: false }).cost, 0.25, 'fee switch off');
  near(EV.price(0.5, 0.6, 'poly', { pFee: 2 }).cost, 0.51, 'Polymarket fee setting, % of cost');
  assert.strictEqual(EV.prob({ home: 0.6 }, 'draw'), null, 'no draw number: no draw bet');
}

/* ---------- 6. NHL: MoneyPuck + Edge Board Elo ---------- */

function nhlFetch({ moneypuckStatus = 200 } = {}) {
  const month = fx('espn-nhl-month.json');
  const monthKey = month.events[0].date.slice(0, 7).replace('-', '');
  return async url => {
    const u = new URL(url);
    if (u.host === 'site.api.espn.com') {
      const d = u.searchParams.get('dates');
      if (d.length === 6) return reply(d === monthKey ? month : { events: [] }); // Elo history, one month real
      return reply(fx('espn-nhl-scoreboard.json'));
    }
    if (u.host === 'moneypuck.com') return moneypuckStatus === 200 ? reply(fs.readFileSync(path.join(FIX, 'moneypuck-day.htm'), 'utf8'))
      : { ok: false, status: moneypuckStatus, text: async () => '' };
    if (u.host === 'api.elections.kalshi.com') return reply(fx('kalshi-nhl-markets.json'));
    return reply(fx('poly-nhl-markets.json'));
  };
}

async function nhl() {
  const mp = require('../lib/models/moneypuck');
  const rows = mp.parseDay(fs.readFileSync(path.join(FIX, 'moneypuck-day.htm'), 'utf8'));
  assert.strictEqual(rows.length, 14);
  assert.ok(rows.every(r => Math.abs(r.probs[0] + r.probs[1] - 1) < 0.011), 'both sides sum to 100%');
  assert.deepStrictEqual(rows[0].teams.map(t => t.name), ['WINNIPEG JETS', 'BOSTON BRUINS']);
  assert.deepStrictEqual(rows[0].probs, [0.356, 0.644]);
  assert.deepStrictEqual(mp.parseDay('<tr><td><h2>55%</h2></td><img src="x/logos/A.png" alt="A"><img src="x/logos/B.png" alt="B"><h2>40%</h2></tr>'), [], 'sides not summing to 100% are dropped');

  global.fetch = nhlFetch();
  let S = freshServer();
  let b = await S.buildBoard({ nhl: S.SPORTS.nhl });
  const g = (a, h) => b.games.find(x => x.away.abbr === a && x.home.abbr === h);
  assert.deepStrictEqual(b.errors, []);
  assert.deepStrictEqual(b.stats.nhl, { games: 6, models: { moneypuck: 6, 'nhl-elo': 6 }, kalshi: { listed: 6, matched: 6 }, poly: { listed: 14, matched: 6 } });
  const bos = g('WPG', 'BOS'), tb = g('CAR', 'TB');
  assert.deepStrictEqual([bos.models.moneypuck.home, bos.models.moneypuck.away], [0.644, 0.356]); // by name, not by column
  assert.deepStrictEqual([tb.models.moneypuck.home, tb.models.moneypuck.away], [0.51, 0.49]);       // MoneyPuck says TBL, ESPN TB
  assert.strictEqual(bos.models.moneypuck.marketDerived, false);
  assert.strictEqual(g('STL', 'NYI').kalshi.home.label, 'New York I');
  assert.strictEqual(g('NYR', 'BUF').kalshi.away.label, 'New York R');
  assert.strictEqual(bos.kalshi.url, 'https://kalshi.com/markets/kxnhlgame/nhl-game/kxnhlgame-26nov25wpgbos');
  assert.strictEqual(bos.poly.home.label, 'Bruins');
  const elo = bos.models['nhl-elo'];
  assert.ok(elo.home > 0 && elo.home < 1 && Math.abs(elo.home + elo.away - 1) < 1e-12);

  // MoneyPuck refuses: NHL keeps its games and the Elo; one error line; we stop asking for a while.
  global.fetch = nhlFetch({ moneypuckStatus: 403 });
  S = freshServer();
  b = await S.buildBoard({ nhl: S.SPORTS.nhl });
  assert.deepStrictEqual(b.errors, ['NHL: MoneyPuck unavailable (HTTP 403 from moneypuck.com)']);
  assert.strictEqual(b.stats.nhl.models['nhl-elo'], 6);
  assert.ok(b.games.every(x => !x.models.moneypuck && x.models['nhl-elo']));
  let asked = 0;
  const f403 = global.fetch;
  global.fetch = async url => { if (new URL(url).host === 'moneypuck.com') asked++; return f403(url); };
  const M = require('../lib/models').MODELS.moneypuck;
  await M.run('nhl', S.SPORTS.nhl, b.games).catch(() => {});
  assert.strictEqual(asked, 0, 'after a 403, MoneyPuck is not asked again for an hour');

  // Home-and-home on back-to-back days (live, 2026-11-25): Kalshi listed Nov 27 SEA@EDM and Nov 28 EDM@SEA,
  // ESPN's window only had Nov 27. The Nov 28 market must not land on the Nov 27 game, in either order.
  const { attach } = require('../lib/board');
  const NT = (abbr, location, nick) => ({ abbr, location, nick, name: `${location} ${nick}`, short: nick });
  const kev = (ticker, day, a, b, ask) => ({ ticker, day, dayExact: true, url: ticker, sides: [{ label: a, code: '', price: { ask, via: 'yes' } }, { label: b, code: '', price: { ask: 1 - ask, via: 'yes' } }] });
  const nov27 = kev('KXNHLGAME-26NOV27SEAEDM', '2026-11-27', 'Seattle', 'Edmonton', 0.35);
  const nov28 = kev('KXNHLGAME-26NOV28EDMSEA', '2026-11-28', 'Edmonton', 'Seattle', 0.61);
  for (const order of [[nov27, nov28], [nov28, nov27]]) {
    const gm = [{ id: 'x', day: '2026-11-27', away: NT('SEA', 'Seattle', 'Kraken'), home: NT('EDM', 'Edmonton', 'Oilers') }];
    assert.deepStrictEqual(attach(gm, order, 'kalshi'), { listed: 2, matched: 1 });
    assert.strictEqual(gm[0].kalshi.ticker, 'KXNHLGAME-26NOV27SEAEDM');
    assert.strictEqual(gm[0].kalshi.away.ask, 0.35);
  }
  const lone = [{ id: 'y', day: '2026-11-27', away: NT('SEA', 'Seattle', 'Kraken'), home: NT('EDM', 'Edmonton', 'Oilers') }];
  assert.deepStrictEqual(attach(lone, [nov28], 'kalshi'), { listed: 1, matched: 0 }, 'the next day’s market alone is not this game');
  // A slug-dated (UTC) Polymarket market may still be a day off.
  const slugDated = { ...kev('p', '2026-11-28', 'Kraken', 'Oilers', 0.4), dayExact: false };
  assert.deepStrictEqual(attach(lone, [slugDated], 'poly'), { listed: 1, matched: 1 });

  // Elo mechanics on the real month of results.
  const E = require('../lib/models/nhl-elo');
  const res = E.results([fx('espn-nhl-month.json')]);
  assert.ok(res.length > 100 && res.every(r => r.hs !== r.as));
  const r = E.fit(res);
  assert.ok([...r.values()].every(v => v > 1350 && v < 1650), 'ratings stay in a sane range');
  near([...r.values()].reduce((a, v) => a + v, 0) / r.size, 1500, 'Elo is zero-sum around 1500');
  near(E.expect(0), 0.5, 'equal ratings, neutral ice'); near(E.expect(E.HFA), 1 / (1 + Math.pow(10, -50 / 400)), 'home ice');
  assert.deepStrictEqual(E.seasonMonths(new Date('2026-11-24T12:00:00Z')), ['202510', '202511', '202512', '202601', '202602', '202603', '202604', '202605', '202606', '202610', '202611']);
}

/* ---------- 7. soccer: Edge Board xG model and club-name matching ---------- */

function soccerFetch() {
  // football-data: serve the newest saved season for the "current" request and the older for "previous",
  // so the test keeps working after the season codes roll over.
  const fdFiles = fs.readdirSync(FIX).filter(f => /^fd-E0-\d{4}\.csv$/.test(f)).sort();
  const { seasonCodes } = require('../lib/models/soccer-xg');
  const [cur, prev] = seasonCodes();
  const fdText = code => {
    const f = fdFiles.includes(`fd-E0-${code}.csv`) ? `fd-E0-${code}.csv` : code === cur ? fdFiles[fdFiles.length - 1] : code === prev ? fdFiles[0] : null;
    return f ? fs.readFileSync(path.join(FIX, f), 'utf8') : null;
  };
  const notFound = { ok: false, status: 404, text: async () => '' };
  return async url => {
    const u = new URL(url);
    if (u.host === 'site.api.espn.com') return reply(fx(`espn-${u.pathname.includes('eng.1') ? 'epl' : 'bundesliga'}-scoreboard.json`));
    if (u.host === 'football-data.co.uk') {
      if (!u.pathname.endsWith('/E0.csv')) return notFound;
      const body = fdText(u.pathname.split('/')[2]);
      return body ? reply(body) : notFound;
    }
    if (u.host === 'api.elections.kalshi.com') return reply(fx(`kalshi-${u.searchParams.get('series_ticker') === 'KXEPLGAME' ? 'epl' : 'bundesliga'}-week.json`));
    return reply(fx(`poly-${u.searchParams.get('tag_id') === '82' ? 'epl' : 'bundesliga'}-week.json`));
  };
}

async function soccer() {
  const S = freshServer();
  const X = require('../lib/models/soccer-xg');
  const csv = f => fs.readFileSync(path.join(FIX, f), 'utf8');
  const cur = X.matches(X.parseCSV(csv('fd-E0-2627.csv')));
  assert.ok(cur.length >= 100, 'real season file parsed');
  assert.ok(cur.some(m => m.hy !== m.hg), 'expected goals are blended in where the file has them');
  const both = X.matches([...X.parseCSV(csv('fd-E0-2627.csv')), ...X.parseCSV(csv('fd-E0-2526.csv'))]);
  const m = X.fit(both, Date.parse('2026-11-25'));
  assert.ok(m.H > 1.05 && m.H < 1.5, `home advantage ${m.H}`);
  assert.ok(m.base > 0.9 && m.base < 1.7, `base rate ${m.base}`);
  const p = X.predict(m, 'Arsenal', 'Man City', false);
  near(p.home + p.draw + p.away, 1, 'three outcomes sum to 1');
  assert.ok(p.draw > 0.18 && p.draw < 0.35, `draw ${p.draw}`);
  assert.ok(X.predict(m, 'Arsenal', 'Man City', true).home < p.home, 'neutral venue removes home advantage');
  // Dixon–Coles adds draw probability compared with independent Poisson.
  const pois = (l, k) => { let x = Math.exp(-l); for (let i = 1; i <= k; i++) x *= l / i; return x; };
  let plainDraw = 0; for (let i = 0; i <= 10; i++) plainDraw += pois(1.3, i) * pois(1.1, i);
  assert.ok(X.outcome(1.3, 1.1).draw > plainDraw, 'low-score correction raises the draw');
  assert.deepStrictEqual(X.seasonCodes(new Date('2026-11-24T12:00:00Z')), ['2627', '2526']);
  assert.deepStrictEqual(X.seasonCodes(new Date('2027-03-01T12:00:00Z')), ['2627', '2526']);
  assert.deepStrictEqual(X.seasonCodes(new Date('2027-08-10T12:00:00Z')), ['2728', '2627']);

  // Full EPL board on real data; Bundesliga has no football-data fixture, so its model fails on its own.
  global.fetch = soccerFetch();
  const b = await S.buildBoard({ epl: S.SPORTS.epl, bundesliga: S.SPORTS.bundesliga });
  const g = (lg, a, h) => b.games.find(x => x.league === lg && x.away.abbr === a && x.home.abbr === h);
  assert.deepStrictEqual(b.stats.epl, { games: 11, models: { 'soccer-xg': 11 }, kalshi: { listed: 19, matched: 11 }, poly: { listed: 15, matched: 11 } });
  assert.deepStrictEqual(b.errors, ['Bundesliga: Edge Board xG unavailable (HTTP 404 from football-data.co.uk)']);
  assert.deepStrictEqual(b.stats.bundesliga, { games: 9, models: { 'soccer-xg': 0 }, kalshi: { listed: 9, matched: 9 }, poly: { listed: 9, matched: 9 } });
  const nfo = g('epl', 'CHE', 'NFO');
  const mm = nfo.models['soccer-xg'];
  near(mm.home + mm.draw + mm.away, 1, 'model sums to 1');
  assert.strictEqual(mm.marketDerived, false);
  assert.strictEqual(nfo.kind, 'three');
  assert.strictEqual(nfo.kalshi.home.label, 'Nottingham Forest');
  assert.strictEqual(nfo.kalshi.draw.via, 'yes');
  assert.strictEqual(nfo.poly.home.label, 'Nottingham Forest FC');
  assert.ok(nfo.poly.draw.ask > 0 && nfo.poly.draw.ask < 1);
  assert.strictEqual(g('epl', 'MNC', 'ARS').kalshi.away.label, 'Manchester City');
  // Bundesliga labels: numbers, legal forms and German spellings all resolve to the right clubs.
  assert.strictEqual(g('bundesliga', 'ELV', 'KOE').poly.home.label, '1. FC Köln');
  assert.strictEqual(g('bundesliga', 'ELV', 'KOE').poly.away.label, 'SV 07 Elversberg');
  assert.strictEqual(g('bundesliga', 'B04', 'DOR').poly.home.label, 'BV Borussia 09 Dortmund');
  assert.strictEqual(g('bundesliga', 'MUN', 'HSV').poly.away.label, 'FC Bayern München');
  assert.strictEqual(g('bundesliga', 'RBL', 'SCF').kalshi.away.label, 'Leipzig');

  // Club names that must (not) match.
  const { soccerScore, matchSoccer } = require('../lib/names');
  const T = (name, short) => ({ name, short: short || name, location: name });
  const cases = [
    ['Los Angeles FC', T('LAFC'), 3], ['Los Angeles FC', T('LA Galaxy'), 0], ['Los Angeles F', T('LAFC'), 3], ['Los Angeles F', T('LA Galaxy'), 0],
    ['Los Angeles Galaxy', T('LA Galaxy'), 3], ['Los Angeles Galaxy', T('LAFC'), 0],
    ['Man City', T('Manchester City'), 2], ['Man City', T('Manchester United'), 0], ['Milan', T('AC Milan'), 3], ['Milan', T('Internazionale'), 0],
    ['Inter', T('Internazionale'), 3], ['Real Madrid CF', T('Real Betis'), 0], ['Deportivo Alavés', T('Alavés'), 3], ['Real Racing Club', T('Racing Santander'), 3],
    ['Stade Brestois 29', T('Brest'), 3], ['Stade Rennais FC 1901', T('Stade Rennais'), 3], ['Olympique Lyonnais', T('Lyon'), 3], ['Olympique de Marseille', T('Lyon'), 0],
    ['Saint Louis', T('St. Louis CITY SC'), 3], ["Nott'm Forest", T('Nottingham Forest'), 3], ['Wolves', T('Wolverhampton Wanderers'), 3],
  ];
  const wrong = cases.filter(([l, t, w]) => soccerScore(l, t) !== w).map(([l, t, w]) => `${l} -> ${t.name}: ${soccerScore(l, t)} want ${w}`);
  assert.deepStrictEqual(wrong, []);
  // "Manchester" alone fits both Manchester clubs on the same day: no match rather than a guess.
  const day = '2026-11-28';
  const games = [{ day, home: T('Manchester City'), away: T('Leeds United') }, { day, home: T('Manchester United'), away: T('Brentford') }];
  assert.strictEqual(matchSoccer(['Manchester', 'Leeds'], day, games), null);
  assert.strictEqual(matchSoccer(['Man City', 'Leeds'], day, games).game, games[0]);
}

/* ---------- 8. tennis: Tennis Abstract forecasts, games built from markets, player names ---------- */

async function tennis() {
  const S = freshServer();
  const TA = require('../lib/models/tennis-abstract');
  const html = fs.readFileSync(path.join(FIX, 'tennisabstract-tournament.htm'), 'utf8');
  const t = TA.parseTournament(html);
  assert.ok(t && t.players.size >= 16 && t.upcoming.length >= 4, 'forecast table and upcoming matches parsed');
  // every forecast we would use splits the round between the two players
  let checked = 0;
  for (const u of t.upcoming) {
    const p = TA.matchProb(t, u.a, u.b), q = TA.matchProb(t, u.b, u.a);
    if (p == null) continue;
    near(p + q, 1, `${u.a} v ${u.b}`);
    checked++;
  }
  assert.ok(checked >= 4, 'several pending matches priced');
  assert.strictEqual(TA.matchProb(t, t.upcoming[0].a, t.upcoming[1].a), null, 'two players who are not opponents get no number');
  const home = fs.readFileSync(path.join(FIX, 'tennisabstract-home.htm'), 'utf8');
  const atpLinks = TA.tournamentLinks(home, 'atp'), wtaLinks = TA.tournamentLinks(home, 'wta');
  assert.ok(atpLinks.length > 3 && atpLinks.every(u => !/\/\d{4}WTA/.test(u)));
  assert.ok(wtaLinks.every(u => /\/\d{4}WTA/.test(u)));
  assert.ok(TA.wanted('https://www.tennisabstract.com/current/2026SanSalvadorChallenger.html', ['2026 ATP Challenger San Salvador Round Of 16']));
  assert.ok(!TA.wanted('https://www.tennisabstract.com/current/2026SanSalvadorChallenger.html', ['2026 ATP Challenger Ankara Round Of 16']));

  // Board: games come from the Kalshi matches; the forecast attaches by both player names.
  const km = fx('kalshi-atp-markets.json');
  // keep every match pre-start for the test, whatever today's date is
  for (const m of km.markets) m.occurrence_datetime = new Date(Date.now() + 6 * 3600e3).toISOString();
  global.fetch = async url => {
    const u = new URL(url);
    if (u.host === 'www.tennisabstract.com') return reply(u.pathname === '/' ? home : html);
    if (u.host === 'api.elections.kalshi.com') return reply(u.searchParams.get('series_ticker') === 'KXATPCHALLENGERMATCH' ? km : { markets: [], cursor: '' });
    return reply([]);
  };
  const b = await S.buildBoard({ atp: S.SPORTS.atp });
  assert.deepStrictEqual(b.errors, []);
  const st = b.stats.atp;
  assert.strictEqual(st.games, st.kalshi.listed);
  assert.ok(st.models['tennis-abstract'] >= 3, `forecasts attached: ${st.models['tennis-abstract']}`);
  for (const g of b.games) {
    const m = g.models['tennis-abstract'];
    assert.ok(g.versus && g.kind === 'two');
    if (!m) continue;
    // orientation: the forecast's number for the Kalshi "away" player is that player's own number
    const fa = [...t.upcoming].map(u => [u, TA.matchProb(t, u.a, u.b)]).find(([u]) => S.playerScore(u.a, g.away.name) >= 2 || S.playerScore(u.b, g.away.name) >= 2);
    if (fa && fa[1] != null) near(m.away, S.playerScore(fa[0].a, g.away.name) >= 2 ? fa[1] : 1 - fa[1], `orientation ${g.away.name}`);
    assert.ok(g.kalshi.url.startsWith('https://kalshi.com/markets/kxatpchallengermatch/challenger-atp/'));
  }
  // A Polymarket match joins the Kalshi game by player names, in either order and spelling.
  const { marketGames } = require('../lib/board');
  const k1 = { ticker: 'KX-1', day: '2026-11-25', url: 'u', start: new Date(Date.now() + 3600e3).toISOString(), event: 'E',
    sides: [{ label: 'Félix Auger-Aliassime', code: 'AUG', price: { ask: 0.6, via: 'yes' } }, { label: 'Alexander Zverev', code: 'ZVE', price: { ask: 0.42, via: 'yes' } }] };
  const k2 = { ...k1, ticker: 'KX-2', sides: [{ label: 'Mischa Zverev', code: 'ZVE', price: { ask: 0.3, via: 'yes' } }, { label: 'Jannik Sinner', code: 'SIN', price: { ask: 0.72, via: 'yes' } }] };
  const p1 = { slug: 'atp-zverev-auger', day: '2026-11-25', url: 'p', sides: [{ label: 'A. Zverev', price: { ask: 0.41 } }, { label: 'Felix Auger Aliassime', price: { ask: 0.6 } }] };
  const p2 = { slug: 'atp-zverev-x', day: '2026-11-25', url: 'p', sides: [{ label: 'Zverev', price: { ask: 0.5 } }, { label: 'Carlos Alcaraz', price: { ask: 0.5 } }] };
  const r = marketGames('atp', S.SPORTS.atp, [k1, k2], [p1, p2]);
  assert.deepStrictEqual([r.kStats, r.pStats], [{ listed: 2, matched: 2 }, { listed: 2, matched: 1 }]);
  const gA = r.games.find(g => g.id === 'KX-1');
  assert.deepStrictEqual([gA.poly.home.label, gA.poly.home.ask, gA.poly.away.label], ['A. Zverev', 0.41, 'Felix Auger Aliassime']);
  assert.ok(r.games.find(g => g.id === 'poly:atp-zverev-x'), '"Zverev" with an unknown opponent is not forced onto a Zverev game');

  // Player names that must (not) match.
  const P = S.playerScore;
  const pairs = [
    ['Félix Auger-Aliassime', 'Felix Auger Aliassime', 3], ['J. Sinner', 'Jannik Sinner', 2], ['Sinner Jannik', 'Jannik Sinner', 3], ['Sinner J.', 'Jannik Sinner', 2],
    ['Niels Mcdonald', 'Niels McDonald', 3], ['Frances Tiafoe Jr.', 'Frances Tiafoe', 3], ['Joao Fonseca', 'João Fonseca', 3], ['A. de Minaur', 'Alex de Minaur', 2],
    ['Luciano Emanuel Ambrogi', 'Luciano Ambrogi', 2], ['Bautista Agut', 'Roberto Bautista Agut', 1],
    ['Alexander Zverev', 'Mischa Zverev', 0], ['A. Zverev', 'Mischa Zverev', 0], ['Venus Williams', 'Serena Williams', 0], ['Sebastian Korda', 'Sebastian Baez', 0],
    ['Andres Martin', 'Andrej Martin', 0], ['Andres Martin', 'Juan Cruz Martin Manzano', 0],
  ];
  const wrong = pairs.filter(([a, b2, w]) => P(a, b2) !== w).map(([a, b2, w]) => `${a} | ${b2}: ${P(a, b2)} want ${w}`);
  assert.deepStrictEqual(wrong, []);
  const two = [{ name: 'Alexander Zverev' }, { name: 'Mischa Zverev' }];
  assert.strictEqual(S.matchPlayer('Zverev', two), null, 'surname shared by two candidates: no match');
  assert.strictEqual(S.matchPlayer('A. Zverev', two).item.name, 'Alexander Zverev');
}

/* ---------- 4. plumbing: isolation and caching ---------- */

async function plumbing() {
  const S = freshServer();
  const { cached } = require('../lib/util');
  // cached(): one call per key while fresh, concurrent callers share it, stale value survives an error.
  let calls = 0;
  const v1 = await Promise.all([cached('t:a', 50, async () => ++calls), cached('t:a', 50, async () => ++calls)]);
  assert.deepStrictEqual(v1, [1, 1]);
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(await cached('t:a', 50, async () => { throw new Error('down'); }), 1, 'stale value on error');
  await assert.rejects(cached('t:b', 50, async () => { throw new Error('down'); }), /down/, 'no stale value: error surfaces');

  // A model that throws: its sport gets an error line, games and the other model still come through.
  const { buildBoard } = require('../lib/board');
  const { MODELS } = require('../lib/models');
  MODELS.boom = { id: 'boom', label: 'Boom', run: async () => { throw new Error('parser broke'); } };
  MODELS.half = { id: 'half', label: 'Half', marketDerived: true, run: async (k, sp, games) => new Map(games.map(g => [g.id, { home: 0.5, away: 0.5, source: 'pregame', updated: 'x' }])) };
  global.fetch = async url => {
    const u = new URL(url);
    if (u.pathname.endsWith('/scoreboard')) return reply({ events: [{ id: '9', date: new Date(Date.now() + 3600e3).toISOString(), status: { type: { state: 'pre' } },
      competitions: [{ competitors: [{ homeAway: 'home', team: { abbreviation: 'A', displayName: 'Aa', location: 'Aa', name: 'X' } }, { homeAway: 'away', team: { abbreviation: 'B', displayName: 'Bb', location: 'Bb', name: 'Y' } }] }] }] });
    if (u.host === 'api.elections.kalshi.com') return { ok: false, status: 503, text: async () => '' };
    return reply(u.pathname === '/markets' ? [] : {});
  };
  const b = await buildBoard({ t: { label: 'T', kind: 'two', schedule: { src: 'espn', path: 'x/t', daysAhead: 0 }, kalshi: [{ series: 'KXT', slug: 't' }], poly: { prefix: 't', tag: '1' }, models: ['boom', 'half'] } });
  assert.strictEqual(b.games.length, 1);
  assert.deepStrictEqual(b.errors.sort(), ['T: Boom unavailable (parser broke)', 'T: couldn’t load Kalshi (HTTP 503 from api.elections.kalshi.com)']);
  assert.strictEqual(b.games[0].models.half.home, 0.5);
  assert.strictEqual(b.games[0].models.half.marketDerived, true);
  assert.ok(!b.games[0].models.boom);
  void S;
}

(async () => {
  await section('real ESPN/Kalshi/Polymarket fixtures', realFixtures);
  await section('hand-made edge cases', edgeCases);
  await section('team-name confusion table', nameTable);
  await section('isolation and caching', plumbing);
  await section('three-way pricing', threeWay);
  await section('NHL: MoneyPuck and Elo', nhl);
  await section('soccer: xG model and club names', soccer);
  await section('tennis: forecasts and player names', tennis);
  if (failures) { console.error(`${failures} section(s) failed`); process.exit(1); }
  console.log('All checks passed');
})();
