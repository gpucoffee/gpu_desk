# Prediction markets as forward signal for GPU rental prices (Polymarket, Kalshi)

Research date: 2026-12-07 (all numbers are snapshots from this date). Everything below was verified with live
`curl` calls unless it is marked **UNVERIFIED**. No accounts or API keys were used.

## TL;DR

* **Polymarket lists actual GPU rental-price futures-style markets.** These are monthly "average rental price above $X"
  strike ladders for **H100, H200, B200, B300**, settled on the **Ornn Compute Price Index (OCPI)**
  (`data.ornn.com/markets/h100-sxm` etc.), with expiries from Dec 2026 to Dec 2028. They are liquid: about $1–3.6M volume
  per front-month event, with spreads of 1–2 cents. Taken together they form a **market-implied forward curve** for GPU-hour
  prices, which is the most useful single signal for this dashboard. The tag `gpu-prices` (id `106603`) holds all of them.
* **Kalshi has equivalent series**: `KXH100MS`, `KXH200MS`, `KXB200MS`, `KXA100MS`, `KXRTX5090MS` (monthly average) and
  `*MAX` (year-end). They also settle on Ornn (`dashboard.ornnai.com/compute`, mean of hourly values). They are **much
  thinner**: hundreds to tens of thousands of contracts, books are empty or wide, and last prices are non-monotone.
  At fetch time (~20:30 UTC) **every live market in these series had `status: "inactive"`** (not tradable, empty
  orderbook), even though trades had printed earlier the same day. Treat Kalshi as a secondary or confirmation source.
* Context markets (both venues): NVDA market cap and month-end close, NVDA data-center revenue and guidance, hyperscaler
  2027 capex guidance, "GPU compute futures trading in the US", China export and H200 licence markets, and data-center
  moratoria.
* CORS: Polymarket Gamma and CLOB return `access-control-allow-origin: *`, so a browser can call them directly.
  **Kalshi only allows allow-listed origins** (it echoes `kalshi.com` and `http://localhost:3000`; an arbitrary origin
  gets **HTTP 403**). Fetch Kalshi server-side.

---

## 1. Endpoints

### 1.1 Polymarket (no auth for any of these)

| Endpoint | Auth | CORS | Rate limit (docs, per IP, Cloudflare throttling = delays rather than 429) | Key fields |
|---|---|---|---|---|
| `GET https://gamma-api.polymarket.com/public-search?q=&limit_per_type=&events_status=active` | none | `*` | 350 req/10s | `events[]` (with nested `markets[]`), `pagination{hasMore,totalResults}` |
| `GET https://gamma-api.polymarket.com/events?tag_slug=&active=true&closed=false&limit=&offset=` | none | `*` | 500 req/10s | event `id, slug, title, endDate, volume, liquidity, openInterest, tags[], series[], seriesSlug, resolutionSource, markets[]` |
| `GET https://gamma-api.polymarket.com/events/keyset?tag_slug=&closed=false&limit=&after_cursor=` | none | `*` | 500 req/10s | `{events[], next_cursor}` (cursor pagination) |
| `GET https://gamma-api.polymarket.com/events/slug/{slug}` | none | `*` | 500 req/10s | single event, as above |
| `GET https://gamma-api.polymarket.com/markets?slug=` / `?id=` / `?clob_token_ids=` | none | `*` | 300 req/10s | `question, groupItemTitle, outcomes, outcomePrices, clobTokenIds, bestBid, bestAsk, lastTradePrice, spread, volumeNum, liquidityNum, volume24hr, oneDayPriceChange, endDate, closed, active, conditionId` |
| `GET https://gamma-api.polymarket.com/tags/slug/{slug}` | none | `*` | 200 req/10s | `id, label, slug` |
| `GET https://gamma-api.polymarket.com/series?slug=` | none | `*` | general 4000/10s | `id, slug, title, recurrence` |
| `GET https://clob.polymarket.com/prices-history?market={tokenId}&interval=1w&fidelity=60` (or `startTs`/`endTs`) | none | `*` (+ `allow-credentials`) | 1000 req/10s | `history[{t (unix s), p (0-1)}]` |
| `GET https://clob.polymarket.com/book?token_id=` / `POST /books` | none | `*` | 1500 / 500 req/10s | `bids[], asks[] {price,size}`, `tick_size, min_order_size, last_trade_price, timestamp` |
| `GET https://clob.polymarket.com/midpoint?token_id=` / `POST /midpoints` | none | `*` | 1500 / 500 req/10s | `{"mid":"0.515"}` / `{tokenId: mid}` |
| `GET https://clob.polymarket.com/price?token_id=&side=buy\|sell`, `GET /spread?token_id=` | none | `*` | 1500 req/10s | `{"price":..}`, `{"spread":..}` |

