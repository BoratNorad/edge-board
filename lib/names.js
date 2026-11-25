'use strict';
// Matching market labels ("Los Angeles C", "Ohio St.", "Hawaii Rainbow Warriors") to schedule teams.
// The rule everywhere: a loose match must never be able to pair the wrong game. When unsure, don't match.
const { dayDiff } = require('./util');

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

module.exports = { norm, ALIAS, teamNames, nameScore, matchGame };
