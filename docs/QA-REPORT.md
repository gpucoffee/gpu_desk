# GPU Forward Desk — QA Report

Date: 2026-12-07 · Tester: independent QA agent · Build: working tree in the repository root

## Verdict

**Not ready to ship. Two high-severity integration bugs need fixing first (F1, F2). Fix F3 and F4 soon after.**

The backend is solid. Unit tests, the module check and data validation pass. Adapters fail independently, history dedupe works, `/api/refresh` is single-flight, path traversal is blocked, and the security headers are present. The static UI holds up under the degraded-data smoke tests, and real data produced no console errors or CSP violations at either viewport.

The two halves were built against different data. The frontend was developed and smoke-tested only on `web/sample/latest.json`. That file differs from what the collector really produces:
- it has a single curve source;
- it uses category `gpu_price`;
- it includes a `tensordock` source that does not exist.

With real data:
- The forward curve mixes Kalshi and Polymarket points into one sawtooth line per GPU.
- The KPI tiles show the low-confidence Kalshi number but label it "Polymarket".
- The Refresh button in server mode times out on the client after 20 s. The real collection takes 27 s. The UI then wrongly switches itself to "Hosted mode".

## Findings

| ID | Sev | Area | Description | Repro | Suggested fix |
|---|---|---|---|---|---|
| F1 | **High** | UI ↔ server (refresh) | `api.js` aborts `POST /api/refresh` after `TIMEOUT_MS = 20000`. A real collection takes 17–28 s (Kalshi alone takes 16.8 s; full run measured at 27.5 s). The abort is caught as a network error, and `triggerRefresh()` returns `{mode:'hosted'}`. The UI then (a) shows "Hosted mode — data updates hourly" in server mode, (b) immediately re-reads the *old* files and announces "Already up to date", and (c) starts a 60 s cooldown. The fresh data arrives about 8 s later but is not shown until the next hourly auto-poll. | `npm start`, click Refresh. Evidence: `after1 20.22s {hosted:true, live:'Already up to date (data from 21:20)'}`, `reqfailed /api/refresh net::ERR_ABORTED`. Server log: `collection finished duration_ms 27538`. | Use a much longer timeout for refresh (for example 120 s, above the 60 s per-adapter timeout). Treat only 404/405/501 as hosted, not AbortError or TypeError. Alternative: make refresh async (202, then poll `/api/health.refreshing`, then reload). |
| F2 | **High** | Contract: forward curve | The backend sends **two `market_implied` points per (gpu_model, expiry)**: `kalshi (Ornn hourly)` (low confidence) and `polymarket (Ornn OCPI)` (high). `forward.js` groups by `gpu_model` only, so it draws one zig-zag line through both. For example, B200 jumps 8.7 → 4.2 → 8.7 between Jun and Jul '27. Further effects:<br>(a) The table view keys cells by `kind\|tenor`, so Kalshi values are silently overwritten by Polymarket.<br>(b) Tooltip rows show two identical "H100 · Market-implied" rows with no source name.<br>(c) The `priorCurve` overlay mixes both sources, and `find()` picks an arbitrary one for "24h ago".<br>(d) The caption says the curve is "Polymarket … ladders" only.<br>(e) The ladder panel shows 7 cards per month, which is very long on mobile. | `qa-server-1440.png`, `qa-static-forward.png`; `node -e` dump of `forward_curve` (H100 Dec 2026: kalshi 2.9036 low, polymarket 2.9646 high). | Choose one approach: (1) draw the line through Polymarket (or the best-confidence point per expiry) and plot Kalshi as unconnected hollow markers or a separate dashed series; or (2) have the backend emit one blended point per expiry. Include `source` in the series, tooltip, table key and history sanitizer. Collapse the ladder cards to the selected source. |
| F3 | **High** | KPI tiles | The front-month implied price is `forward_curve.filter(market_implied).sort(days_out)[0]`. `buildForwardCurve` sorts ties by `source.localeCompare`, so `kalshi` comes before `polymarket`, and the tile shows the **low-confidence Kalshi** price. `frontLine()` then hard-codes the label `· Polymarket`. Real output: "Dec 2026 implied $2.90 · Polymarket", but Polymarket's value is $2.96. For H200 the tile shows $6.18 (Kalshi, illiquid flat 85% ladder) against Polymarket's $5.96. | `qa-server-1440.png`, KPI row. | Prefer `confidence` high > medium > low (then polymarket) when choosing the front point. Render `p.source` instead of the literal "Polymarket". |
| F4 | **Medium-High** | Storage / perf | `history.json` grows to about **3.9 MB after 30 days** (192 runs; 490 KB gzipped) and about 5 MB at 90 days. `curve` makes up 55% of it (77 rows/run, each repeating ts/model/expiry/kind/source). The UI downloads it in full on every load and every hour (`cache: no-store` + `?t=`). The node server does not compress. CI commits it every hour, which adds roughly 10+ MB/day of git objects (more than 3 GB/yr) to the repo. | `node scratchpad/qa/synth.ts` (30 d of hourly `appendRun`): `runs 192 bytes 3893601`; `gzip -c` → 490172. | Move to a columnar layout (`ts[]` once, arrays per series). Round prices to 3 dp. Thin to every 3–6 h after 48 h. Keep only one curve source in history, or split history into a separate file that is not committed (for example a `gh-pages`/`data` branch with force-push, or an Actions artifact/cache). Add gzip to the server. |
| F5 | Medium | UI ↔ store (history thinning) | The store thins runs older than 7 d to one per UTC day, but `history.js` breaks lines at `GAP = 2h05m`. In the 30d and 90d ranges, everything older than 7 days renders as **disconnected dots**, while the caption says "Lines break where the hourly collector missed a run". | `qa-static-history-30d.png` vs `qa-static-history-7d.png` | Make the gap adaptive (for example `max(2h, 1.5 × local spacing)`), or set the gap to about 26 h for points older than `FULL_RESOLUTION_DAYS`. |
| F6 | Medium | Timezone | `parseDate('2026-12-31')` is UTC midnight, and `dateLong()` formats in local time. In the Americas, the ladder header and tooltip read "**settles Dec 30, 2026**" for a Dec 31 expiry. `forwardTicks` also mixes local month boundaries with UTC `days_out`. | Playwright `timezoneId:'America/Los_Angeles'` → `ladder head: … settles Dec 30, 2026` | Format date-only strings with `timeZone:'UTC'`, or parse them as local dates. |
| F7 | Medium | Contract: optional fields dropped | `sanitizeSnapshot`/`sanitizeHistory` drop every optional field the backend added:<ul><li>`PredictionMarket.tradable`: Kalshi markets are `tradable:false` and display "Bid 0¢ · Ask 100¢" with a stale last-trade probability, with no "paused" marker.</li><li>`label`, `strike`, `gpu_model` (the UI regex-matches `title` instead), `event_title`, `one_day_change`.</li><li>`SourceReport.notes`: non-fatal warnings are never shown in Source health.</li><li>`HistoryCurvePoint.kind/source`: needed for F2(c).</li></ul>Category labels also mismatch: the UI maps `gpu_price` (sample) but real data uses `gpu-prices`, so the raw slug "gpu-prices" is shown. | `grep` of `web/js/api.js` vs `Object.keys(prediction_markets[0])`; screenshot market cards show "gpu-prices". | Pass these fields through the sanitizer. Show a "paused / not tradable" badge and hide the bid/ask for Kalshi. Use `m.gpu_model` for GPU scoping. Add `'gpu-prices'` to `CATEGORY_LABEL`. Show `notes` in the health panel. |
| F8 | Medium | Test coverage | The e2e smoke test (`e2e/ui-smoke.mjs`) passes, but only against `web/sample/*`. The sample has diverged from the real contract (no Kalshi curve, `gpu_price`, `tensordock`, sources named `polymarket (Ornn index)`), which is why F1–F3 and F7 slipped through. CI runs neither the smoke test nor any check of `web/js`. | `node e2e/ui-smoke.mjs` → all ok. Sample-source histogram in evidence. | Regenerate `web/sample/*` from a real `collect --dry-run --json` snapshot. Add a smoke pass against `data/` and against `npm start` (including refresh). Add a node unit test that runs `sanitizeSnapshot` on the real `latest.json` and asserts optional fields survive. |
| F9 | Medium | Collector / store resilience | (a) `persist()` does `readJsonFile(history).catch(() => undefined)`. A corrupt `history.json` (for example a bad merge) **silently resets all history** to one run. (b) A run with one failed source replaces that hour's full run in history and drops that source from `latest.json`, because there is no carry-forward of the last good per-source data. (c) `npm run collect -- --only=X` (non-dry) overwrites `data/latest.json` with a single-source snapshot. | Wrote `{corrupt` to `history.json`, ran collect → `after corrupt: runs 1`, no warning. | (a) Log a warning and back up to `history.json.bak`, or fail. (b) Keep the previous source's rows when the source errors, marked stale. (c) Make `--only` imply `--dry-run` unless `--force`. |
| F10 | Low-Med | Data quality | RunPod community list price for H200 NVL is **$0.50/GPU-hr**, labelled on-demand. It is almost certainly a placeholder, but it is the H200 "min" in the KPI ($0.50–$6.46). RunPod list prices (1 row per SKU) are mixed with Vast offers (hundreds) in the same medians. | `gpu_prices` filter H200 on_demand → runpod 0.5. | Add per-model plausibility floors (for example H100/H200 ≥ $0.8). Drop RunPod rows without stock. Consider separate list-price and offer stats. |
| F11 | Low | Server | `POST /api/refresh` has no auth or CSRF protection, and the server binds to `0.0.0.0` by default. Any web page or LAN host can trigger collections, though the 60 s cooldown limits this. `Retry-After` for "busy" is a fixed 60 rather than the remaining time. | `curl -X POST` from any origin → 200. | Default `HOST=127.0.0.1`. Require `Content-Type: application/json` or a custom header, which forces a CORS preflight. |
| F12 | Low | Server caching | `GET /` returns `index.html` with `Cache-Control: public, max-age=300`, because `file.endsWith('.html')` is evaluated on the directory path. `/index.html` gets `no-cache`. JS modules are cached for 5 minutes, so a deploy can briefly mix old and new module versions. | `curl -sI localhost:8787/` | Run the `.html` check after resolving the directory to `index.html`. Use `no-cache` with ETag for JS too. |
| F13 | Low | Ticks / edge | `daysOut` uses `Math.round` and clamps to 0. On the last day or two of a month the front-month point lands on x=0, on top of the spot point. The tooltip header then reads "Now" for a market-implied point. | Code review: `normalize.ts:114`, `forward.js tenorHeader` | Use fractional days, or `Math.ceil`. Have `tenorHeader` check `kind`. |
| F14 | Low | UX | (a) The Price history card stretches to the forward card's height, leaving a large empty white area at 1440 px. (b) "1 providers". (c) A 429 from the server, or a 501/405 in hosted mode, logs an unavoidable browser "Failed to load resource" console error. (d) The curve legend says "Spot median", but the point is the *on-demand* median. (e) Freshness turns "stale" at 75 min, but GitHub cron is often 15–60 min late, so expect false stale banners. (f) The client auto-poll is 1 h after page load, not aligned to :17 + deploy time, which adds up to 1 h of extra lag. | `qa-server-1440.png` | `align-self:start` on the history card. Pluralize. Rename the legend entry to "On-demand median". Set the stale threshold to about 120 min. Align polling to `generated_at` + 65 min. |
| F15 | Low | CLI | `collect --only=bogus` prints a full stack trace instead of a one-line error. | `npm run collect:dry -- --only=bogus` | Catch in `main()` and print `err.message`. |

