# GPU Forward Desk

A dashboard of GPU rental prices: what an H100, H200, B200 or B300 costs per GPU-hour today, and what prediction markets imply it will cost in the coming months.

- **Marketplace prices:** spot, on-demand and interruptible asks from public marketplaces.
- **Forward curve:** derived from Polymarket strike ladders.
- **Prediction markets:** GPU, compute and chip markets from Polymarket and Kalshi.

The data refreshes every hour, and you can also refresh it on demand. The default setup costs **$0**: it runs on GitHub Actions and GitHub Pages, needs no accounts or API keys, and has zero npm dependencies.

![GPU Forward Desk, 1440 px, dark theme](docs/screenshot-1440-dark.png)

## Data sources

| Source | Status | Auth | What it provides |
|---|---|---|---|
| [Vast.ai](https://vast.ai) | On by default | None (public offers API) | Hundreds of live on-demand and interruptible offers, priced per GPU |
| [RunPod](https://runpod.io) | On by default | None (public GraphQL `gpuTypes`) | Secure and community list prices. Placeholder rows are dropped: zero prices, SKUs with no stock, and community prices below 25% of the secure price |
| [Polymarket](https://polymarket.com) | On by default | None (Gamma API) | Monthly "average Ornn rental price above $K" ladders for H100, H200, B200 and B300. These are the **forward curve**. Also context markets on Nvidia, chips and AI compute |
| [Kalshi](https://kalshi.com) | On by default | None (public trade API) | Monthly GPU-price ladders. Their books are thin and often paused, so they are shown separately and are off by default. Also tracked as prediction markets |
| [Silicon Data](https://silicondata.com) | Opt-in (`SILICONDATA_SCRAPE=1`) | None (HTML scrape) | Neo-cloud index and implied forward rates. **This is licensed data: check their terms before you enable it.** |
| [SF Compute](https://sfcompute.com) | Optional | `SFCOMPUTE_TOKEN` | Order-book term quotes by start date (untested against a live token) |
| [Lambda](https://lambda.ai) | Optional | `LAMBDA_API_KEY` | On-demand instance prices |
| [Prime Intellect](https://primeintellect.ai) | Optional | `PRIME_INTELLECT_API_KEY` | Aggregated GPU availability and prices (untested against a live key) |

Each source runs as an isolated adapter, with its own timeout and retries.

- **Failed source.** If a source fails, its previous rows are carried forward for up to 6 h. The source is marked `error` and gets a `carried_forward_from` time, and the UI shows "showing data from HH:MM".
- **Implausible prices.** Per-model bands drop them. H100 must be between $0.5 and $15/GPU-hr, H200 $1–20, B200 $1.5–30, B300 $2–40, A100 $0.2–8, and other models $0.05–200.

## How forward prices are derived

Polymarket lists a monthly ladder for each GPU. Each rung asks whether the average Ornn rental price for that month will be **above $K**, and its price is the probability that the answer is yes. The implied forward price is the **median of that distribution**, which is the strike where P(above) crosses 50%. It is computed in three steps (`collector/ladder.ts`):

1. Read each rung's probability: the mid of bid/ask, or the last trade.
2. Make the ladder monotone with isotonic regression (pool-adjacent-violators), so that P(above) never rises as the strike rises.
3. Interpolate linearly between the two strikes that bracket 50%.

Worked example (H100, December 2026):

| Above | P(above) |
|---|---|
| $2.80 | 79% |
| **$2.90** | **61%** |
| **$3.00** | **41%** |
| $3.10 | 23% |

The 50% crossing lies between $2.90 and $3.00:

`2.90 + (0.61 − 0.50) / (0.61 − 0.41) × 0.10 = 2.90 + 0.055 = **$2.955 /GPU-hr**`

Confidence is set to `low` when the ladder doesn't bracket 50% (the result is clamped), and to `high` when the ladder is tight, has at least 4 rungs and at least $10k of liquidity.

On the dashboard:

- **The curve line** connects only Polymarket points. Markers show the marketplace median on-demand price ("Now") and any index or term quotes.
- **Kalshi's ladders** go through the same math. They appear as hollow, unconnected markers behind the "Show Kalshi (low liquidity)" toggle, and they are always listed in the table view, which has a Venue column.
- **Months settling within 3 days** are listed in the table only.
- **The "24h ago" and "7d ago" overlays** compare Polymarket with Polymarket.
- **Settlement dates** are shown in UTC.

## Quick start

Requires Node ≥ 22.18, which runs TypeScript natively. There is no `npm install`.

```bash
npm run collect      # fetch all sources → data/latest.json, data/history.json, data/history-daily.json (~15–30 s)
npm start            # http://localhost:8787  (serves web/ + data/, hourly collection, Refresh button)
```

Open <http://localhost:8787>. Other ways to look at the UI:

- **Sample data:** `npm run sample` regenerates `web/sample/*` from your real `data/`. Then serve the repo root with `python3 -m http.server` and open `/web/?sample=1`.
- **Static mode:** any static server pointed at `web/`, with `data/` copied into it.

Useful collector flags:

```bash
npm run collect -- --only=runpod,vast   # refresh just these sources, merged into the existing snapshot
npm run collect:dry -- --only=polymarket --json   # print, write nothing
```

An unknown id prints the valid ids and exits with code 2.

## Deploy to GitHub Pages (free)

1. Push this repo to GitHub. Public repos get unlimited Actions minutes. A private repo uses about 730 of its 2,000 free minutes a month.
2. Go to **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. Go to **Settings → Actions → General → Workflow permissions** and select **Read and write permissions**. The workflow force-pushes the `data` branch.
4. Go to **Actions → collect-and-deploy → Run workflow** once, or wait for the next `:17` cron.
5. The site is published at `https://<user>.github.io/<repo>/`.

How the workflow (`.github/workflows/collect-and-deploy.yml`) stores data:

- It runs `npm run check` and `npm test` first.
- It restores `data/` from the **`data` branch**, collects, validates, and then force-pushes `data/` back to that branch as **a single orphan commit**. Git history therefore never grows.
- It deploys `web/` + `data/` to Pages from the built artifact.
- `main` never gets data commits.
- To inspect the raw data, look at the `data` branch, or at `https://<user>.github.io/<repo>/data/latest.json`.

GitHub often starts cron runs 15–60 min late. The UI only marks data **Stale** after 2 h 15 min.

## On-demand refresh

| Where | How |
|---|---|
| Server mode (`npm start`) | Click **Refresh** or press `R`. It POSTs `/api/refresh` and shows "Collecting fresh data… (~30 s)", with a 90 s timeout. The server runs one refresh at a time and enforces a 60 s cooldown. |
| GitHub Pages | **Actions → collect-and-deploy → Run workflow**. The Pages UI's Refresh button re-reads the deployed files and shows "Hosted mode". |
| CLI | `gh workflow run collect-and-deploy.yml` |

Server security:

- The server binds to `127.0.0.1` by default. Set `HOST=0.0.0.0` to expose it.
- `POST /api/refresh` rejects cross-site and cross-origin browser requests, using `Sec-Fetch-Site` and `Origin`.
- If `REFRESH_TOKEN` is set, the request also needs `Authorization: Bearer <token>` or `X-Refresh-Token: <token>`. In the browser, run `localStorage.setItem('gfd-refresh-token', '<token>')`.
- Behind a reverse proxy, forward the original `Host` header so the same-origin check passes.

## Optional API keys

None of these are required. Set them as environment variables locally (see `.env.example`), or in **Settings → Secrets and variables → Actions**.

| Variable | Kind | Effect |
|---|---|---|
| `SFCOMPUTE_TOKEN` | secret | SF Compute order-book term quotes |
| `LAMBDA_API_KEY` | secret | Lambda on-demand prices |
| `PRIME_INTELLECT_API_KEY` | secret | Prime Intellect availability and prices |
| `RUNPOD_API_KEY` | secret | Authenticated RunPod query. Optional; public prices work without it |
| `SILICONDATA_SCRAPE=1` | **variable** (not a secret) | Opt-in scrape of Silicon Data's public index and forward pages. Their data is licensed: **read their terms of use first** and enable this only if you're allowed to. |

Server-only settings: `PORT`, `HOST`, `SCHEDULE=0`, `REFRESH_TOKEN`, `REFRESH_COOLDOWN_S`, `DATA_DIR`, `COLLECT_ONLY`.

## Cost

| Item | Cost |
|---|---|
| GitHub Actions (public repo, hourly, ~1 min/run) | $0 |
| GitHub Pages hosting | $0 |
| Data sources (default set) | $0, no accounts |
| Repo growth from data | $0. The `data` branch is one force-pushed commit of about 3 MB |
| **Total** | **$0/month** |

## Architecture

```
sources ─► collector/adapters/* ─► normalize ─► aggregate (summary, forward curve, plausibility bands)
                                                   │
                                                   ▼
                     store: data/latest.json · history.json (7 d hourly) · history-daily.json (90 d daily medians)
                                                   │
             ┌─────────────────────────────────────┴───────────────────────────────┐
     GitHub Actions → `data` branch + Pages            server/server.ts (zero-dep node:http, optional)
                                                       /api/snapshot · /api/history[-daily] · /api/health · POST /api/refresh
                                                   │
                                                   ▼
                     web/ — vanilla ES modules, hand-rolled SVG charts, strict CSP, no build step
```

- `collector/types.ts` is the single source of truth for the data contract.
- `collector/validate.ts` checks the contract at runtime (`npm run validate`).
- See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) for the decision record, and [`docs/QA-REPORT.md`](docs/QA-REPORT.md) for the QA findings this version fixes.

## Testing

| Command | What it does |
|---|---|
| `npm test` | Unit tests (`node:test`): adapters on recorded fixtures, ladder math, aggregation and plausibility bands, history split and daily roll-up, carry-forward, `--only` merge, server auth, caching and gzip, and the browser modules' pure logic. **This is what CI runs.** |
| `npm run check` | Imports every collector, server and script module (TS syntax), and runs `node --check` on `web/js` |
| `npm run validate` | Validates `data/*.json` against the contract |
| `npm run test:e2e` | **Local only** (needs Playwright + Chromium + python3). It runs `e2e/ui-smoke.mjs` twice:<br>1. against `web/sample` with a static server, where Refresh must fall back to hosted mode;<br>2. with `--server` against the real `node server/server.ts` on a temp copy of `data/`, where Refresh must POST `/api/refresh` and end with "Data updated". In this pass the server collects only RunPod, so a refresh takes about 1 s.<br>Both passes cover 1440/375 px in dark and light themes, keyboard navigation, the Kalshi toggle, paused markets, lazy daily history, and degraded data. |
| `npm run sample` | Regenerates `web/sample/*` from real `data/`. If real history is short, it walks backwards from the real snapshot through the real store code, so the sample always matches the current data shape |

## Limitations

- **Thin forward market.** The forward curve reflects Polymarket's monthly Ornn-index ladders. Those markets are thin: the curve is an indication, not a tradable price. Kalshi's ladders are thinner still and often paused.
- **Listed asks only.** Marketplace prices are listed asks, not executed trades. Vast.ai contributes hundreds of offers while RunPod contributes one list price per SKU, so the medians lean toward Vast.ai.
- **Short history at first.** History starts with your first collection. The 30d and 90d ranges fill in over time, and points older than 7 days are daily medians.
- **Unverified adapters.** SF Compute and Prime Intellect follow their documented API shapes but have not been tested with live keys.
- **Static hosting refresh.** Static hosting can't trigger a collection from the page. Use the Actions button or `gh workflow run` instead.
- **Not financial advice.**
