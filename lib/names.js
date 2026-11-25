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

// Find the ESPN game for a two-sided market. Returns { game, sideOf: ['home'|'away', ...], dd }.
// maxDiff: how many days the market's date may be off. 0 when the date is an exact ET game date (Kalshi
// tickers, Polymarket start times): NHL plays home-and-home series on back-to-back days, so a 1-day
// tolerance would pair Nov 28's EDM@SEA market with Nov 27's SEA@EDM game. 1 only for UTC slug dates.
function matchGame(labels, codes, day, games, maxDiff = 1) {
  let best = null;
  for (const g of games) {
    const dd = Math.abs(dayDiff(day, g.day));
    if (day && dd > maxDiff) continue;
    const a0 = nameScore(labels[0], g.away, codes[0]), h1 = nameScore(labels[1], g.home, codes[1]);
    const h0 = nameScore(labels[0], g.home, codes[0]), a1 = nameScore(labels[1], g.away, codes[1]);
    const opts = [];
    if (a0 > 0 && h1 > 0) opts.push({ s: a0 + h1, sideOf: ['away', 'home'] });
    if (h0 > 0 && a1 > 0) opts.push({ s: h0 + a1, sideOf: ['home', 'away'] });
    for (const o of opts) {
      const score = o.s - dd * 0.25;
      if (o.s >= 3 && (!best || score > best.score)) best = { game: g, sideOf: o.sideOf, score, dd };
    }
  }
  return best;
}

/* ---------- soccer ---------- */
// ESPN gives a club the same full name everywhere ("Nottingham Forest"); Kalshi shortens ("Nottingham",
// "Man City"), Polymarket adds the legal suffix ("Nottingham Forest FC"), football-data abbreviates
// ("Nott'm Forest"). So: strip club words (FC, CF, SV, AC...), apply aliases, then accept an exact match or a
// token-prefix match ("man city" ~ "manchester city"). A prefix match only counts if it fits exactly one
// team among the candidates (matchSoccer and mapTeams enforce that), so "Manchester" alone matches nothing.
// football-data abbreviates ("Nott'm Forest", "Man United", "Wolves"). A file name maps to an ESPN team
// only through FD_ALIAS or a token-prefix match that is unique in both directions within the league.
const FD_ALIAS = {
  // England (football-data abbreviations)
  'nott m forest': 'nottingham forest', 'wolves': 'wolverhampton wanderers', 'spurs': 'tottenham hotspur',
  'sheffield weds': 'sheffield wednesday', 'qpr': 'queens park rangers',
  // Spain
  'ath bilbao': 'athletic club', 'athletic bilbao': 'athletic club', 'bilbao': 'athletic club', 'ath madrid': 'atletico madrid',
  'espanol': 'espanyol', 'sociedad': 'real sociedad', 'betis': 'real betis', 'celta': 'celta vigo', 'vallecano': 'rayo vallecano',
  'santander': 'racing santander', 'real racing club': 'racing santander', 'deportivo alaves': 'alaves',
  'la coruna': 'deportivo', 'deportivo la coruna': 'deportivo', 'rc deportivo': 'deportivo',
  // Germany
  'm gladbach': 'borussia monchengladbach', 'ein frankfurt': 'eintracht frankfurt', 'koln': 'cologne', 'fc koln': 'cologne',
  '1 fc koln': 'cologne', 'leverkusen': 'bayer leverkusen', 'dortmund': 'borussia dortmund', 'hertha': 'hertha berlin',
  // Italy
  'inter': 'internazionale', 'inter milan': 'internazionale', 'milan': 'ac milan', 'roma': 'as roma', 'verona': 'hellas verona',
  // France
  'paris sg': 'paris saint germain', 'st etienne': 'saint etienne', 'brestois': 'brest', 'stade brestois': 'brest',
  'lyonnais': 'lyon', 'olympique lyonnais': 'lyon', 'racing club de lens': 'lens', 'rc lens': 'lens',
  // MLS: two Los Angeles clubs. Kalshi writes "Los Angeles F" / "Los Angeles G".
  'los angeles fc': 'lafc', 'los angeles f': 'lafc', 'la fc': 'lafc', 'los angeles g': 'la galaxy', 'los angeles galaxy': 'la galaxy',
  'saint louis': 'st louis city', 'st louis': 'st louis city', 'st louis city sc': 'st louis city',
};
// Legal-form and filler words in club names. Numbers ("04", "1899", "29") are dropped separately.
const CLUB = new Set(['fc', 'afc', 'cf', 'sc', 'ac', 'acf', 'as', 'ssc', 'ss', 'rc', 'rcd', 'ud', 'cd', 'sd', 'ca', 'fk', 'sv', 'bv', 'vfb', 'vfl',
  'tsg', 'bsc', 'fsv', 'rb', 'ogc', 'us', 'es', 'sco', 'club', 'calcio', 'de', 'cfc', 'stade', 'olympique']);
