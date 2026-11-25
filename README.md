# Edge Board

Kalshi and Polymarket game prices for NFL, college football (FBS), NBA and men's college basketball (Division I), set against ESPN's
win probability (pregame matchup predictor, or live win probability once a game starts), ranked
by expected value.

## Run it on your phone (Render, free)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/BoratNorad/edge-board)

Or by hand:

1. Put this folder in a GitHub repo.
2. On render.com: New → Blueprint → pick the repo (it reads `render.yaml`).
   Or New → Web Service, start command `node server.js`.
3. Open the `onrender.com` URL in Safari on your iPhone → Share → Add to Home Screen.
   It opens full-screen like an app.

The free plan sleeps after ~15 minutes idle, so the first open can take up to a minute.

## Run it locally

    node server.js                    # Node 18+, no npm installs needed
    npm test                          # offline test on saved real API responses (test/fixtures/)
    node test/capture-fixtures.js     # refresh those fixtures from the live APIs

Then on your phone (same Wi-Fi) open `http://<your-computer's-IP>:3000`.

## How the math works

- ESPN probability `q` for the team.
- Price `p` = best ask. On Kalshi it also checks buying No on the opponent, which is the same bet
  and sometimes cheaper (skipped when the market has a Tie outcome).
- All-in cost `c = p + fee`. Kalshi taker fee ≈ 0.07 × p × (1 − p) per contract (Kalshi rounds
  the order total up to the cent). Polymarket fee is a setting, default 0.
- Edge = `q − c` (dollars per $1 contract), return per $1 = `(q − c) / c`, Kelly = `(q − c) / (1 − c)`.

## Data sources (public, no keys)

- ESPN: `site.api.espn.com/.../scoreboard?dates=YYYYMMDD` (one day per request: date ranges now
  return HTTP 400; college football uses `groups=80` (FBS), college basketball `groups=50` (all of Division I)) and `.../summary?event=`. Pregame:
  `predictor.homeTeam.gameProjection` (a percent string, e.g. "55.3"). Live: the scoreboard's
  `competitions[0].situation.lastPlay.probability.homeWinPercentage` (0–1), falling back to the last
  entry of the summary's `winprobability`.
- Kalshi: `api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXNFLGAME | KXNCAAFGAME | KXNBAGAME | KXNCAAMBGAME`.
  Prices are only `yes_ask_dollars` / `no_ask_dollars` strings ("0.7200"); `yes_sub_title` is the city or
  school ("Seattle", "Ohio St.", "Los Angeles C"). Game page: `kalshi.com/markets/<series>/<series-title-slug>/<event>`.
- Polymarket: `gamma-api.polymarket.com/markets?sports_market_types=moneyline&tag_id=…&end_date_min=…&end_date_max=…`,
  paged 100 at a time (Gamma caps pages at 100). Not `/events`: those carry every prop market, about 17 MB
  per page for college basketball. Tags: NFL 450, CFB 100351, NBA 745; CBB's own tag (101178) returns nothing
  here, so it uses 100639 ("games", every sport) and keeps slugs starting `cbb-`. `endDate` is the scheduled
  start, so the window starts 8 hours back to keep live games. `bestBid` / `bestAsk` are for the first
  outcome. Outcomes are nicknames for pro teams ("Packers"), school names for football ("Ohio State") and
  "School Nickname" for basketball ("Hawaii Rainbow Warriors").

These are unofficial for ESPN and can change without notice. If a league shows a load error or
few matches, check the field names in `server.js` first: series tickers in `LEAGUES`,
`yes_sub_title` / `yes_ask_dollars` for Kalshi, `sportsMarketType` / `bestBid` / `bestAsk` for Polymarket.
If a team never matches, add its spelling to `ALIAS` in `server.js`.
