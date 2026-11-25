'use strict';
// One entry per sport. Adding a sport = adding an entry here (and a model adapter if it needs one).
//   kind      'two' (winner, no draw) or 'three' (home / draw / away). Golf ('field') is not built yet.
//   schedule  where the list of games comes from. src 'espn': ESPN scoreboard `path`, one request per ET
//             day for `daysAhead` days (ESPN rejects date ranges). query adds filters (groups=80 is FBS,
//             groups=50 all of Division I).
//   kalshi    series to read, each with the slug of its title for game links
//             (kalshi.com/markets/<series>/<slug>/<event>; the slug is the series title in kebab-case).
//   poly      Polymarket slug prefix and the Gamma tag id that /markets filters by. CBB's own tag (101178)
//             returns nothing there, so it uses 100639 ("games", every sport) and relies on the prefix.
//   models    model adapters that cover the sport, best first.
const SPORTS = {
  nfl: {
    label: 'NFL', kind: 'two',
    schedule: { src: 'espn', path: 'football/nfl', daysAhead: 7 },
    kalshi: [{ series: 'KXNFLGAME', slug: 'nfl-game' }],
    poly: { prefix: 'nfl', tag: '450' },
    models: ['espn'],
  },
  cfb: {
    label: 'CFB', kind: 'two',
    schedule: { src: 'espn', path: 'football/college-football', query: '&groups=80', daysAhead: 7 },
    kalshi: [{ series: 'KXNCAAFGAME', slug: 'college-football-game' }],
    poly: { prefix: 'cfb', tag: '100351' },
    models: ['espn'],
  },
  nba: {
    label: 'NBA', kind: 'two',
    schedule: { src: 'espn', path: 'basketball/nba', daysAhead: 2 },
    kalshi: [{ series: 'KXNBAGAME', slug: 'nba-game' }],
    poly: { prefix: 'nba', tag: '745' },
    models: ['espn'],
  },
  cbb: {
    label: 'CBB', kind: 'two',
    schedule: { src: 'espn', path: 'basketball/mens-college-basketball', query: '&groups=50', daysAhead: 2 },
    kalshi: [{ series: 'KXNCAAMBGAME', slug: 'mens-college-basketball-game' }],
    poly: { prefix: 'cbb', tag: '100639' },
    models: ['espn'],
  },
  nhl: {
    label: 'NHL', kind: 'two',
    schedule: { src: 'espn', path: 'hockey/nhl', daysAhead: 2 },
    kalshi: [{ series: 'KXNHLGAME', slug: 'nhl-game' }],
    poly: { prefix: 'nhl', tag: '899' },
    models: ['moneypuck', 'nhl-elo'],
  },
  // Soccer: three-way, 90 minutes plus stoppage. fd = football-data.co.uk file for the Edge Board xG model.
  // Serie A's Polymarket primary tag (100618) returns nothing on /markets; 101962 does.
  epl: {
    label: 'EPL', kind: 'three', group: 'soccer',
    schedule: { src: 'espn', path: 'soccer/eng.1', daysAhead: 7 },
    kalshi: [{ series: 'KXEPLGAME', slug: 'english-premier-league-game' }],
    poly: { prefix: 'epl', tag: '82' },
    fd: {code: 'E0'},
    models: ['soccer-xg'],
  },
  laliga: {
    label: 'La Liga', kind: 'three', group: 'soccer',
    schedule: { src: 'espn', path: 'soccer/esp.1', daysAhead: 7 },
    kalshi: [{ series: 'KXLALIGAGAME', slug: 'la-liga-game' }],
    poly: { prefix: 'lal', tag: '780' },
    fd: {code: 'SP1'},
    models: ['soccer-xg'],
  },
  bundesliga: {
    label: 'Bundesliga', kind: 'three', group: 'soccer',
    schedule: { src: 'espn', path: 'soccer/ger.1', daysAhead: 7 },
    kalshi: [{ series: 'KXBUNDESLIGAGAME', slug: 'bundesliga-game' }],
    poly: { prefix: 'bun', tag: '1494' },
    fd: {code: 'D1'},
    models: ['soccer-xg'],
  },
  seriea: {
    label: 'Serie A', kind: 'three', group: 'soccer',
    schedule: { src: 'espn', path: 'soccer/ita.1', daysAhead: 7 },
    kalshi: [{ series: 'KXSERIEAGAME', slug: 'serie-a-game' }],
    poly: { prefix: 'sea', tag: '101962' },
    fd: {code: 'I1'},
    models: ['soccer-xg'],
  },
  ligue1: {
    label: 'Ligue 1', kind: 'three', group: 'soccer',
    schedule: { src: 'espn', path: 'soccer/fra.1', daysAhead: 7 },
    kalshi: [{ series: 'KXLIGUE1GAME', slug: 'ligue-1-game' }],
    poly: { prefix: 'fl1', tag: '102070' },
    fd: {code: 'F1'},
    models: ['soccer-xg'],
  },
  mls: {
    label: 'MLS', kind: 'three', group: 'soccer',
    schedule: { src: 'espn', path: 'soccer/usa.1', daysAhead: 7 },
    kalshi: [{ series: 'KXMLSGAME', slug: 'major-league-soccer-game' }],
    poly: { prefix: 'mls', tag: '100100' },
    fd: {code: 'USA', file: 'new'},
    models: ['soccer-xg'],
  },
  // Tennis: no schedule feed, so the games are the Kalshi and Polymarket matches themselves.
  atp: {
    label: 'ATP', kind: 'two', tour: 'atp',
    schedule: { src: 'markets', daysAhead: 3 },
    kalshi: [{ series: 'KXATPMATCH', slug: 'atp-tennis-match' }, { series: 'KXATPCHALLENGERMATCH', slug: 'challenger-atp' }],
    poly: { prefix: 'atp', tag: '101232' },
    models: ['tennis-abstract'],
  },
  wta: {
    label: 'WTA', kind: 'two', tour: 'wta',
    schedule: { src: 'markets', daysAhead: 3 },
    kalshi: [{ series: 'KXWTAMATCH', slug: 'wta-tennis-match' }],
    poly: { prefix: 'wta', tag: '102123' },
    models: ['tennis-abstract'],
  },
};

module.exports = { SPORTS };
