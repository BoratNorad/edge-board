'use strict';
// Edge Board soccer model: our own, fitted to football-data.co.uk's free result files (this season and
// last). Not market-derived: it reads goals and expected goals only, never the bookmaker columns.
//
// Each team gets an attack and a defence strength, plus a league home advantage, fitted so that
//   expected home goals = base × home × attack(home) × defence(away)
//   expected away goals = base × attack(away) × defence(home)
// by weighted Poisson maximum likelihood (iterative updates; recent matches weigh more, half-life ~4
// months; each team is pulled slightly toward average, as if it had 3 average matches). The fit target is
// 60% expected goals + 40% actual goals where the file has xG (top five leagues), goals only for MLS.
// Win / draw / loss come from the two goal distributions, with Dixon–Coles' low-score correction
// (rho = -0.08), because independent Poisson goals under-count draws. That's 90 minutes plus stoppage,
// the same thing Kalshi and Polymarket soccer markets settle on.
const { fetchText, cached } = require('../util');
const { soccerScore, soccerKey } = require('../names');

const FD = 'https://football-data.co.uk';
const HALF_LIFE_DAYS = 120, PRIOR_MATCHES = 3, RHO = -0.08, XG_WEIGHT = 0.6;

function parseCSV(text) {
  const rows = [];
  for (const line of String(text).replace(/^﻿/, '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true; else if (c === ',') { cells.push(cur); cur = ''; } else cur += c;
    }
    cells.push(cur);
    rows.push(cells);
  }
  const head = rows.shift() || [];
  return rows.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] || '').trim()])));
}

function fdDate(s) { // dd/mm/yyyy or dd/mm/yy
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(s || '');
  if (!m) return null;
  const y = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  return Date.UTC(y, Number(m[2]) - 1, Number(m[1]));
}

// Rows from either file layout: main leagues (HomeTeam, FTHG, HxG...) or the "new leagues" (Home, HG).
function matches(rows) {
  const out = [];
  for (const r of rows) {
    const home = r.HomeTeam || r.Home, away = r.AwayTeam || r.Away;
    const hg = Number(r.FTHG !== undefined ? r.FTHG : r.HG), ag = Number(r.FTAG !== undefined ? r.FTAG : r.AG);
    const t = fdDate(r.Date);
    if (!home || !away || t == null || r.FTHG === '' || r.HG === '' || !Number.isFinite(hg) || !Number.isFinite(ag)) continue;
    const hx = Number(r.HxG), ax = Number(r.AxG);
    const hasXg = r.HxG !== undefined && r.HxG !== '' && Number.isFinite(hx) && Number.isFinite(ax);
    out.push({ t, home, away, hg, ag, hy: hasXg ? XG_WEIGHT * hx + (1 - XG_WEIGHT) * hg : hg, ay: hasXg ? XG_WEIGHT * ax + (1 - XG_WEIGHT) * ag : ag });
  }
  return out;
}

function fit(ms, now = Date.now()) {
  const teams = [...new Set(ms.flatMap(m => [m.home, m.away]))];
  const A = new Map(teams.map(t => [t, 1])), D = new Map(teams.map(t => [t, 1]));
  const w = ms.map(m => Math.pow(0.5, Math.max(0, now - m.t) / 864e5 / HALF_LIFE_DAYS));
  const W = w.reduce((a, b) => a + b, 0);
  let base = ms.reduce((a, m, i) => a + w[i] * (m.hy + m.ay), 0) / (2 * W), H = 1.25;
  for (let it = 0; it < 60; it++) {
    const gf = new Map(teams.map(t => [t, 0])), ef = new Map(teams.map(t => [t, 0]));
    const ga = new Map(teams.map(t => [t, 0])), ea = new Map(teams.map(t => [t, 0]));
    ms.forEach((m, i) => {
      gf.set(m.home, gf.get(m.home) + w[i] * m.hy); ef.set(m.home, ef.get(m.home) + w[i] * base * H * D.get(m.away));
      gf.set(m.away, gf.get(m.away) + w[i] * m.ay); ef.set(m.away, ef.get(m.away) + w[i] * base * D.get(m.home));
    });
    for (const t of teams) A.set(t, (gf.get(t) + PRIOR_MATCHES * base) / (ef.get(t) + PRIOR_MATCHES * base));
    ms.forEach((m, i) => {
      ga.set(m.away, ga.get(m.away) + w[i] * m.hy); ea.set(m.away, ea.get(m.away) + w[i] * base * H * A.get(m.home));
      ga.set(m.home, ga.get(m.home) + w[i] * m.ay); ea.set(m.home, ea.get(m.home) + w[i] * base * A.get(m.away));
    });
    for (const t of teams) D.set(t, (ga.get(t) + PRIOR_MATCHES * base) / (ea.get(t) + PRIOR_MATCHES * base));
    // keep strengths centred on 1 (geometric mean), so base and home stay interpretable
    for (const M of [A, D]) { const g = Math.exp([...M.values()].reduce((a, v) => a + Math.log(v), 0) / teams.length); for (const t of teams) M.set(t, M.get(t) / g); }
    let hn = 0, hd = 0, bn = 0, bd = 0;
    ms.forEach((m, i) => {
      hn += w[i] * m.hy; hd += w[i] * base * A.get(m.home) * D.get(m.away);
      bn += w[i] * (m.hy + m.ay); bd += w[i] * (H * A.get(m.home) * D.get(m.away) + A.get(m.away) * D.get(m.home));
    });
    H = hn / hd; base = bn / bd;
  }
  return { A, D, H, base, teams, n: ms.length };
}

