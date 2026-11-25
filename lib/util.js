'use strict';
// Shared helpers: polite HTTP, caching, dates, numbers. No dependencies (Node 18+ fetch).

const UA = 'edge-board/2.0 (personal, non-commercial; polls each source at most every few minutes)';

// Minimum gap between two requests to the same host. Sources that are HTML pages we read with
// care get a wide gap; JSON APIs built for this get none.
const HOST_GAP_MS = {
  'moneypuck.com': 3000,
  'tennisabstract.com': 1000,
  'www.tennisabstract.com': 1000,
  'football-data.co.uk': 1000,
};
const lastHit = new Map();
async function hostGate(url) {
  const host = new URL(url).host;
  const gap = HOST_GAP_MS[host];
  if (!gap) return;
  const wait = (lastHit.get(host) || 0) + gap - Date.now();
  lastHit.set(host, Date.now() + Math.max(0, wait));
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
}

async function fetchText(url, { ms = 12000, accept = '*/*' } = {}) {
  await hostGate(url);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { accept, 'user-agent': UA } });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
    return await r.text();
  } finally {
    clearTimeout(timer);
  }
}
async function getJSON(url, ms = 12000) {
  return JSON.parse(await fetchText(url, { ms, accept: 'application/json' }));
}

// cached(key, ttl, fn): one fetch per key per ttl, shared by concurrent callers; if a refresh fails,
// keep serving the last good value (and say how old it is through .t).
const store = new Map();
function cached(key, ttl, fn) {
  const hit = store.get(key);
  if (hit && hit.v !== undefined && Date.now() - hit.t < ttl) return Promise.resolve(hit.v);
  if (hit && hit.p) return hit.p;
  const p = Promise.resolve().then(fn).then(
    v => { store.set(key, { t: Date.now(), v }); return v; },
    e => { if (hit && hit.v !== undefined) { store.set(key, hit); return hit.v; } store.delete(key); throw e; },
  );
  store.set(key, { ...(hit || {}), p });
  return p;
}
function cacheAge(key) { const h = store.get(key); return h && h.t ? Date.now() - h.t : null; }

async function mapLimit(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      try { await fn(items[k], k); } catch (_) { /* one bad item shouldn't sink the board */ }
    }
  });
  await Promise.all(workers);
}

const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
function etDay(d) { return isNaN(d) ? null : ET.format(d); } // "2026-11-24"
function dayDiff(a, b) {
  if (!a || !b) return 0;
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
}
function nextDays(n, from = Date.now()) { // ET days today..today+n as YYYYMMDD
  return [...new Set(Array.from({ length: n + 1 }, (_, i) => etDay(new Date(from + i * 864e5)).replace(/-/g, '')))];
}
const MONTHS = { JAN: '01', FEB: '02', MAR: '03', APR: '04', MAY: '05', JUN: '06', JUL: '07', AUG: '08', SEP: '09', OCT: '10', NOV: '11', DEC: '12' };
function kalshiDay(ticker) {
  const m = /-(\d{2})([A-Z]{3})(\d{2})/.exec(ticker || '');
  return m && MONTHS[m[2]] ? `20${m[1]}-${MONTHS[m[2]]}-${m[3]}` : null;
}
function polyTime(s) { return new Date(String(s || '').replace(' ', 'T').replace(/\+00$/, 'Z')); }
function num(x) { const v = typeof x === 'string' ? parseFloat(x) : x; return Number.isFinite(v) ? v : null; }
function validPrice(p) { return p != null && p > 0 && p < 1 ? Math.round(p * 10000) / 10000 : null; }
function parseArr(x) { if (Array.isArray(x)) return x; try { const v = JSON.parse(x); return Array.isArray(v) ? v : null; } catch (_) { return null; } }

module.exports = { UA, fetchText, getJSON, cached, cacheAge, mapLimit, etDay, dayDiff, nextDays, kalshiDay, polyTime, num, validPrice, parseArr, HOST_GAP_MS };
