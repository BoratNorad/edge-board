# Edge Board

Kalshi and Polymarket game prices set against independent win-probability models, ranked by expected
value, on a phone-sized web app.

| Sport | Games from | Model(s) | Outcome |
|---|---|---|---|
| NFL, college football (FBS), NBA, men's college basketball (D-I) | ESPN | ESPN (pregame predictor, live win probability) | win |
| NHL | ESPN | MoneyPuck; Edge Board Elo (backup) | win incl. OT/shootout |
| EPL, La Liga, Bundesliga, Serie A, Ligue 1, MLS | ESPN | Edge Board xG | home / draw / away, 90 min |
| ATP (tour + Challenger), WTA | the Kalshi/Polymarket matches | Tennis Abstract | match winner |

"Edge Board" models are our own, deliberately simple, and will disagree with markets more often than the
published ones. None of the models above uses betting odds; a model that does would be marked
"built from betting odds" in the app.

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
    npm test                          # offline tests on saved real responses (test/fixtures/)
    node test/capture-fixtures.js     # refresh NFL/CFB/NBA/CBB fixtures
    node test/capture-sources.js nhl soccer tennis   # refresh the newer sources' fixtures

Then on your phone (same Wi-Fi) open `http://<your-computer's-IP>:3000`.

## Layout

    server.js            HTTP, board cache
    lib/sports.js        one entry per sport: schedule source, Kalshi series, Polymarket prefix/tag, kind, models
    lib/models/          one adapter per model (espn, moneypuck, nhl-elo, soccer-xg, tennis-abstract)
    lib/schedule.js      ESPN game lists         lib/venues.js   Kalshi + Polymarket
    lib/names.js         team, club and player matching        lib/board.js   puts it together
    public/ev.js         fee / EV / Kelly math (shared by the page and the tests)

A model adapter returns, per game, a probability for every outcome, whether it is pregame or live, when
it was updated, and whether it is built from betting odds. Each schedule, venue and model fails on its own:
a broken source adds an error line for its sport and the rest of the board carries on.

## How the math works (unchanged)

- Model probability `q` for that exact outcome (home, away, or draw).
- Price `p` = best ask. In two-way sports Kalshi also checks buying No on the opponent, which is the same
  bet and sometimes cheaper. Not in three-way soccer, where No on the opponent also wins on a draw.
- All-in cost `c = p + fee`. Kalshi taker fee ≈ 0.07 × p × (1 − p) per contract (Kalshi rounds the order
  total up to the cent). Polymarket fee is a setting, default 0.
- Edge = `q − c` (dollars per $1 contract), return per $1 = `(q − c) / c`, Kelly = `(q − c) / (1 − c)`.
- A "≈" price means nobody is offering: it is the last trade + 1¢, shown in the table but never ranked as a bet.

## Sources

- **ESPN** `site.api.espn.com/.../scoreboard?dates=YYYYMMDD` (one day per request; ranges return 400),
  `.../summary?event=`. Unofficial, can change without notice.
- **Kalshi** `api.elections.kalshi.com/trade-api/v2/markets?series_ticker=…`. Series were found through
  `/series?category=Sports`: KXNFLGAME, KXNCAAFGAME, KXNBAGAME, KXNCAAMBGAME, KXNHLGAME, KXEPLGAME,
  KXLALIGAGAME, KXBUNDESLIGAGAME, KXSERIEAGAME, KXLIGUE1GAME, KXMLSGAME, KXATPMATCH, KXATPCHALLENGERMATCH,
  KXWTAMATCH. Game page: `kalshi.com/markets/<series>/<series-title-slug>/<event>`.
- **Polymarket** `gamma-api.polymarket.com/markets?sports_market_types=moneyline&tag_id=…` inside the
  sport's date window, paged 100 at a time. Soccer is three Yes/No markets per match (team, "Draw (…)",
  team). Serie A needs tag 101962 (its primary tag returns nothing); CBB uses 100639 plus the `cbb-` prefix.
- **MoneyPuck** day page `moneypuck.com/moneypuck/dates/YYYYMMDD.htm`. MoneyPuck asks for approval before
  scraping anything not on its data page; this app polls it lightly (10 min, 1 min while live, 3 s apart)
  and pauses for an hour on a 403/429. Credit: MoneyPuck.com. Non-commercial use only.
- **football-data.co.uk** result CSVs (`mmz4281/<season>/<E0|SP1|D1|I1|F1>.csv`, `new/USA.csv`), read for
  goals and xG only. robots.txt allows crawling.
- **Tennis Abstract** tournament forecast pages under `/current/` and the home page. robots.txt disallows
  `/jsfrags/`, `/jsmatches/`, `/jsplayers/`; we never request those.

Not used, and why: FanGraphs (MLB) says it doesn't support scraping; numberFire is now FanDuel Research,
whose terms forbid unauthorized automated access; Opta Analyst only exposes match odds through an
undocumented internal endpoint and its model is built from betting odds; Data Golf needs a paid key (golf
is a to-do). If a team or player never matches, add the spelling to `ALIAS`/`FD_ALIAS` in `lib/names.js`.