The rate limits come from https://docs.polymarket.com/api-reference/rate-limits.md, where the general limit is
15,000 req/10s. No `x-ratelimit-*` headers were seen on Gamma or CLOB responses. Gamma `cache-control: public, max-age=60`
(300 on `/events`).

### 1.2 Kalshi (base `https://api.elections.kalshi.com/trade-api/v2`, no auth for market data)

| Endpoint | Auth | CORS | Rate limit | Key fields |
|---|---|---|---|---|
| `GET /series` (all, about 17.5k series, ~22 MB, **`limit` is ignored**) | none | allow-list only | token bucket (see below) | `ticker, title, category, tags[], frequency, settlement_sources[], product_metadata` |
| `GET /series?tags=Compute` / `?category=Science%20and%20Technology` | none | allow-list only | " | as above; `tags=Compute` returned 47 series |
| `GET /series/{series_ticker}` | none | allow-list only | " | single series |
| `GET /events?series_ticker=&with_nested_markets=true&status=open&limit=&cursor=` | none | allow-list only | " | `events[{event_ticker, series_ticker, title, sub_title, strike_date, markets[]}]`, `cursor` |
| `GET /markets?series_ticker=&status=open&limit<=1000&cursor=` (also `event_ticker=`, `tickers=`) | none | allow-list only | " | see the field list below |
| `GET /markets/{ticker}` | none | allow-list only | " | `{market:{...}}` |
| `GET /markets/{ticker}/orderbook?depth=` | none | allow-list only | " | `orderbook_fp{yes_dollars[[price,qty]], no_dollars[[price,qty]]}` (bids only) |
| `GET /markets/trades?ticker=&limit=&cursor=` | none | allow-list only | " | `trades[{yes_price_dollars, no_price_dollars, count_fp, created_time, taker_side}]` |
| `GET /series/{s}/markets/{t}/candlesticks?start_ts=&end_ts=&period_interval=1\|60\|1440` | none | allow-list only | **cost 50 tokens** | `candlesticks[{end_period_ts, yes_bid{open,high,low,close}_dollars, yes_ask{...}, price{previous_dollars, ...}, volume_fp, open_interest_fp}]` |
| `GET /exchange/status` | none | allow-list only | " | `trading_active, exchange_active` |

**Kalshi market fields (verified 2026-12-07).** The legacy integer-cent fields `yes_bid`, `yes_ask`, `last_price`,
`volume` and `open_interest` **are no longer returned**. Only fixed-point strings are returned:
`yes_bid_dollars, yes_ask_dollars, no_bid_dollars, no_ask_dollars, last_price_dollars, previous_price_dollars,
previous_yes_bid_dollars, previous_yes_ask_dollars` (dollars, 0–1, up to 4 dp), `volume_fp, volume_24h_fp,
open_interest_fp, yes_bid_size_fp, yes_ask_size_fp` (contracts, 2 dp, 1 contract = $1 notional),
`notional_value_dollars, close_time, open_time, expected_expiration_time, latest_expiration_time, status, result,
strike_type, floor_strike, cap_strike, yes_sub_title, rules_primary, rules_secondary, price_ranges,
price_level_structure`. See https://docs.kalshi.com/getting_started/fixed_point_migration.md. There is no
`liquidity_dollars` on markets.

