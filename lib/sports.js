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
};

module.exports = { SPORTS };
