'use strict';
// Model adapters. Each exports:
//   id, label, marketDerived (true if betting odds are an input, so it isn't an independent opinion),
//   describe (what the number measures), and run(key, sport, games) -> Map(gameId -> probabilities)
// where probabilities = { home, away, draw?, source: 'pregame'|'live', updated: ISO time }.
const MODELS = {};
for (const m of [require('./espn'), require('./moneypuck'), require('./nhl-elo'), require('./soccer-xg'), require('./tennis-abstract')]) MODELS[m.id] = m;
module.exports = { MODELS };