**Kalshi rate limits.** The token bucket is documented at https://docs.kalshi.com/getting_started/rate_limits.md, and
unauthenticated limits are described only as "separate". Observed response headers: `x-ratelimit-limit: 600`,
`x-ratelimit-cost: 10` (50 for candlesticks), `x-ratelimit-remaining`, `x-ratelimit-reset` (seconds, about 3 s to full).
That implies roughly 200 tokens/s, or about 20 simple reads/s (inferred). A 429 returns
`{"error":{"code":"too_many_requests"}}` with no `Retry-After`. Bursts of a few back-to-back requests triggered 429
here, possibly because the IP is shared, so **stay at 5 req/s or less and back off exponentially**.

**Kalshi status values.** The `status` query filter accepts `unopened|open|closed|settled` (`paused` was not tested
because the request was rate-limited). The **`status` field on a market** uses different words: `active`, `inactive`,
`closed`, `finalized`, and so on. `status=open` returned **0 markets** for the GPU series because they were all
`inactive` at that moment. The collector should therefore fetch without a status filter and drop
`finalized/settled/determined` locally.

**Kalshi CORS (verified).**
- `Origin: https://example.com` gets 403.
- `Origin: https://kalshi.com` and `Origin: http://localhost:3000` get 200. The preflight echoes the origin with
  `access-control-allow-credentials: true`.
- Use a server-side collector or proxy.

---

## 2. Curl commands that worked

```bash
# --- Polymarket discovery ---
curl -s --max-time 30 -G "https://gamma-api.polymarket.com/public-search" \
  --data-urlencode "q=h100" --data-urlencode "limit_per_type=25" --data-urlencode "events_status=active"

# Tag listing. limit>50 REQUIRES gzip, otherwise {"error":"gzip_required"}; use --compressed
curl -s --compressed --max-time 30 \
  "https://gamma-api.polymarket.com/events?tag_slug=gpu-prices&active=true&closed=false&limit=100&offset=0"

# keyset pagination (param name is after_cursor; "cursor"/"next_cursor" are silently ignored -> page 1 again)
curl -s --compressed --max-time 30 "https://gamma-api.polymarket.com/events/keyset?tag_slug=gpu-prices&closed=false&limit=50"
curl -s --compressed --max-time 30 "https://gamma-api.polymarket.com/events/keyset?tag_slug=gpu-prices&closed=false&limit=50&after_cursor=<next_cursor>"

curl -s --max-time 30 "https://gamma-api.polymarket.com/events/slug/h100-average-rental-price-in-january-2027"
curl -s --max-time 30 "https://gamma-api.polymarket.com/markets?slug=h100-average-rental-price-in-january-2027-above-2pt90"
curl -s --max-time 30 "https://gamma-api.polymarket.com/tags/slug/gpu-prices"          # -> id 106603
curl -s --max-time 30 "https://gamma-api.polymarket.com/series?slug=h100-average-rental-price"

# --- Polymarket CLOB (token id = clobTokenIds[0] for "Yes") ---
TOK=6264893265706810312830190108276932346478301525529938465925141052263414534658   # H100 Jan-2027 > $2.90, Yes
curl -s --max-time 30 "https://clob.polymarket.com/prices-history?market=$TOK&interval=1w&fidelity=60"   # 150 hourly pts
curl -s --max-time 30 "https://clob.polymarket.com/prices-history?market=$TOK&interval=max&fidelity=1440" # daily, since listing
curl -s --max-time 30 "https://clob.polymarket.com/prices-history?market=$TOK&startTs=1796400000&endTs=1796677000&fidelity=60"
curl -s --max-time 30 "https://clob.polymarket.com/book?token_id=$TOK"
curl -s --max-time 30 "https://clob.polymarket.com/midpoint?token_id=$TOK"                 # {"mid":"0.515"}
curl -s --max-time 30 "https://clob.polymarket.com/spread?token_id=$TOK"
curl -s --max-time 30 -X POST https://clob.polymarket.com/midpoints -H 'Content-Type: application/json' -d "[{\"token_id\":\"$TOK\"}]"
curl -s --max-time 30 -X POST https://clob.polymarket.com/books     -H 'Content-Type: application/json' -d "[{\"token_id\":\"$TOK\"}]"

# --- Kalshi (do NOT send a foreign Origin header -> 403) ---
K=https://api.elections.kalshi.com/trade-api/v2
curl -s --compressed --max-time 90 "$K/series" -o series.json                 # ~22 MB, all series
curl -s --compressed --max-time 30 "$K/series?tags=Compute"                   # 47 compute series
curl -s --compressed --max-time 30 "$K/series/KXH100MS"
curl -s --compressed --max-time 30 "$K/markets?series_ticker=KXH100MS&limit=1000"
curl -s --compressed --max-time 30 "$K/events?series_ticker=KXH100MS&with_nested_markets=true&limit=5"
curl -s --compressed --max-time 30 "$K/markets/KXH100MS-26DEC-3.000"
curl -s --compressed --max-time 30 "$K/markets/KXBOARDNVDA-01JAN27-TCOX/orderbook?depth=10"
curl -s --compressed --max-time 30 "$K/markets/trades?ticker=KXH100MS-26DEC-3.000&limit=200"
curl -s --compressed --max-time 30 "$K/series/KXH100MS/markets/KXH100MS-26DEC-3.000/candlesticks?start_ts=$(( $(date +%s)-30*86400 ))&end_ts=$(date +%s)&period_interval=1440"
```

