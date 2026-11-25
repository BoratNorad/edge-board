'use strict';
// Kalshi and Polymarket game markets, normalized to
//   { ticker|slug, day, url, sides: [{ label, code, price: { ask, via, ticker, approx } | null }, x2],
//     draw: { ask, via, ticker, approx, label } | null }      (draw only for three-way sports)
const { getJSON, cached, kalshiDay, polyTime, etDay, num, validPrice, parseArr } = require('./util');

const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const GAMMA = 'https://gamma-api.polymarket.com';

/* ---------- Kalshi ---------- */

function kPrice(m, key) {
  const d = num(m[key + '_dollars']);
  if (d != null) return validPrice(d);
  const c = num(m[key]);
  return c != null ? validPrice(c / 100) : null;
}

function kalshiSeries(series) {
  return cached(`kalshi:${series}`, 30e3, async () => {
    const markets = [];
    let cursor = '';
    for (let i = 0; i < 5; i++) {
      const d = await getJSON(`${KALSHI}/markets?series_ticker=${series}&status=open&limit=1000${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
      const batch = d.markets || [];
      markets.push(...batch);
      cursor = d.cursor;
      if (!cursor || !batch.length) break;
    }
    return markets;
  });
}

const isTie = label => /^(tie|draw)$/i.test(String(label || '').trim());

// kind 'two': two team markets, and the cheaper of Yes-on-team or No-on-opponent (same bet). A Tie market,
//   if a two-way league lists one (NFL can tie), only switches that shortcut off.
// kind 'three': home / away / Tie, each priced at its own Yes ask. No-on-opponent is not the same bet when
//   a draw is possible, so there is no shortcut.
function kalshiParse(markets, { series, slug }, kind = 'two') {
  const byEvent = new Map();
  for (const m of markets) {
    if (!m.event_ticker) continue;
    if (!byEvent.has(m.event_ticker)) byEvent.set(m.event_ticker, []);
    byEvent.get(m.event_ticker).push(m);
  }
  const out = [];
  for (const [ticker, ms] of byEvent) {
    const sides = ms
      .filter(m => !isTie(m.yes_sub_title))
      .map(m => ({ label: String(m.yes_sub_title || '').trim() || m.ticker.split('-').pop(), code: m.ticker.split('-').pop(), m }));
    if (sides.length !== 2) continue;
    const tie = ms.find(m => isTie(m.yes_sub_title));
    if (kind === 'three' && !tie) continue; // a soccer match without its draw market can't be priced
    const hasTie = ms.length > 2 || kind === 'three';
    sides.forEach((s, i) => {
      const yes = kPrice(s.m, 'yes_ask');
      const noOther = hasTie ? null : kPrice(sides[1 - i].m, 'no_ask'); // NO on the opponent = YES on this team
      s.price = yes != null && (noOther == null || yes <= noOther)
        ? { ask: yes, via: 'yes', ticker: s.m.ticker }
        : noOther != null ? { ask: noOther, via: 'no', ticker: sides[1 - i].m.ticker } : null;
      s.volume = num(s.m.volume_fp) || num(s.m.volume) || 0;
    });
    // Game page: kalshi.com/markets/<series>/<series-title-slug>/<event>, e.g. /markets/kxnflgame/nfl-game/kxnflgame-26dec07dalsea
    const url = `https://kalshi.com/markets/${series.toLowerCase()}/${slug}/${ticker.toLowerCase()}`;
    const ev = { ticker, day: kalshiDay(ticker), dayExact: true, sides: sides.map(({ m, ...s }) => s), url,
      start: ms[0].occurrence_datetime || ms[0].expected_expiration_time || null,
      // "...the Guilleme vs Ambrogi professional tennis match in the 2026 ATP Challenger San Salvador Round Of 16 after..."
      event: ((/ in the (.+?) after /.exec(ms[0].rules_primary || '') || [])[1]) || null };
    if (kind === 'three') {
      const ask = kPrice(tie, 'yes_ask');
      ev.draw = ask != null ? { ask, via: 'yes', ticker: tie.ticker, label: 'Draw' } : null;
    }
    out.push(ev);
  }
  return out;
}

async function kalshiEvents(sport) {
  const lists = await Promise.all(sport.kalshi.map(async k => kalshiParse(await kalshiSeries(k.series), k, sport.kind)));
  return lists.flat();
}

/* ---------- Polymarket ---------- */

// Full-game moneylines only. /events carries every prop market (one page of 100 college basketball
// events is ~17 MB) and caps pages at 100, so ask /markets for sportsMarketType=moneyline inside the
// sport's date window and page through it. endDate is the scheduled start, so the window starts
// 8 hours back to keep games in progress.
function isGameLine(m, prefix) {
  if (!m || m.closed === true || m.active === false || m.acceptingOrders === false) return false;
  if (String(m.sportsMarketType || '').toLowerCase() !== 'moneyline') return false; // not first_half_moneyline etc.
  if (!String(m.slug || '').startsWith(prefix)) return false;                     // drops other sports and futures
  const o = parseArr(m.outcomes);
  return !!o && o.length === 2 && !/^(yes|no)$/i.test(String(o[0]));
}

function polyMarkets(sport, daysAhead) {
  const { tag } = sport.poly;
  return cached(`poly:${tag}:${daysAhead}`, 30e3, async () => {
    const now = Date.now();
    const qs = new URLSearchParams({
      sports_market_types: 'moneyline', tag_id: tag, closed: 'false', limit: '100',
      end_date_min: new Date(now - 8 * 3600e3).toISOString(),
      end_date_max: new Date(now + (daysAhead + 1) * 864e5).toISOString(),
    });
    const all = [];
    for (let page = 0; page < 20; page++) {
      qs.set('offset', String(page * 100));
      const batch = await getJSON(`${GAMMA}/markets?${qs}`);
      if (!Array.isArray(batch)) break;
      all.push(...batch);
      if (batch.length < 100) break;
    }
    return all;
  });
}

function polyDay(m, ev) {
  // Slug dates are UTC ("nfl-gb-la-2026-11-26" kicks off 8pm ET on the 25th), so prefer the start time in ET.
  const slugDay = /(\d{4}-\d{2}-\d{2})/.exec(ev.slug || '');
  return etDay(polyTime(m.gameStartTime || ev.startTime)) || (slugDay && slugDay[1]);
}
// The ET day is exact only when it came from a start time, not from the slug.
const polyExact = (m, ev) => !!etDay(polyTime(m.gameStartTime || ev.startTime));

function polyParse(all, prefix) {
  const markets = new Map();
  for (const m of all) if (isGameLine(m, `${prefix}-`)) markets.set(m.slug, m);
  const out = [];
  for (const m of markets.values()) {
    const outcomes = parseArr(m.outcomes);
    const ev = (Array.isArray(m.events) && m.events[0]) || { slug: m.slug };
    const bid0 = validPrice(num(m.bestBid)), ask0 = validPrice(num(m.bestAsk));
    let prices;
    if (ask0 != null && bid0 != null) {
      prices = [{ ask: ask0, approx: false }, { ask: validPrice(1 - bid0), approx: false }];
    } else {
      const last = (parseArr(m.outcomePrices) || []).map(num);
      prices = last.map(p => ({ ask: validPrice(p != null ? p + 0.01 : null), approx: true }));
    }
    out.push({
      slug: ev.slug, day: polyDay(m, ev), dayExact: polyExact(m, ev), url: ev.slug ? `https://polymarket.com/event/${ev.slug}` : 'https://polymarket.com/sports',
      sides: outcomes.map((label, i) => ({ label: String(label), code: '', price: prices[i] && prices[i].ask != null ? prices[i] : null })),
      volume: num(m.volume) || num(ev.volume) || 0,
    });
  }
  return out;
}

// Soccer on Polymarket is three Yes/No markets per match ("Nottingham Forest FC", "Draw (Nottingham
// Forest FC vs. Chelsea FC)", "Chelsea FC"), all typed moneyline and sharing the event slug. bestBid /
// bestAsk are for the first outcome, which is "Yes", so each outcome's price is its own bestAsk.
function polyParse3(all, prefix) {
  const byEvent = new Map();
  for (const m of all) {
    if (!m || m.closed === true || m.active === false || m.acceptingOrders === false) continue;
    if (String(m.sportsMarketType || '').toLowerCase() !== 'moneyline' || !String(m.slug || '').startsWith(`${prefix}-`)) continue;
    const o = parseArr(m.outcomes);
    if (!o || o.length !== 2 || !/^yes$/i.test(String(o[0]))) continue;
    const ev = (Array.isArray(m.events) && m.events[0]) || null;
    if (!ev || !ev.slug) continue;
    if (!byEvent.has(ev.slug)) byEvent.set(ev.slug, { ev, ms: [] });
    byEvent.get(ev.slug).ms.push(m);
  }
  const yesPrice = m => {
    const ask = validPrice(num(m.bestAsk));
    if (ask != null) return { ask, approx: false };
    const last = num((parseArr(m.outcomePrices) || [])[0]);
    const p = validPrice(last != null ? last + 0.01 : null);
    return p != null ? { ask: p, approx: true } : null;
  };
  const out = [];
  for (const { ev, ms } of byEvent.values()) {
    const isDraw = m => /^draw/i.test(String(m.groupItemTitle || '')) || /-draw$/.test(m.slug);
    const draws = ms.filter(isDraw), teams = ms.filter(m => !isDraw(m));
    if (draws.length !== 1 || teams.length !== 2) continue;
    // Keep the market order Polymarket gives (home team first in its titles); matching decides sides anyway.
    out.push({
      slug: ev.slug, day: polyDay(teams[0], ev), dayExact: polyExact(teams[0], ev), url: `https://polymarket.com/event/${ev.slug}`,
      sides: teams.map(m => ({ label: String(m.groupItemTitle || '').trim(), code: '', price: yesPrice(m) })),
      draw: (() => { const p = yesPrice(draws[0]); return p ? { ...p, label: 'Draw' } : null; })(),
      volume: ms.reduce((a, m) => a + (num(m.volume) || 0), 0),
    });
  }
  return out;
}

async function polyEvents(sport, daysAhead) {
  const all = await polyMarkets(sport, daysAhead);
  return sport.kind === 'three' ? polyParse3(all, sport.poly.prefix) : polyParse(all, sport.poly.prefix);
}

module.exports = { kalshiEvents, kalshiParse, polyEvents, polyParse, polyParse3, isGameLine, KALSHI, GAMMA };
