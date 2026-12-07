# GPU Forward Desk — Architecture (ADR-001)

## Goal
Dashboard of GPU rental prices (spot, on-demand, interruptible, term/forward) plus
prediction-market signals (Polymarket, Kalshi), refreshed hourly and on request,
at ~$0/month.

## Decision: "static-first, serverless-free" with an optional live server

```
             ┌──────────── GitHub Actions (cron :17 every hour + manual dispatch) ─┐
             │  restore data/ from the `data` branch                               │
             │  node collector/run.ts → latest.json, history.json, history-daily   │
             │  force-push data/ as ONE orphan commit to `data` (no history growth)│
             │  deploy web/ + data/ to GitHub Pages from the built artifact        │
             └─────────────────────────────────────────────────────────────────────┘
 Sources ──► collector (adapters → normalize → aggregate → store)
             ┌──────────── Optional: `npm start` (Node, zero deps) ────────────────┐
             │  serves web/, GET /api/snapshot, GET /api/history, GET /api/health   │
             │  POST /api/refresh (cooldown), in-process hourly scheduler           │
             └─────────────────────────────────────────────────────────────────────┘
```

| Option | Cost | Hourly | On-demand | Verdict |
|---|---|---|---|---|
| GitHub Actions + Pages (public repo) | $0 (unlimited minutes) | cron | `workflow_dispatch` / server mode | **Chosen (hosted)** |
| GitHub Actions + Pages (private repo) | $0 within 2,000 min/mo (~730 used) | cron | same | OK |
| Cloudflare Workers + D1 + Cron | $0 free tier | cron trigger | yes | Good upgrade path |
| Render/Fly/Railway free tier | $0–5, sleeps | needs keep-alive | yes | Not chosen |
| VPS | $4–6/mo | cron | yes | Not needed |

## Principles
- **Zero runtime dependencies.** Node ≥ 22.18 runs TypeScript natively (type stripping),
  `node:test` for tests, `node:http` for the server. Nothing to patch, nothing to pay for.
- **Adapters are isolated.** Each source implements `Adapter { id, name, kind, fetch(ctx) }`;
  a failure in one never breaks a run (per-source status, timeout, retry w/ backoff).
- **No accounts required.** All default sources are public read-only endpoints. Optional
  keys (e.g. `RUNPOD_API_KEY`) are read from env/GitHub Secrets; the adapter is `skipped` if absent.
- **Pure functions for normalization/aggregation** → unit tested against recorded fixtures.
- **Bounded history, split by resolution**:
  - `data/history.json`: hourly runs for the last 7 days (+3 h slack). It is loaded on every page view.
  - `data/history-daily.json`: one row per UTC day, holding the median of that day's runs, for 90 days. The UI loads it only when the 30d or 90d range is selected.
  - Kalshi curve rows are not stored, because they are not part of the curve line.
  - A corrupt history file is moved to `history.corrupt-<ts>.json` and a warning is logged. History then starts fresh.
- **Git history does not grow**: `main` gets no data commits. CI keeps `data/` on a `data` branch that holds a single orphan commit, force-pushed on every run. At the start of each run it restores that branch's files.
- **Resilience**:
  - A failed source keeps its previous rows for up to 6 h (`SourceReport.carried_forward_from`). The UI shows "showing data from HH:MM".
  - `collect --only=x` merges its result into the existing snapshot.
- **Plausibility bands** per GPU model drop placeholder prices, for example RunPod's $0.50 H200 NVL. See `PRICE_BOUNDS` in `collector/aggregate.ts`.
- **Server hardening**:
  - binds to 127.0.0.1 by default;
  - `POST /api/refresh` accepts same-origin requests only, and also requires a token when `REFRESH_TOKEN` is set;
  - sends HTML/JS/CSS with `no-cache`;
  - gzips text responses.
- **Static frontend**: vanilla ES modules, hand-rolled SVG charts, no build step, CSP-friendly.

## Data contract
See `collector/types.ts` (single source of truth) — `Snapshot` (latest.json) and `History` (history.json).

## "Forward" prices — what they mean here
True GPU forwards are thin. We build a **forward curve** per GPU model from:
1. Term/reserved quotes where available (SF Compute blocks by start date & duration, reserved tiers).
2. Spot / on-demand marketplace medians as the `spot` tenor.
3. Prediction markets as directional signal (shown separately, never mixed into $ prices).
Each curve point carries its `source` and `venue`, so users can judge quality.

The dashboard draws the curve **line** from Polymarket points only. Kalshi's monthly ladders are thin and often paused, so they appear as unconnected hollow markers behind an opt-in toggle. They are always listed in the table. Market-implied points settling within 3 days are shown in the table only.