Fixtures (trimmed, 30 KB or less) are in `docs/research/fixtures/`: `polymarket_search.json`,
`polymarket_event_h100.json`, `polymarket_prices_history.json`, `polymarket_book.json`, `kalshi_series.json`,
`kalshi_markets.json`, `kalshi_events.json`, `kalshi_orderbook.json`, `kalshi_candlesticks.json`.

---

## 3. Curated currently-open markets (snapshot 2026-12-07 ~21:00 UTC)

### 3.1 Polymarket: GPU rental price ladders (tag `gpu-prices`, 32 open events)

Each event is a set of binary "Above $K" markets, with `negRisk=false`. P(above K) is the Yes price. The implied median
is a linear interpolation where P crosses 0.5. Monthly events settle on the arithmetic mean of finalized daily
Ornn OCPI settles for that month.

| Series slug (Gamma `seriesSlug`) | Front event slug | Front vol | Implied median ($/GPU-hr) by expiry month |
|---|---|---|---|
| `h100-average-rental-price` | `h100-average-rental-price-in-december-2026` | $3.15M | Dec-26 **2.97**, Jan-27 2.93, Feb 2.93, Mar 2.90, Jun 2.89, Sep 2.73, Dec-27 2.66, Dec-28 1.83 |
| `h200-average-rental-price` | `h200-average-rental-price-in-december-2026` | $2.12M | Dec-26 **5.97**, Jan 5.84, Feb 5.85, Mar 5.83, Jun 5.96, Sep 5.73, Dec-27 5.65, Dec-28 4.03 |
| `b200-average-rental-price` | `b200-average-rental-price-in-december-2026` | $3.63M | Dec-26 **8.64**, Jan 8.66, Feb 8.73, Mar 8.45, Jun 8.69, Sep 7.35, Dec-27 7.20, Dec-28 5.25 |
| `b300-average-rental-price` | `b300-average-rental-price-in-december-2026` | $1.68M | Dec-26 **10.63**, Jan 10.58, Feb 10.74, Mar 10.69, Jun 10.59, Sep 10.31, Dec-27 10.15, Dec-28 7.93 |