No findings in these areas:
- **XSS:** there is no `innerHTML` anywhere, all text goes through `textContent`, and `safeUrl` allows https only.
- **Path traversal:** blocked.
- **CSP:** the header and meta CSPs are compatible. The meta CSP is stricter (`style-src 'self'`), but the UI only sets styles through the CSSOM, so there were zero violations.
- **Unhandled rejections:** none found.
- **Ladder math:** PAVA and the interpolation were spot-checked by hand. H100 2.90/66% to 3.00/42% gives 2.9667, which matches.
- **Percentiles:** use linear interpolation (type 7), which is correct.

## Workflow review (`.github/workflows/collect-and-deploy.yml`)

Parsed OK with PyYAML; steps are in the expected order.

The workflow is correct:
- cron `17 * * * *`, `workflow_dispatch` and `push: main`;
- the data commit uses `[skip ci]`, and GITHUB_TOKEN pushes don't re-trigger workflows anyway, so there is no loop;
- `concurrency` is set with `cancel-in-progress: false`;
- permissions are `contents/pages/id-token: write`;
- `configure-pages@v5`, `upload-pages-artifact@v3`, `deploy-pages@v4` are current;
- `_site` assembly copies `web/.` plus `data/` into `_site/data/`, which matches the UI's `./data/` base.

