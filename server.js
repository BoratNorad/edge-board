'use strict';
/*
 * Edge Board
 * Kalshi and Polymarket game prices set against independent win-probability models, ranked by
 * expected value, served as a phone-sized web app. No dependencies: needs Node 18+ (built-in fetch).
 *   lib/sports.js     what each sport is: schedule source, markets, outcome type, models
 *   lib/models/       one adapter per probability model
 *   lib/schedule.js   game lists      lib/venues.js   Kalshi + Polymarket      lib/names.js   matching
 *   lib/board.js      puts it together
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { buildBoard } = require('./lib/board');

const PORT = process.env.PORT || 3000;
const BOARD_TTL = Number(process.env.BOARD_TTL_MS || 45000);

let board = null, boardAt = 0, inflight = null;
function getBoard(force) {
  const age = Date.now() - boardAt;
  if (board && (age < BOARD_TTL || (force && age < 10e3))) return Promise.resolve(board);
  if (!inflight) {
    inflight = buildBoard()
      .then(b => { board = b; boardAt = Date.now(); return b; })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

/* ---------- http ---------- */

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.js': 'text/javascript' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') { res.writeHead(200); return res.end('ok'); }
  if (url.pathname === '/api/board') {
    try {
      const b = await getBoard(url.searchParams.has('fresh'));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify(b));
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: String(e.message || e) }));
    }
  }
  const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Edge Board on http://localhost:${PORT}`));
}

module.exports = {
  buildBoard,
  ...require('./lib/names'),
  ...require('./lib/venues'),
  SPORTS: require('./lib/sports').SPORTS,
  MODELS: require('./lib/models').MODELS,
  loadSchedule: require('./lib/schedule').loadSchedule,
  kalshiDay: require('./lib/util').kalshiDay,
};