Example ladder for H100 Jan-2027 (event id `1445760`; mid prices):
>$2.30 0.91, >$2.50 0.82, >$2.70 0.70, >$2.80 0.62, **>$2.90 0.52**, >$3.00 0.46, >$3.20 0.29, >$3.50 0.16, >$3.70 0.09.
Gamma market id `7278005`, slug `h100-average-rental-price-in-january-2027-above-2pt90`, bid 0.51 / ask 0.52.

Older bucket-style events are also open. They settle on a single day's Ornn value on Dec 31 2026:
- `gpu-rental-prices-{h100,h200,a100,rtx-6000}-end-of-december-2026`
- `gpu-rental-prices-{h100,h200,b200}-end-of-2026-2026070916…`
- `gpu-rental-prices-b200-end-of-2026-higher-strikes`
- touch markets `gpu-rental-prices-{h100,h200,b200}-hit-in-2026-…`

These are lower volume ($15k–145k).

### 3.2 Polymarket: context markets

| Slug | Title | Current (Yes) |
|---|---|---|
| `gpu-compute-futures-traded-in-the-us-by` | GPU compute futures trading in the US by…? | Dec-31-26 0.004, **Mar-31-27 0.55**, Jun-30-27 0.67 ($365k vol) |
| `nvidias-market-cap-end-of-2026` | Nvidia's market cap end of 2026 | <$4.0T **0.89**, $4.0–4.5T 0.09 |
| `nvda-above-in-december-2026` | NVDA close above ___ end of Dec | >$120 0.70, >$130 0.55, >$140 0.37 |
| `will-nvidia-nvda-q4-data-center-revenue-be-above` | NVDA Q4 data-center revenue | >$121B 0.87, >$125B 0.60, >$127B 0.46 (thin) |
| `nvidia-q1-fy2028-revenue-guidance-above` | NVDA Q1 FY28 guidance | >$147.5B 0.57, >$152.5B 0.38 (thin) |
| `amazon-2027-capex-guidance-above`, `meta-…`, `alphabet-…`, `tsmc-2027-capex-guidance-above` | 2027 capex guidance | AMZN >$305B 0.51; META >$220B 0.63; GOOGL >$300B 0.54; TSMC >$81B 0.61 |
| `nvidia-resumes-china-ai-chip-shipments-by` | NVIDIA resumes China AI-chip shipments | Mar-27 0.14, Jun-27 0.48, Dec-27 0.57 |
| `us-approves-nvidia-blackwell-sales-to-china-by` | Blackwell sales to China approved | Mar-27 0.07, Dec-27 0.33 |
| `nvidia-hit-with-a-bis-export-control-penalty-by` | BIS export-control penalty | Dec-26 0.03, Mar-27 0.10 |
| `will-any-state-enact-a-data-center-moratorium-by-december-31-2026…` | State data-center moratorium in 2026 | 0.52 |

Also present: daily, weekly and 15-minute NVDA up/down markets (`nvda-updown-*`). These are noise for this use case,
so exclude them.

### 3.3 Kalshi: GPU price series (all settle on Ornn, `dashboard.ornnai.com/compute`)