function clean(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}
function soccerKey(s) {
  const c = clean(s); // "LA" is not expanded here: the two Los Angeles clubs go through FD_ALIAS only
  const a = FD_ALIAS[c] || c;
  const k = a.split(' ').filter(w => !CLUB.has(w) && !/^\d+$/.test(w)).join(' ');
  return FD_ALIAS[k] || k; // second pass: "1. FC Köln" -> "koln" -> "cologne"
}
function prefixTokens(a, b) { // every token of a starts the token at the same position in b ("man city" ~ "manchester city")
  const x = a.split(' '), y = b.split(' ');
  return x.length <= y.length && x.length > 0 && x.every((t, i) => y[i].startsWith(t)) && x[0].length >= 3;
}
function soccerScore(label, team) {
  const L = soccerKey(label);
  if (!L) return 0;
  let best = 0;
  for (const n of [team.name, team.short, team.location]) {
    const N = soccerKey(n);
    if (!N) continue;
    if (L === N) return 3;
    if (prefixTokens(L, N) || prefixTokens(N, L)) best = 2;
  }
  return best;
}

// Soccer version of matchGame. Each label is first resolved among all teams playing within a day of the
// market; a partial match that fits two teams is discarded.
function matchSoccer(labels, day, games, maxDiff = 1) {
  const near = games.filter(g => !day || Math.abs(dayDiff(day, g.day)) <= maxDiff);
  const teams = [...new Set(near.flatMap(g => [g.home, g.away]))];
  const resolve = label => {
    const scored = teams.map(t => [t, soccerScore(label, t)]).filter(x => x[1] > 0);
    const top = Math.max(0, ...scored.map(x => x[1]));
    const best = scored.filter(x => x[1] === top);
    return best.length === 1 ? best[0][0] : null;
  };
  const t0 = resolve(labels[0]), t1 = resolve(labels[1]);
  if (!t0 || !t1 || t0 === t1) return null;
  let hit = null;
  for (const g of near) {
    const dd = Math.abs(dayDiff(day, g.day));
    let sideOf = null;
    if (g.home === t0 && g.away === t1) sideOf = ['home', 'away'];
    else if (g.away === t0 && g.home === t1) sideOf = ['away', 'home'];
    if (sideOf && (!hit || dd < hit.dd)) hit = { game: g, sideOf, dd, score: 6 - dd * 0.25 };
  }
  return hit;
}

/* ---------- players (tennis) ---------- */
// Same person, different spellings: "Félix Auger-Aliassime" / "Felix Auger Aliassime", "J. Sinner",
// "Sinner Jannik", "Niels Mcdonald" / "Niels McDonald", "Pedro Vives Marcos", "S D Prajwal Dev", "Jr."/"III".
// playerScore: 3 = same words in any order; 2 = same surname (one or more trailing words) and the given
// names agree as far as both are written (initials allowed); 1 = only a surname on one side. matchPlayer
// accepts the best candidate only if no other candidate scores as high, and never accepts 1 unless the
// surname is unique among the candidates.
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
function playerTokens(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[-'’.]/g, ' ').replace(/[^a-z ]/g, ' ').split(/\s+/).filter(w => w && !SUFFIX.has(w));
}
function givenAgree(a, b) { // ["jannik"] vs ["j"]: every written given-name word agrees with the other (initial ok)
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (!(a[i] === b[i] || (a[i].length === 1 && b[i].startsWith(a[i])) || (b[i].length === 1 && a[i].startsWith(b[i])))) return false;
  return true;
}
function playerScore(x, y) {
  const a = playerTokens(x), b = playerTokens(y);
  if (!a.length || !b.length) return 0;
  if (a.length === b.length && [...a].sort().join(' ') === [...b].sort().join(' ')) return 3;
  // try every surname length (1-3 trailing words) on both sides, in written and reversed ("Sinner Jannik") order
  let best = 0;
  for (const A of [a, [...a.slice(1), a[0]]]) for (const B of [b, [...b.slice(1), b[0]]]) {
    for (let k = 1; k <= 3; k++) {
      if (A.length < k || B.length < k) continue;
      if (A.slice(-k).join(' ') !== B.slice(-k).join(' ')) continue;
      const ga = A.slice(0, -k), gb = B.slice(0, -k);
      if (!ga.length || !gb.length) best = Math.max(best, 1);
      else if (givenAgree(ga, gb)) best = Math.max(best, 2);
    }
  }
  return best;
}
function matchPlayer(label, candidates, nameOf = c => c.name) {
  const scored = candidates.map(c => [c, playerScore(label, nameOf(c))]).filter(x => x[1] > 0);
  const top = Math.max(0, ...scored.map(x => x[1]));
  const best = scored.filter(x => x[1] === top);
  return best.length === 1 ? { item: best[0][0], score: top } : null;
}

module.exports = { norm, ALIAS, teamNames, nameScore, matchGame, soccerKey, soccerScore, matchSoccer, FD_ALIAS, playerTokens, playerScore, matchPlayer };