Minor points:
- `git pull --rebase … || true` leaves a half-finished rebase on conflict. The push then fails and the deploy is skipped. Use `git rebase --abort`, or retry the pull plus push.
- The job runs the whole test suite every hour (fine, small).
- `environment: github-pages` restricts the job to allowed branches, so `workflow_dispatch` from another branch fails.

I simulated the Pages artifact by reproducing the assembly in `scratchpad/site` and serving it with `python3 -m http.server`:
- the page loaded the data;
- Refresh received a 501, fell back to "Hosted mode", re-read the files and showed a 60 s cooldown, which is graceful.

## Performance

`latest.json` is 198 KB (14 KB gzipped); `gpu_prices` is 128 KB of it, about 690 rows. With 4× CPU throttling, time to rendered KPIs was 883 ms. The longest task was 206 ms with real data, and 373 ms with the 3.9 MB / 30-day history. Toggling a filter took 88–127 ms. **Trimming `latest.json` is not needed.** Gzip is effective, and the "All offers" view uses the rows. Trimming `history.json` is needed (F4). The DOM has about 1,500 nodes. Seven ladder cards per month make up most of the forward card (F2e).

## Evidence

| Check | Command | Result |
|---|---|---|
| Unit tests | `npm test` | 61/61 pass |
| Module check | `npm run check` | 21 modules ok (collector/server only; web/js not covered) |
| Data validation | `npm run validate` | ok: sources=8 prices=693 summary=28 curve=98 markets=40; history runs=1 |
| UI smoke (sample data) | `node e2e/ui-smoke.mjs --out scratchpad/smoke` | all pass |
| Server UI 1440/375 | `node scratchpad/qa/ui.cjs` | 0 console errors and 0 CSP violations; 7 panels; H100 on-demand median $3.33 (in the 1–6 range); no horizontal overflow at 375 |
| Refresh (server) | `node scratchpad/qa/refresh.cjs` | client aborted at 20.2 s and flipped to hosted mode (F1); server finished in 27.5 s; a 2nd POST got 429 `Retry-After: 60`; reload + click → UI shows "Refresh in 0:58" with an announcement |
| Single-flight | 5 concurrent `curl -X POST /api/refresh` | 1×200 (18.3 s) and 4×429 immediately; one "collection started" log entry |
| Traversal / routing | `curl --path-as-is` of `/../package.json`, `%2e%2e`, `/data/../server/server.ts`, `..%2f`, `%00`, bad UTF-8, `/.git/config`, `*.tmp` | all 400/404; `/api/nope` 404; GET `/api/refresh` 405; DELETE 405; POST `/` 405; 20 KB URL → 431 |
| Headers | `curl -sI /` | CSP, nosniff, no-referrer, X-Frame-Options DENY, COOP present |
| Collector dry runs | `npm run collect:dry -- --only=<id>` | polymarket 1.5 s (32 curve pts through Dec 2028); kalshi 16.8 s; vast 10.0 s; runpod 0.6 s |
| Source failure | `scratchpad/qa/fail.ts` (polymarket URLs rewritten to `unreachable.invalid`; hang, throw-string and bad-shape adapters) | run ok=true and written; polymarket `error: timeout after 15s`; hang → timeout; string throw → error; NaN rows dropped |
| Hour dedupe | `collect --only=runpod` twice into a temp dir | 1 run in history |
| Corrupt history | write `{corrupt` then collect | history silently reset (F9a) |
| History growth | `scratchpad/qa/synth.ts` (30 d hourly) | 3,893,601 B raw, 490,172 B gzipped |
| Static Pages sim | `_site` assembly + `python3 -m http.server 8790` + `scratchpad/qa/static.cjs` | data loads; Refresh falls back to hosted mode; LA timezone shows "settles Dec 30" (F6) |
| Perf | `scratchpad/qa/perf.cjs` (4× CPU throttling) | see Performance section |

Screenshots (all in `/tmp/claude-0/s/100602723447/scratchpad/`):
- `qa-server-1440.png`, `qa-server-375.png`, `qa-server-375-top.png`, `qa-server-375-forward.png`
- `qa-server-refresh-cooldown.png`
- `qa-static-1440.png`, `qa-static-forward.png`, `qa-static-kpis.png`
- `qa-static-history-7d.png`, `qa-static-history-30d.png`

Note: the server refresh tests rewrote `data/latest.json` and `data/history.json` with a fresh real collection. It still validates: 8 sources, 1 history run. The servers have been stopped.