| Series | Title | Events open | Notes |
|---|---|---|---|
| `KXH100MS` | H100 Monthly (avg of hourly Ornn values) | `KXH100MS-26DEC` … `-27AUG` | Strikes $2.00–$4.00 in $0.25 steps. Dec-26 vol 12.9k contracts, OI 4.0k. Last: >$2.75 0.79, >$3.00 0.34, >$3.25 0.12 |
| `KXH200MS` | H200 Monthly | `-26DEC` … `-27AUG` | Dec-26: >$6.00 0.63, >$6.50 0.26, >$7.00 0.15 |
| `KXB200MS` | B200 Monthly | `-26DEC` … `-27AUG` | Last prices are non-monotone, so not usable without filtering |
| `KXA100MS`, `KXRTX5090MS` | A100 / RTX 5090 Monthly | `-26DEC` … `-27AUG` | Thin |
| `KXH100MAX`, `KXH200MAX`, `KXA100MAX`, `KXRTX5090MAX`, `KXB200MAX` | "Yearly directional": price above $X by/on Dec 31 2026 | `*-26DEC31` | Thin |
| `KXH100WS`, `KXH200WS`, `KXB200WS`, `KXA100WS`, `KXRTX5090WS` | Weekly | none (last finalized Oct 2026) | — |
| `KXDDR5MS`, `KXDDR5WS`, `KXDRAMAY` | DRAM price | open | Adjacent hardware signal |
| `KXANTHTOKENM`, `KXOPENTOKENM`, `KXGOOGTOKENM`, `KXDEEPTOKENM` | LLM token price | 0 live seen | — |

All live markets in the series above had **`status: inactive`** at fetch time, with an empty orderbook
(`{"yes_dollars":[],"no_dollars":[]}`). Trades in `KXH100MS-26DEC-3.000` printed at 16:12 UTC the same day and appear
around the clock. The reason for the pause is **UNVERIFIED**: it could be a temporary halt or periodic index-related
pauses.

Kalshi context (status `active`):
- `KXH200REVOKE-27APR01` (US suspends/revokes H200 China export licence)
- `KXNVDACHARGE-28JAN01`
- `KXNVDAA-28JANHEAD` (NVDA headcount)
- `KXBOARDNVDA-01JAN27`
- `KXCHIPEXPORTLAW-26NOV`, `KXCHIPREVIEWLAW-26NOV`
- `KXDATACENTCON-27JAN04` (US data-center construction spending)
- `KXUSDCCAPACITY-27MAR05` (US data-center capacity)
- `KXSEMIPRODH-26`

**No Kalshi NVDA share-price range markets were found.** `KXNVDA`, `KXNVDAREV`, `KXNVDAEPS` and `KXAAMMCAPEX` exist as
series but had 0 markets.

---

## 4. Discovery strategy (the collector must auto-discover)

Markets roll monthly: new month events are created, and they close at 04:59 UTC on the 1st of the following month for
Polymarket, or 03:59:59 UTC for Kalshi. **Never hardcode market ids.** Hardcode only *series/tag identifiers*, which
are stable, and re-discover every run (hourly is plenty).

### Polymarket

1. **Primary (tag):** `GET /events?tag_slug=gpu-prices&active=true&closed=false&limit=100` with gzip, or use
   `/events/keyset` with `after_cursor` until `next_cursor` is absent. Also pull `tag_slug=ornn` (a superset that
   includes older bucket events) and `tag_slug=compute`, then dedupe by event `id`.
2. **Series check:** group by `seriesSlug`. Expected values are `h100-average-rental-price`, `h200-…`, `b200-…`,
   `b300-…`, plus legacy `h100-rental-price`, `h100-rental-price-hit`, and so on. Alert if a known series disappears
   or a new `*-rental-price*` series appears.
3. **Keyword fallback:** `GET /public-search?q={kw}&events_status=active&limit_per_type=50` for
   `["gpu rental", "h100", "h200", "b200", "b300", "a100", "rtx 6000", "ornn", "compute price", "gpu compute futures"]`.
   Keep events where `closed=false`.
4. **Context set** (separate category): search
   `["nvidia market cap", "nvda close above", "nvda data center revenue", "nvidia revenue guidance", "capex guidance", "china ai chip", "blackwell china", "export control", "data center moratorium"]`.
   Exclude slugs matching `^nvda-updown-` and `up-or-down`.
