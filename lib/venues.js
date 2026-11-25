'use strict';
// Kalshi and Polymarket game markets, normalized to
//   { ticker|slug, day, url, sides: [{ label, code, price: { ask, via, ticker, approx } | null }, x2] }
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

function kalshiParse(markets, { series, slug }) {
  const byEvent = new Map();
  for (const m of markets) {
    if (!m.event_ticker) continue;
    if (!byEvent.has(m.event_ticker)) byEvent.set(m.event_ticker, []);
    byEvent.get(m.event_ticker).push(m);
  }
  const out = [];
  for (const [ticker, ms] of byEvent) {
    const sides = ms
      .filter(m => !/^(tie|draw)$/i.test(String(m.yes_sub_title || '').trim()))
      .map(m => ({ label: String(m.yes_sub_title || '').trim() || m.ticker.split('-').pop(), code: m.ticker.split('-').pop(), m }));
    if (sides.length !== 2) continue;
    const hasTie = ms.length > 2;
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
    out.push({ ticker, day: kalshiDay(ticker), sides: sides.map(({ m, ...s }) => s), url });
  }
  return out;
}

async function kalshiEvents(sport) {
  const lists = await Promise.all(sport.kalshi.map(async k => kalshiParse(await kalshiSeries(k.series), k)));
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
      slug: ev.slug, day: polyDay(m, ev), url: ev.slug ? `https://polymarket.com/event/${ev.slug}` : 'https://polymarket.com/sports',
      sides: outcomes.map((label, i) => ({ label: String(label), code: '', price: prices[i] && prices[i].ask != null ? prices[i] : null })),
      volume: num(m.volume) || num(ev.volume) || 0,
    });
  }
  return out;
}

async function polyEvents(sport, daysAhead) {
  return polyParse(await polyMarkets(sport, daysAhead), sport.poly.prefix);
}

module.exports = { kalshiEvents, kalshiParse, polyEvents, polyParse, isGameLine, KALSHI, GAMMA };