function pois(l, k) { let p = Math.exp(-l); for (let i = 1; i <= k; i++) p *= l / i; return p; }
function outcome(lh, la) {
  let h = 0, d = 0, a = 0;
  for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) {
    let p = pois(lh, i) * pois(la, j);
    if (i === 0 && j === 0) p *= 1 - lh * la * RHO;
    else if (i === 0 && j === 1) p *= 1 + lh * RHO;
    else if (i === 1 && j === 0) p *= 1 + la * RHO;
    else if (i === 1 && j === 1) p *= 1 - RHO;
    if (i > j) h += p; else if (i === j) d += p; else a += p;
  }
  const s = h + d + a;
  return { home: h / s, draw: d / s, away: a / s };
}
function predict(m, home, away, neutral) {
  const lh = m.base * (neutral ? 1 : m.H) * m.A.get(home) * m.D.get(away);
  const la = m.base * m.A.get(away) * m.D.get(home);
  return { ...outcome(lh, la), lh, la };
}

// ---- which file, which season ----
function seasonCodes(now = new Date()) { // European season starts in August: Nov 2026 -> 2627, last 2526
  const y = now.getUTCFullYear() % 100, cur = now.getUTCMonth() >= 6 ? y : y - 1;
  const two = n => String((n + 100) % 100).padStart(2, '0');
  return [`${two(cur)}${two(cur + 1)}`, `${two(cur - 1)}${two(cur)}`];
}
async function leagueMatches(fd) {
  if (fd.file === 'new') { // all seasons in one file; keep this calendar year and last
    const rows = parseCSV(await cached(`fd:new:${fd.code}`, 6 * 3600e3, () => fetchText(`${FD}/new/${fd.code}.csv`, { ms: 20000 })));
    const y = new Date().getUTCFullYear();
    return matches(rows.filter(r => Number(r.Season) >= y - 1));
  }
  const [cur, prev] = seasonCodes();
  const [a, b] = await Promise.all([cur, prev].map((s, i) => cached(`fd:${s}:${fd.code}`, i === 0 ? 6 * 3600e3 : 7 * 864e5,
    () => fetchText(`${FD}/mmz4281/${s}/${fd.code}.csv`, { ms: 20000 }).catch(e => (i === 1 ? '' : Promise.reject(e))))));
  return matches([...parseCSV(a), ...parseCSV(b)]);
}

// Map each ESPN team to one football-data name, only if exactly one name fits and that name fits no
// other ESPN team. Returns Map(espnTeamId -> fdName).
function mapTeams(espnTeams, fdNames) {
  const out = new Map();
  for (const t of espnTeams) {
    const exact = fdNames.filter(n => soccerScore(n, t) === 3);
    const cands = exact.length ? exact : fdNames.filter(n => soccerScore(n, t) === 2);
    if (cands.length !== 1) continue;
    const rivals = espnTeams.filter(o => o !== t && soccerScore(cands[0], o) >= (exact.length ? 3 : 2));
    if (!rivals.length) out.set(t.id, cands[0]);
  }
  return out;
}

module.exports = {
  id: 'soccer-xg',
  label: 'Edge Board xG',
  marketDerived: false,
  own: true,
  describe: 'Our own goals/xG model from football-data.co.uk results; 90 minutes, home/draw/away',
  parseCSV, matches, fit, outcome, predict, seasonCodes, mapTeams, soccerKey, soccerScore,
  async run(key, sport, games) {
    const model = await cached(`soccer-xg:fit:${key}`, 3 * 3600e3, async () => {
      const ms = await leagueMatches(sport.fd);
      if (ms.length < 60) throw new Error(`only ${ms.length} matches in football-data file`);
      return { m: fit(ms), last: new Date(Math.max(...ms.map(x => x.t))).toISOString() };
    });
    const teams = [...new Map(games.flatMap(g => [g.home, g.away]).map(t => [t.id, t])).values()];
    const map = mapTeams(teams, model.m.teams);
    const out = new Map();
    for (const g of games) {
      if (g.state !== 'pre') continue;
      const h = map.get(g.home.id), a = map.get(g.away.id);
      if (!h || !a) continue;
      const p = predict(model.m, h, a, g.neutral);
      out.set(g.id, { home: p.home, draw: p.draw, away: p.away, source: 'pregame', updated: model.last, xg: [p.lh, p.la] });
    }
    return out;
  },
};