5. **Filters:** keep `active && !closed && enableOrderBook`. Optionally keep `liquidityNum >= 1000` per market or
   `volume >= 10000` per event. Parse the strike from `groupItemTitle` with the regex `Above \$([\d.]+)` for ladders,
   or bucket ranges like `\$a-\$b`, `<\$a`, `\$a\+` for bucket events. Parse the underlying (H100/H200/B200/B300/A100/
   RTX 6000) from the series slug or title, and the reference month from the event slug (`in-(month)-(year)`).
6. **History:** for each market use `clobTokenIds[0]` (the Yes token) with
   `/prices-history?market=<token>&interval=max&fidelity=1440` for daily data, or `startTs/endTs` with `fidelity=60`
   for hourly data. Store snapshots yourself, because history is only kept for the token's lifetime.

### Kalshi

1. **Primary:** `GET /series?tags=Compute` returns 47 series. Keep tickers matching
   `^KX(H100|H200|B200|B300|A100|RTX5090|RTXPRO6000|B100)(MS|MON|WS|W|Q|MAX)$`, plus DRAM if wanted. Also keep any series
   whose `settlement_sources[].url` contains `ornn`, which future-proofs against new tickers.
2. **Context:** from the full `/series` dump (about weekly, because it is 22 MB), regex the titles/tickers for
   `nvidia|nvda|gpu|h100|h200|b200|chip export|semiconductor|data ?center|capex|compute`. Drop false positives:
   `KXGPUSDW` (GBPUSD), `KXCHIPBURRITO` and `KXCMG*` (Chipotle), `KXRANKLISTSONGBBH100`, `KXF1CHIP`, `KXNFLOPOTY`.
3. **Markets:** `GET /markets?series_ticker={s}&limit=1000` **without a status filter**, paginating on `cursor`. Keep
   `status in {active, inactive}` and `close_time > now`, and keep a `tradable = (status=="active")` flag.
4. **Strike:** `floor_strike` with `strike_type` (`greater`, `less`, `between` with `cap_strike`). The month comes from
   the event ticker suffix (`-26DEC`) or `expected_expiration_time`.
5. **History:** candlesticks with `period_interval=60` or `1440`. They cost 5 times a normal request, so batch them
   (`/markets/candlesticks` batch endpoint, **UNVERIFIED** here) and pace at 5 req/s or less.

---

## 5. Normalization

Target record:
`{venue, market_id, title, outcome, probability, bid, ask, volume_usd, liquidity, close_time, url, category}`,
plus the recommended extras `{event_id, series, underlying, strike, strike_type, ref_period, status, last_price, fetched_at}`.

| Field | Polymarket (Gamma market) | Kalshi (market) |
|---|---|---|
| venue | `"polymarket"` | `"kalshi"` |
| market_id | `id` (Gamma, e.g. `7278005`). Also keep `conditionId` and `clobTokenIds[0]` | `ticker` (e.g. `KXH100MS-27JAN-3.000`) |
| title | `question` | `title` |
| outcome | `"Yes"` (`outcomes[0]`); label = `groupItemTitle` | `"Yes"`; label = `yes_sub_title` |
| probability (0–1) | midpoint `(bestBid+bestAsk)/2` if both are present and `spread <= 0.10`, else `lastTradePrice`, else `outcomePrices[0]` (already the mid-or-last price used by the UI) | mid of `yes_bid_dollars`/`yes_ask_dollars` if bid > 0 and ask < 1 and the spread is 0.10 or less, else `last_price_dollars`; null if `volume_fp == 0` |
| bid / ask | `bestBid` / `bestAsk` (floats) | `float(yes_bid_dollars)` / `float(yes_ask_dollars)` |
| volume_usd | `volumeNum`, which is USDC so roughly USD (24h: `volume24hr`) | `float(volume_fp) × notional_value_dollars` (=1). This is contract count, an upper bound on USD traded (24h: `volume_24h_fp`) |
| liquidity | `liquidityNum` (USD resting depth, Gamma-computed) | `float(open_interest_fp)` (contracts). No depth field, so sum the orderbook if needed |
| close_time | `endDate` (ISO, UTC) | `close_time` |
| url | `https://polymarket.com/event/{event.slug}` | `https://kalshi.com/markets/{series_ticker.lower()}` (exact deep-link format **UNVERIFIED**) |
| category | `gpu_price` if the event has tag `gpu-prices` or `ornn` or the series matches `rental-price`; otherwise `nvda`, `capex`, `export_control`, `datacenter`, `ai_lab` by keyword | `gpu_price` if the series has tag `Compute` and the Ornn settlement source; else as for Polymarket |
| strike | regex on `groupItemTitle` | `floor_strike` / `cap_strike` |

**Deriving a forward price from a ladder.** For each (underlying, month), sort the "Above K" markets by K. Enforce
monotonicity (P non-increasing in K, using isotonic regression or a cumulative-min), then:
- implied median = the K where P crosses 0.5 (linear interpolation);
- implied mean ≈ K_min + Σ P(>K_i)·ΔK_i, with tails clipped.

Plot the medians by month to get the forward curve. Polymarket ladders are clean enough for this. Kalshi ladders
currently are not; use only markets with two-sided quotes.

---

## 6. Caveats

* **Geo-restrictions.** Polymarket events carry `restricted: true`, and trading is geoblocked in the US and several
  other jurisdictions (see Polymarket docs; not exercised here). **Read-only Gamma and CLOB market data needs no
  account and worked from this (US-egress, CloudFront IAD) environment.** Kalshi is a CFTC-regulated DCM, and trading
  requires an account with KYC. **Public market data (series, events, markets, orderbook, trades, candlesticks) needs no
  auth or KYC.**
* **Settlement index differences.**
  - Polymarket monthly markets use the mean of *finalized daily* Ornn OCPI settles (`data.ornn.com`).
  - Kalshi `*MS` uses the mean of *hourly* Ornn values (`dashboard.ornnai.com/compute`).
  - Legacy Polymarket "end of 2026" events use the single Dec-31 daily value.

  These are close but not identical underlyings. Show the resolution source next to each curve. Prices are
  marketplace-index $/GPU-hour, not hyperscaler on-demand list prices.
* **Kalshi `inactive` status.** Markets can be non-tradable while still listed, and `status=open` then returns nothing.
  Bid/ask on inactive markets is stale or placeholder (for example 0.00/1.00), so fall back to last trade and flag it.
* **Kalshi integer-cent fields are gone.** Use `*_dollars` (strings) and `*_fp` (strings). Parse them with `Decimal` or
  `float`.
* **Polymarket gzip.** `/events` and `/events/keyset` with `limit > 50` return `{"error":"gzip_required"}` unless you
  send `Accept-Encoding: gzip` (`curl --compressed`). The keyset cursor param is `after_cursor`.
* **Polymarket `/book` ordering.** `bids` are sorted ascending and `asks` descending, so the **best levels are the last
  elements**. Prefer `/midpoint`, `/spread`, or Gamma `bestBid/bestAsk`.
* **Polymarket `/price?side=buy`** returned 0.51 (the best bid) for a 0.51/0.52 book. The docs' side semantics are
  confusing, so do not rely on it. Use the book or Gamma fields.
* `prices-history` with `interval=1w&fidelity=60` returned 150 points. Points are sparse when there is no trading. The
  returned value `p` is the Yes price.
* The Kalshi `/series` dump is about 22 MB and ignores `limit`. Cache it and use `?tags=Compute` or `?category=` for
  hourly runs.
* Volumes on Kalshi are contracts. Polymarket `volume` is cumulative USDC since listing, and the event volume is the
  sum over strikes, which double-counts economic exposure across a ladder.
* Thin markets: NVDA data-center revenue, guidance, and capex ladders have $2–6k of volume and wide spreads. Weight them
  low or show them with liquidity badges.
