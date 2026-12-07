# GPU Forward Desk: Design Spec

Status: v1, ready to implement
Stack: vanilla HTML, CSS, ES modules, hand-rolled SVG. No framework, no chart library.
Tokens: `docs/design/tokens.css`. Import it before any component CSS. Every color, space, radius and font size below is referenced by token name. Do not hard-code hex values in components.

Audience: compute buyers and traders. They scan for three things: what H100/H200/B200/A100 cost right now, where the curve is going (spot against term), and what the market expects (prediction markets). Design priorities in order: **numbers first, honesty about data freshness, density without clutter.**

---

## 1. Page structure and layout grid

### 1.1 Grid

| Breakpoint | Width | Columns | Gutter | Page padding | Notes |
|---|---|---|---|---|---|
| `sm` (mobile) | 375–767 | 4 | 12px | 16px | Single column stack |
| `md` (tablet) | 768–1199 | 8 | 16px | 24px | Two-up where noted |
| `lg` (desktop) | ≥1200 | 12 | 24px | 32px | Container max 1440px, centered |

Implement with CSS Grid: `grid-template-columns: repeat(var(--cols), minmax(0, 1fr))`. Cards span columns per the table in §1.4. Vertical rhythm between rows: `--space-6` (lg/md), `--space-4` (sm).

### 1.2 Desktop wireframe (1440)

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ ▣ GPU Forward Desk   Updated 14:05 (12 min ago) [● Fresh]   Next auto 48m  [↻ Refresh] [◐] │ sticky header 56px
├──────────────────────────────────────────────────────────────────────────────────────┤
│ ⚠ banner slot (only when needed: "2 of 8 sources failed. Some prices may be missing.")  │
├─────────────────────┬─────────────────────┬─────────────────────┬────────────────────┤
│ H100 · on-demand    │ H200 · on-demand    │ B200 · on-demand    │ A100 · on-demand   │ KPI row
│ $2.49 /GPU-hr       │ $3.35 /GPU-hr       │ $5.10 /GPU-hr       │ $1.29 /GPU-hr      │ 4 × span 3
│ ▲ $0.06 (+2.5%) 24h │ ▼ $0.04 (−1.2%) 24h │ — no 24h data       │ ▲ $0.01 (+0.8%)    │
│ ╱╲_╱‾ 7d sparkline  │ ‾╲_╱╲               │ _╱‾‾                │ ‾‾╲_               │
│ 37 offers · 9 prov. │ 12 offers · 5 prov. │ 4 offers · 2 prov.  │ 52 offers · 11 pr. │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ GPU [H100✓][H200✓][B200✓][A100✓][L40S][RTX 4090][+2]  Contract (All|Spot|On-dem|Intr|Term)  Range (24h|7d|30d|90d) │ filter row
├──────────────────────────────────────────┬───────────────────────────────────────────┤
│ Forward curve            [Chart|Table]   │ Price history: median   [Chart|Table]     │ span 6 + 6
│ ●H100 ●H200 ●B200 ●A100  (legend)        │ ●H100 ●H200 ●B200 ●A100                   │
│ $6 ┤                          ●── B200 $5.9│ $6 ┤                                       │
│ $4 ┤        ●────●────●───●── H200 $3.6  │ $4 ┤ ~~~~~~~~~~~~~~~~~~~~~~~~ H200       │
│ $2 ┤ ●────●────●────●────●─── H100 $2.3  │ $2 ┤ ~~~~~~~~~~~~~~~~~~~~~~~~ H100       │
│    spot  1w   1m   3m   6m   1y          │    Nov 8   Nov 15   Nov 22   Dec 1        │
│ Tenors evenly spaced, not to time scale  │                                           │
├──────────────────────────────────────────┴───────────────────────────────────────────┤
│ Prices      (Distribution | All offers)                    Search provider [______]  │ span 12
│ GPU   Contract   Min    P25   Median  P75   Max    n  Prov.  Spread                  │
│ ●H100 on-demand  $1.65  $2.10 $2.49  $2.85  $3.20  37   9   ├──▬▬▬|▬▬──┤             │
│ ●H100 spot       …                                                                  │
├──────────────────────────────────────────────────────┬───────────────────────────────┤
│ Prediction markets  [All|Polymarket|Kalshi] Sort: Vol│ Source health   7/8 OK        │ span 8 + 4
│ ┌────────────────────────┐ ┌────────────────────────┐│ ✓ Vast.ai      ok   412ms 812 │
│ │[Polymarket] Chips      │ │[Kalshi] Compute        ││ ✓ RunPod       ok   230ms 140 │
│ │Will NVDA close above…  │ │H100 rental price > $2… ││ ✕ Lambda       error  —    0  │
│ │Yes        63%  ▲4 pts  │ │Yes        28%  ▼2 pts  ││   └ HTTP 503 Service Unav…    │
│ │███████████░░░░░░░      │ │█████░░░░░░░░░░░░░      ││ – Kalshi       skipped        │
│ │Bid 62¢ Ask 64¢ $1.2M vol│ │Bid 27¢ Ask 30¢ $84K vol││                               │
│ │╱╲_╱‾ 30d  Closes Mar 31│ │…                       ││                               │
│ │Open on Polymarket ↗    │ │Open on Kalshi ↗        ││                               │
│ └────────────────────────┘ └────────────────────────┘│                               │
├──────────────────────────────────────────────────────┴───────────────────────────────┤
│ footer: Data: 8 sources · generated 2026-12-07 14:05 UTC · Prices are listed asks, not fills │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### 1.3 Mobile wireframe (375)

```
┌───────────────────────────────┐
│ GPU Forward Desk     [↻] [◐]  │ sticky 56px. Refresh collapses to icon button
│ 14:05 · 12m ago  [● Fresh]    │ second line, 12px
├───────────────────────────────┤
│ ⚠ banner (if any)             │
├───────────────┬───────────────┤
│ H100 on-dem.  │ H200 on-dem.  │ KPI 2×2, sparkline hidden <400px
│ $2.49         │ $3.35         │
│ ▲ +2.5% 24h   │ ▼ −1.2% 24h   │
├───────────────┼───────────────┤
│ B200          │ A100          │
│ $5.10         │ $1.29         │
│ — no 24h data │ ▲ +0.8% 24h   │
├───────────────┴───────────────┤
│ [H100✓][H200✓][B200✓][A1… →   │ chip row scrolls horizontally
│ [Contract: All ▾] [Range: 7d ▾]│ selects on mobile
├───────────────────────────────┤
│ Forward curve   [Chart|Table] │
│ ●H100 ●H200 ●B200 ●A100       │ legend wraps
│ (chart, plot height 200px)    │ end labels → legend only (no room)
├───────────────────────────────┤
│ Price history   [Chart|Table] │
├───────────────────────────────┤
│ Prices (Distribution|Offers)  │ table scrolls horizontally inside card,
│ ●H100 on-dem $2.49 … →        │ first column sticky
├───────────────────────────────┤
│ Prediction markets            │
│ [card]                        │ 1 per row; show 4, then "Show 6 more"
│ [card]                        │
├───────────────────────────────┤
│ Source health  7/8 OK  [▾]    │ collapsed by default unless any error
└───────────────────────────────┘
```

### 1.4 Spans and order

| Section | lg span | md span | sm order |
|---|---|---|---|
| Header | full | full | 1 |
| Banner | 12 | 8 | 2 |
| KPI tiles | 4 × 3 | 4 × 2 (one row) | 3 (2×2) |
| Filter row | 12 | 8 | 4 |
| Forward curve | 6 | 8 | 5 |
| Price history | 6 | 8 | 6 |
| Prices table | 12 | 8 | 7 |
| Prediction markets | 8 (cards 2-up) | 8 (cards 2-up) | 8 (1-up) |
| Source health | 4 | 8 | 9 |

DOM order is identical at every breakpoint: header, banner, KPIs, filters, forward curve, history, prices table, markets, health. At `lg`, grid placement puts markets (span 8) and health (span 4) side by side in the last row. Do not use `order` to reshuffle, so that keyboard and screen-reader order always match the visual order.

---

## 2. Design tokens (summary; full values live in `tokens.css`)

### 2.1 Theme mechanism

- Dark is the default (`:root`).
- Theme toggle stamps `<html data-theme="dark|light">` and stores the choice in `localStorage['gfd-theme']`.
- First load: an inline `<script>` in `<head>`, before CSS paints, reads localStorage. If it is empty, the script uses `matchMedia('(prefers-color-scheme: light)')`. If neither applies, it stamps dark. It also listens for OS changes while the user has not picked a theme.
- No-JS fallback: `@media (prefers-color-scheme: light) :root:not([data-theme])` in tokens.css.
- Charts read colors through CSS variables (`stroke="var(--gpu-h100)"` or a class). A theme switch therefore needs no re-render, except for canvas-free SVG text measurements, which do not change.

### 2.2 Color tokens and validated contrast

| Token | Dark | Ratio (on surface-1) | Light | Ratio | Use |
|---|---|---|---|---|---|
| `--bg` | `#0b0b0b` | | `#f9f9f9` | | Page plane |
| `--surface-1` | `#191919` | | `#ffffff` | | Cards, chart surface |
| `--surface-2` | `#242424` | | `#f1f1f1` | | Hover row, inputs, tooltip |
| `--surface-3` | `#2e2e2e` | | `#e7e7e7` | | Selected chip / pressed |
| `--text-primary` | `#efefef` | 15.29 | `#191919` | 17.58 | Values, titles |
| `--text-secondary` | `#9c9c9c` | 6.40 (4.95 on s3) | `#666666` | 5.74 (5.08 on s2) | Labels, axes, captions |
| `--link` | `#6aabf1` | 7.29 | `#1b64be` | 5.81 | Links out |
| `--accent` (button fill) | `#2370cd` | 3.58 vs surface, white text 4.92 | `#2370cd` | 4.92, white text 4.92 | Primary button |
| `--focus-ring` | `#84b9f3` | 8.55 | `#1b64be` | 5.52 on bg | 2px outline |
| `--border-strong` | `#6b6b6b` | 3.30 | `#8f8f8f` | 3.23 | Input/chip outline (UI ≥3:1) |
| `--grid` | `#303030` | | `#e7e7e7` | | Gridlines (non-essential) |
| `--axis` | `#474747` | | `#c2c2c2` | | Baseline |
| `--status-good-text` | `#53c556` | 7.94 | `#006c10` | 6.66 | "OK", "Fresh" |
| `--status-warning-text` | `#fbb315` | 9.68 | `#8a5a00` | 5.93 | "Stale", slow |
| `--status-critical-text` | `#f07a7a` | 6.51 | `#c02829` | 5.87 | Errors |
| `--status-good/warning/critical` (graphic) | `#0aac23` / `#fbb315` / `#dc3c3d` | 5.81 / 9.68 / 3.98 | same | 3.03 / 1.82 / 4.41 | Status dots/icons. Always paired with a label |

All text pairs pass AA 4.5:1. UI component boundaries pass 3:1. Gridlines are intentionally recessive, because they carry no required information.

### 2.3 GPU series colors (one map, every chart)

Color follows the **entity**, never its rank. Filtering never repaints survivors. The map is a constant in `js/gpu-colors.js`:

| GPU model | Slot | Token | Dark | Light |
|---|---|---|---|---|
| H100 | 1 blue | `--gpu-h100` | `#338ced` | `#257de0` |
| H200 | 2 orange | `--gpu-h200` | `#e76624` | `#f47230` |
| B200 | 3 aqua | `--gpu-b200` | `#00a888` | `#00b894` |
| A100 | 4 yellow | `--gpu-a100` | `#d28e05` | `#f2a600` |
| L40S | 5 magenta | `--gpu-l40s` | `#e24d8b` | `#ee7fac` |
| RTX 4090 | 6 green | `--gpu-rtx4090` | `#0aac23` | `#008a17` |
| GB200 (or next model added) | 7 violet | `--gpu-gb200` | `#9887ef` | `#6a4ce2` |
| any other | gray | `--gpu-other` | `#8a8a8a` | `#8f8f8f` |

- Slot 8 (red) is deliberately unassigned, because it reads as the "critical" status color.
- New models get an explicit mapping in code. They are never auto-cycled.
- Normalize model strings before lookup: uppercase, strip spaces and "NVIDIA", map `H100 SXM`/`H100 PCIe`/`H100 NVL` → H100 (variant shown in tables only).
- Validator results (adjacent pairs, as used by lines): light passes, with worst CVD ΔE 11.8 and worst normal ΔE 20.5. Dark passes, with worst CVD ΔE 10.1 and normal ΔE 21.1. **Light-mode slots 2–5 are below 3:1 on white**, so the relief rule applies. Line charts must ship direct end labels (lg/md) and a legend, and every chart has a Table view.
- **Series cap:** line charts show at most 6 series at once. The default selection is H100/H200/B200/A100. If the user selects a 7th, the oldest non-default selection is deselected and a toast says "Showing up to 6 GPU models."
- **Text never wears series color.** Names and values use `--text-primary`/`--text-secondary`. Identity comes from a 8px dot (legend, table) or a 12×2px line key (tooltip, line legend) beside the text.

### 2.4 Type scale

Font: `--font-sans` (system UI) everywhere, including numbers. `tabular-nums` applies only in tables, axis ticks, tooltips and the header timestamp. KPI values use proportional figures.

| Role | Size token | Weight | Line height |
|---|---|---|---|
| Page title | `--fs-20` (16 on sm) | 600 | 1.2 |
| Card title (h2) | `--fs-16` | 600 | 1.2 |
| KPI value | `--fs-32` lg / `--fs-28` md, sm | 600 | 1.1 |
| Market probability | `--fs-28` | 600 | 1.1 |
| Body, controls, buttons | `--fs-14` | 400/500 | 1.45 |
| Table body, tooltip rows | `--fs-13` | 400 | 1.4 |
| Axis ticks, captions, badges | `--fs-12` (11 on sm) | 400/500 | 1.3 |

Units: price unit "/GPU-hr" in `--fs-12` secondary, after the value.

### 2.5 Spacing, radii, elevation

- Spacing is 4px based: `--space-1` 4, `-2` 8, `-3` 12, `-4` 16, `-5` 20, `-6` 24, `-8` 32, `-10` 40, `-12` 48, `-16` 64.
- Card padding: `--space-5` lg/md, `--space-4` sm. Card header to body gap: `--space-4`.
- Radii: `--radius-sm` 4 (chips, badges, bar ends), `--radius-md` 6 (buttons, inputs, tooltip), `--radius-lg` 10 (cards), `--radius-pill`.
- Cards are flat: `--surface-1` with a 1px `--border` hairline and no shadow. Only the tooltip, popovers and toasts get a shadow.

---

## 3. Component inventory

Each component lists its anatomy, its states, and its copy. Every component has the states **loading (first load)**, **refetching**, **empty** and **error** unless noted. The global rules:

- **First load:** static skeleton blocks in `--surface-2` at the final size, so there is no layout shift. A 1.2s opacity pulse is disabled under reduced motion.
- **Refetch:** keep the previous render at `opacity: .6`, add `aria-busy="true"` on the card, and show no skeleton. Swap in place when data arrives.
- **Empty:** centered within the card's normal body height, with a 14px secondary text line and an optional action.
- **Error:** an inline message inside the card with a "Retry" text button. Cached data stays visible if available.

### 3.1 Header (`<header role="banner">`, sticky, `--header-h`)

Anatomy, left to right: product name (h1) · last-updated · freshness badge · next auto-refresh (lg only) · Refresh button · theme toggle.

**Last updated:** `Updated 14:05 (12 min ago)`. The time is local, from `generated_at`. The relative part re-renders every 60s. The `<time datetime>` attribute holds the ISO value, and the `title` shows the UTC string `2026-12-07 14:05 UTC`.

**Freshness badge.** A pill with `--radius-pill`, a 1px border in status color, a status dot plus a label in `--status-*-text`, and an `--fs-12` medium label. Never color alone.

| State | Rule (age = now − generated_at) | Label | Icon | Token |
|---|---|---|---|---|
| Fresh | age < 75 min and all marketplace sources ok | Fresh | ● | good |
| Partial | age < 75 min and ≥1 source `error` | Partial | ◐ | warning |
| Stale | 75 min ≤ age < 3 h | Stale | ◷ | warning |
| Outdated | age ≥ 3 h | Outdated | ⚠ | critical |
| Unknown | no data loaded | No data | – | neutral |

Badge `aria-label`: "Data freshness: Partial. 2 of 8 sources failed." Clicking the badge scrolls to and focuses the Source health card.

**Refresh button.** A secondary button (outline `--border-strong`, text `--text-primary`, 36px tall on lg, 44px on sm, icon ↻ plus label; icon-only on sm with `aria-label="Refresh data"`).

| State | Visual | Label | Behavior |
|---|---|---|---|
| Idle | outline | Refresh | Click → loading |
| Loading | spinner replaces icon (rotation off with reduced motion → "…") | Refreshing… | `aria-disabled="true"`, `aria-busy`. Clicks ignored |
| Success | returns to cooldown | | Polite live region: "Data updated at 14:05. 8 of 8 sources OK." |
| Cooldown (60s after any successful fetch) | muted text, still focusable | Refresh in 0:45 | `aria-disabled="true"`. Tooltip: "Refreshed just now. Available again in 45 seconds." |
| Error | outline; banner shows | Retry | Live region (assertive): "Refresh failed. Showing data from 14:05." No cooldown on error. Exponential backoff for auto-retry only |

Use `aria-disabled`, not `disabled`, so the button stays focusable and its explanation is reachable.

**Theme toggle.** An icon button: ◐, 36/44px. `aria-label="Switch to light theme"` / "Switch to dark theme", plus `aria-pressed` reflecting light. Persisted.

**Next auto-refresh** (lg only, secondary text): "Auto-refresh in 48 min".

### 3.2 Banner (global, below header)

The banner is used only for page-level problems and stacks at most 2. It has a `--status-*-wash` background, a 4px left rule in status color, an icon, text, an action, and a dismiss button (×, `aria-label="Dismiss"`). It sits in a `role="status"` container. Copy is in §6.

### 3.3 KPI tile (×4: H100, H200, B200, A100)

Anatomy (stat-tile contract):
```
● H100 · on-demand median            ← 8px series dot + label, fs-12 secondary, sentence case
$2.49 /GPU-hr                        ← value fs-32 600 primary; unit fs-12 secondary
▲ $0.06 (+2.5%) vs 24h ago           ← delta fs-13, text-primary, glyph ▲/▼/–
[7-day sparkline, 100% × 32px]       ← --text-secondary stroke 1.5px; last point 6px dot in series color
37 offers · 9 providers · $1.65–$3.20 ← fs-12 secondary
```

- **Contract for KPIs:** `on_demand`. If there is no on_demand summary for that model, fall back to `spot`, then `interruptible`, and the label shows which one is used ("H100 · spot median"). Never mix contracts in one tile.
- **Delta:** compare against the history point for the same `gpu_model` and `contract` whose ts is closest to now−24h (±90 min tolerance). Format `▲ $0.06 (+2.5%)`. **Delta color stays neutral (`--text-primary`).** A price rise is good for sellers and bad for buyers, so direction is carried by the glyph and the sign, not by red or green. Flat (|Δ| < 0.5%): `– flat vs 24h ago`. Missing: `– no 24h data` in secondary.
- **Sparkline:** 7 days of hourly `median`, y-domain = that series' own min..max (padded 10%), no axes. It is a trend glyph, not a measurement. `aria-hidden="true"`. The tile's accessible text covers it.
- The tile is a `<section aria-labelledby>`, not a button. On hover it shows a native `title` with the exact median, n, and timestamp. Activating it does nothing in v1.
- States: loading (skeleton value bar 96×28), empty ("No H100 quotes this hour", value "—"), stale (value shown, with the label suffix "· as of 11:00" in warning text if the model's data is older than the latest run).

### 3.4 Filter row

A single row placed above the charts. It scopes everything below it (charts, tables, and the markets list via GPU tags when present). KPI tiles sit above the row and are not filtered.

| Control | Element | Default | Scopes |
|---|---|---|---|
| GPU models | toggle chips (`<button aria-pressed>`), each with series dot. Models with data only; extra models behind "+N more" popover | H100, H200, B200, A100 | Forward curve, history, prices table |
| Contract | segmented control (radio group) lg/md; `<select>` sm. All · Spot · On-demand · Interruptible · Term | All (table); the history chart uses the first non-"All" choice, or on-demand when All | History, prices table. The forward curve ignores it (tenor already encodes term) and shows the caption "Contract filter does not apply to the curve" when it is not All |
| Range | segmented: 24h · 7d · 30d · 90d | 7d | History chart and market sparklines |
| Reset | text button, only visible when not default | | All |

- Chip: 32px tall (44px hit on coarse pointers), `--radius-pill`, 1px `--border-strong`. Selected: `--surface-3` background, ✓ glyph, and `aria-pressed="true"`.
- Filters persist in the URL query (`?gpu=H100,H200&contract=spot&range=30d`) so views are shareable.
- At least one GPU must stay selected. Deselecting the last one is a no-op that shows the hint "Select at least one GPU."

### 3.5 Chart card (shared container)

```
<section class="card" aria-labelledby="fc-title">
  <header>  h2 title · subtitle (fs-12 secondary) · [Chart | Table] segmented toggle  </header>
  <figure>
    legend (above plot, left-aligned, wraps)
    <svg role="img" aria-labelledby="fc-title fc-desc"> <title/> <desc id="fc-desc"/> … </svg>
    <figcaption> source / note line, fs-12 secondary </figcaption>
  </figure>
  <div hidden> table view </div>
</section>
```

- The card height includes the x-axis band, so there is never an inner vertical scroll.
- The **Table view** toggle shows an accessible `<table>` with the same numbers. This is required for every chart, and it is the relief for low-contrast light-mode series.
- Legend item: `<button aria-pressed>` with a 12×2px line key (line charts) or an 8px square (bars), plus a name in `--text-primary`. Click isolates or un-isolates that series (other series drop to 15% opacity). Shift+click toggles visibility. Legend state is local to the chart and does not change global filters.

### 3.6 Forward curve chart

Purpose: compare the term structure per GPU model.

- **X:** ordinal tenors `spot, 1w, 1m, 3m, 6m, 1y`, evenly spaced (band/point scale, half-band padding at edges). The caption reads "Tenors evenly spaced, not to time scale." Tick labels: `Spot · 1W · 1M · 3M · 6M · 1Y`, fs-12 secondary, centered under each point. No x gridlines.
- **Y:** $/GPU-hr. The domain is [min−10%, max+10%] of visible series, then snapped to nice ticks (step from {0.10, 0.25, 0.5, 1, 2, 5}), with 4–6 ticks. Zero is not forced (line chart), but the lowest tick is always labeled. Ticks are `$2.00`, or `$2` when every tick is an integer. Horizontal gridlines are 1px solid `--grid`. The baseline (bottom) is 1px `--axis`. Tick labels sit left, right-aligned, and tabular.
- **Marks:** 2px line per model (`stroke-linejoin/cap: round`), plus an 8px marker at every tenor point with a 2px `--surface-1` ring (`stroke=var(--surface-1)`, `paint-order: stroke`). There are few points, so markers aid reading. **Missing tenor:** break the line (separate path segments) and never interpolate. A lone point renders as a marker only.
- **Direct labels** (lg/md, ≤4 visible series): at the right end, `H200 $3.60` in fs-12 `--text-primary`, 8px right of the last point. On collision (labels < 14px apart vertically), draw a 1px `--text-secondary` leader to a de-collided label column instead of nudging. If there are more than 4 series, or on sm, drop direct labels and rely on the legend plus tooltip.
- **Hover/focus:** a vertical crosshair (1px `--crosshair`) snaps to the nearest tenor. The tooltip lists every visible model at that tenor, sorted by price descending: line key · **$3.60** (fs-13 600 primary) · H200 (secondary) · source (fs-11 secondary). Header: `1M tenor`. Hovered markers grow to r=5.
- **Geometry:** plot height 260 (lg), 240 (md), 200 (sm). Margins: top 8, right 96 (labels; 16 on sm), bottom 28, left 48.
- **Desc text** (generated): "Forward curve for H100, H200, B200, A100. H100 from $2.31 spot to $2.05 at 1 year."
- **Empty:** "No forward quotes for the selected GPUs." Action: "Show all GPUs".
- **Table view columns:** GPU · Spot · 1W · 1M · 3M · 6M · 1Y (· Source in cell title).

### 3.7 Price history chart

Purpose: median $/GPU-hr over time per GPU model for one contract.

- **Data:** `history.points` filtered by selected GPUs and the effective contract, within the selected range.
- **X:** time. Ticks: 24h → every 4h (`14:00`), 7d → daily (`Dec 3`), 30d → weekly, 90d → bi-weekly (`Oct 12`). Local time. 5–7 ticks max. No x gridlines.
- **Y:** same rules as the forward curve. Never a second axis. `n` (sample count) goes in the tooltip, never on its own axis.
- **Marks:** 2px median line per model, with no point markers except an 8px end dot (ringed) at the latest point. **Gap rule:** consecutive points more than 2h apart break the line.
- **Range band (optional, on by default when exactly one series is isolated):** history carries `min` and `median` only. The band therefore spans **min to median**, filled with the series color at `--band-opacity` (10%) and no stroke. The subtitle reads "Shaded: lowest to median ask." Bands never show for more than one series at once, because overlapping washes muddy the chart. If the backend later adds `p75`, extend the band to min..p75 and update the subtitle.
- **Direct labels:** at the end dot, `H100 $2.49`, with the same collision rules as §3.6.
- **Hover/focus:** a crosshair snaps to the nearest hourly ts. Tooltip header `Dec 6, 14:00`. Rows (sorted by value): line key · **$2.49** · H100 · `n=37`. When the band is visible, add `low $1.65`.
- **Geometry:** the same as the forward curve, so the two cards align at lg.
- **Subtitle:** `Median ask · On-demand · Last 7 days`.
- **Empty:** "No history yet for this selection. History builds up hourly." If the range has fewer than 2 points: "Not enough history for this range. Try a shorter range or check back after the next hourly run."

### 3.8 Prices table (Distribution | All offers)

A segmented toggle in the card header switches views. Both views obey the GPU and contract filters. A search input filters provider names (debounced 150ms).

**Distribution view** (from `summary`):

| Column | Align | Format |
|---|---|---|
| GPU (dot + name) | left, sticky on sm | `H100` |
| Contract | left | `On-demand`, `Spot`, `Interruptible`, `Term` |
| Min · P25 · Median · P75 · Max | right, tabular | `$2.49` |
| Offers (n) | right | `37` |
| Providers | right | `9`. Title lists names |
| Spread | figure, 160px (lg), hidden on sm | strip plot, below |

**Spread strip (per row, shared x-scale across all visible rows).** The scale is honest across models. Its axis labels show only in the column header (`$0 … $8`).
- min..max: 1px `--text-secondary` hairline, with 1px × 8px end ticks.
- p25..p75: 8px tall bar, series color, `--radius-sm`. The 2px surface gap is not needed because it is a single mark.
- median: 2px × 14px tick in `--text-primary`, with a 1px surface ring.
- The row hover tooltip on the strip shows the five numbers. The table already shows them, so the tooltip is a convenience only.

**All offers view** (from `gpu_prices`): Provider · GPU · GPUs/node (`gpu_count`) · $/GPU-hr · Contract · Term (`30 d`, or `—`) · Start (date or `Now`) · Region · Link (`View ↗`).

**Table behavior:**
- Sort: header `<button>` inside `<th>`, and `aria-sort` on the active `<th>`. Indicator ▲/▼ appears beside the label. A second click reverses the order. Default sort: Distribution by GPU (fixed model order H100, H200, B200, A100, …) then contract; Offers by $/GPU-hr ascending. Nulls sort last.
- Row height 40px (lg), 44px (sm). Zebra off. Row hover `--hover-wash`. Header row is sticky inside the card scroll area.
- Long lists: Offers view shows 50 rows, then "Show 50 more (212 total)".
- Cheapest price per GPU/contract in the Offers view gets a "Lowest" text badge (neutral outline), not a color.
- sm: the table scrolls horizontally inside the card (`overflow-x: auto`, `tabindex="0"`, `role="region"`, `aria-label="Prices table, scrolls horizontally"`), with a sticky first column.
- Empty (filters): "No prices match these filters." Action: "Reset filters". Empty (search): "No providers match "{query}"."

### 3.9 Prediction-market card

```
┌─────────────────────────────────────────┐
│ [Polymarket]  Semiconductors   Closes in 114 d │ venue badge, category (fs-12 secondary), close
│ Will NVIDIA close above $200 on Mar 31?        │ title fs-14 500, 2-line clamp, full text in title attr
│ Yes                                    63%     │ outcome fs-13 secondary · prob fs-28 600
│ ██████████████████░░░░░░░░░░░                  │ meter 8px, radius-pill
│ ▲ 4 pts vs 7d ago                              │ fs-12 primary, neutral color
│ [30d sparkline, 100% × 28px, y fixed 0–100%]   │
│ Bid 62¢ · Ask 64¢ · $1.2M volume               │ fs-12 secondary, tabular
│ Open on Polymarket ↗                           │ link, fs-13
└─────────────────────────────────────────┘
```

- **Venue badge:** a neutral outline pill (`--border-strong`) with the text `Polymarket` or `Kalshi`. Venue is identity, but it is labeled text, so it does not use a series or status color.
- **Probability meter:** fill `--meter-fill` = probability, track `--meter-track` (the same blue ramp). It is one hue for every card, and the number carries the meaning. `role="meter" aria-valuemin=0 aria-valuemax=100 aria-valuenow=63 aria-label="Yes probability 63%"`.
- **Formatting:** `63%`. Values < 1% show `<1%`, and values > 99% show `>99%`. Bid/ask are probabilities shown as cents (`62¢`). If they are null, show `Bid — · Ask —`. Volume is compact: `$84K`, `$1.2M`. Close date: `Closes Mar 31, 2027` when more than 30 days away, otherwise `Closes in 6 d` / `Closes in 5 h`. Past close: badge "Closed", meter in `--text-secondary`, sorted last.
- **Sparkline:** from `history.markets` by `market_id`, over the global Range (min 7d for markets, since 24h is mostly flat). The y-domain is fixed at 0–100% so sparklines are comparable across cards. A 1.5px `--text-secondary` line, with an end dot in `--meter-fill`. A hairline at 50% is drawn in `--grid`. If there are fewer than 2 points: "Not enough history".
- **Change:** `▲ 4 pts vs 7d ago` (percentage points, never %). Neutral color.
- **Whole-card behavior:** the card is not a link. Only "Open on {Venue} ↗" is a link (`target="_blank" rel="noopener noreferrer"`, with `aria-label="Open '{title}' on Polymarket (opens in new tab)"`). This avoids nested interactive elements.
- **Panel controls:** venue filter (All · Polymarket · Kalshi) and sort (`Volume` default · `Closing soon` · `Biggest 7d move`). Panel header count: `Prediction markets · 12 open`.
- **Grid:** lg 2-up inside the span-8 card, md 2-up, sm 1-up. Show 6 cards, then "Show N more".
- **States:** loading (3 skeleton cards); empty: "No GPU-related markets are open right now."; source error: "Couldn't load Kalshi markets. Polymarket shown." (inline, warning); both failed: "Prediction markets are unavailable. Last good data from 11:00." with cached cards at 60% opacity, if any.

### 3.10 Source health card

Header: `Source health` plus summary `7 of 8 OK`, with the summary status dot colored by the worst status.

A list (a `<table>` for semantics) with one row per source:

| Column | Example | Notes |
|---|---|---|
| Status | `✓ OK` / `✕ Error` / `– Skipped` | icon + label in `--status-*-text`. Skipped uses `--text-secondary` |
| Source | `Vast.ai` + kind chip `Marketplace` / `Prediction` | |
| Latency | `412 ms` | `> 5,000 ms` adds a ◷ glyph in warning text with `title="Slow response"` |
| Records | `812` | `0` with ok status → warning glyph, title "Returned no records" |
| Fetched | `12 min ago` | `<time>` with an absolute title |

- An error row expands a second line in `--status-critical-text` fs-12 with the error string, truncated to 120 chars, with a "Show details" disclosure (`<details>`) for the full text. Error text is untrusted, so render it with `textContent`.
- Sort: errors first, then by name.
- sm: the card is collapsed (`<details>`) unless any source has an error. In that case it is open.

### 3.11 Toasts and live regions

- One polite live region (`#live-status`, visually hidden) carries refresh results and filter result counts ("Showing 4 GPU models, 23 offers").
- One assertive region carries only errors from user-initiated actions.
- Visual toasts appear bottom-right (bottom-center on sm), auto-dismiss after 4s, pause on hover or focus, and never hold the only copy of information.

---

## 4. Chart rendering spec (shared by all SVG charts)

| Element | Spec |
|---|---|
| Line | 2px, round join/cap, `fill:none`, `stroke: var(--gpu-*)` |
| Marker / end dot | r=4 (8px), fill series color, 2px `--surface-1` ring |
| Band | series color at `fill-opacity: var(--band-opacity)`, no stroke |
| Gridlines | horizontal only, 1px solid `--grid`. Never dashed |
| Baseline/axis | 1px solid `--axis`, bottom only. No left axis line |
| Tick labels | fs-12 (fs-11 sm), `--text-secondary`, tabular-nums |
| Axis title | none. The unit goes in the card subtitle ("$/GPU-hr") |
| Crosshair | 1px solid `--crosshair`, full plot height |
| Tooltip | HTML `<div role="tooltip">` (not SVG text), `--surface-2`, 1px `--border`, `--radius-md`, `--shadow-tooltip`, padding 8/12, fs-13, max-width 260. Flip side to stay inside the card. Values lead (600, primary), names follow (secondary), with 12×2px line keys |
| Hit targets | crosshair charts: the whole plot rect is the hit area. Sparklines: none (decorative) |
| Number format | `Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2})`. Compact volume `notation:'compact'` |
| Strings from data | inserted with `textContent` / `createTextNode` only |

**Rendering approach.**
- Each chart is a module `render(container, data, opts)` that builds the SVG at the container's actual pixel width (`ResizeObserver`, debounced via `requestAnimationFrame`). It does not use viewBox scaling, so 2px lines stay 2px and text never scales.
- Colors are always `var(--…)` references, so a theme toggle needs no re-render.
- Under `prefers-reduced-motion`, nothing animates. Otherwise, animate only opacity (120ms). Never animate line paths.

**Forced colors / print.** Under `@media (forced-colors: active)`, lines use `CanvasText` and series are identified by direct labels plus the table view. In `@media print`, show the table views and hide the controls.

---

## 5. Interaction rules

### 5.1 Data loading and refresh

1. **Initial load:** fetch `latest.json` and `history.json` in parallel. Render the KPIs and curve as soon as `latest` resolves. History-dependent parts (deltas, history chart, sparklines) show skeletons until `history` resolves.
2. **Manual refresh:** re-fetch both files with a cache-buster (`?t=${Date.now()}`) and `cache: 'no-store'`. Timeout after 20s. If a backend trigger endpoint exists later (`POST /api/refresh`), call it first. That is out of scope for v1.
3. **Cooldown:** 60s after any successful fetch (manual or auto). The button label counts down each second. The countdown is not announced: the live region stays silent while it runs.
4. **Auto-refresh:** every 60 min, measured from the last successful fetch. Pause while `document.hidden`. On `visibilitychange` → visible, refresh immediately if the last fetch was more than 60 min ago. On failure, retry at 1, 5, then 15 min, then fall back to the hourly cadence.
5. **Refetch keeps the frame:** the old render stays at 60% opacity, with no skeletons, no layout jump, and no scroll reset. Filter, sort, legend and table-view state all persist.
6. **Unchanged data:** if `generated_at` has not changed, announce "Already up to date (data from 14:05)." Do not re-render.

### 5.2 Keyboard

| Context | Keys |
|---|---|
| Global | Tab order follows the DOM. A skip link "Skip to dashboard" is the first focusable element. `r` triggers Refresh when focus is not in an input (shown in the button title "Refresh (R)") |
| Chips / legend items / segmented controls | Tab to the group. Segmented controls are radio groups (arrows move, Space/Enter selects). Chips are individual toggle buttons |
| Chart plot (`tabindex="0"`, focus ring on the plot rect) | ←/→ move the crosshair by one x-position. Home/End go to the first/last. The tooltip shows while focused. Esc hides the tooltip. Each move updates a visually hidden live text: "1M tenor: H100 $2.20, H200 $3.40…" |
| Table headers | Enter/Space sort |
| Tooltip | Never focusable and never contains links |

### 5.3 Pointer and touch

- Hover reveals the tooltip immediately (no delay), and it hides 100ms after leave.
- Touch: tapping the plot pins the crosshair at that x. Tap outside, or tap the same spot, to clear. Horizontal drag scrubs. Vertical scroll is not hijacked (`touch-action: pan-y`).
- Minimum hit size is 24×24 on fine pointers and 44×44 on coarse pointers (`@media (pointer: coarse)`).

### 5.4 Responsive specifics

- **≤ 767:** KPI sparklines hide below 400px, forward/history plot height is 200, direct end labels drop, chips scroll horizontally (with a fade mask on the right edge), selects replace the segmented contract/range controls, the Refresh label becomes an icon, and the next-auto text hides.
- **768–1199:** charts stack full width (span 8), and the KPI row stays 4-up with value fs-28.
- **≥ 1200:** as in the desktop wireframe.
- Test widths: 375, 414, 768, 1024, 1280, 1440. There must be no horizontal page scroll at 375 (only inside the table region).

---

## 6. UX copy

Tone: terse, factual, trader-facing. Sentence case. No exclamation marks. Name the source and time when something is wrong.

| Location | Copy |
|---|---|
| Page title / `<title>` | GPU Forward Desk · `<title>` updates to `GPU Forward Desk · H100 $2.49` |
| Last updated | `Updated 14:05 (12 min ago)` · never loaded: `Not updated yet` |
| Refresh | `Refresh` · `Refreshing…` · `Refresh in 0:45` · `Retry` |
| Refresh cooldown tooltip | `Refreshed just now. Available again in 45 seconds.` |
| Refresh success (live) | `Data updated at 14:05. 8 of 8 sources OK.` |
| No change | `Already up to date (data from 14:05).` |
| Theme | `Switch to light theme` / `Switch to dark theme` |
| Freshness | `Fresh` · `Partial` · `Stale` · `Outdated` · `No data` |
| Banner: partial | `2 of 8 sources failed (Lambda, Kalshi). Some prices may be missing.` [View sources] |
| Banner: stale | `Data is 3 h old. The hourly update may have failed.` [Refresh] |
| Banner: refresh failed, cache shown | `Couldn't refresh. Showing data from 14:05.` [Retry] |
| Full-page error (no data at all) | Title `Couldn't load prices` · body `The data file didn't load. Check your connection or try again in a minute.` · [Try again] · detail line `Error: HTTP 503` (secondary) |
| Malformed JSON | `The latest data file is unreadable. Showing the last good data from 13:05.` |
| KPI empty | `No H100 quotes this hour` |
| KPI delta missing | `– no 24h data` |
| Forward curve empty | `No forward quotes for the selected GPUs.` [Show all GPUs] |
| Curve contract note | `Contract filter does not apply to the curve.` |
| History empty | `No history yet for this selection. History builds up hourly.` |
| History too short | `Not enough history for this range. Try a shorter range.` |
| Table empty (filters) | `No prices match these filters.` [Reset filters] |
| Table empty (search) | `No providers match "lamb".` |
| Markets empty | `No GPU-related markets are open right now.` |
| Markets partial | `Couldn't load Kalshi markets. Polymarket shown.` |
| Market link | `Open on Polymarket ↗` |
| Health all OK | `All 8 sources OK` |
| Health error detail | `Show details` / `Hide details` |
| GPU limit | `Showing up to 6 GPU models.` |
| Last chip | `Select at least one GPU.` |
| Footer disclaimer | `Prices are listed asks from public marketplaces, not executed trades. Prediction-market odds are not financial advice.` |

---

## 7. Accessibility checklist (WCAG 2.1 AA)

**Structure**
- [ ] `lang="en"`. Landmarks: `header`, `main`, `footer`. Each card is a `<section aria-labelledby>` with an `<h2>`. There is exactly one `<h1>`.
- [ ] Skip link to `<main>`.
- [ ] The heading order is logical (h1 → h2 per card → h3 for market titles).

**Color and contrast**
- [ ] All text ≥ 4.5:1 (token table §2.2). Large KPI values exceed 7:1.
- [ ] UI boundaries (inputs, chips, buttons, focus ring) ≥ 3:1.
- [ ] No information is carried by color alone. Status uses icon + label, series use legend + direct labels + table view, and deltas use glyph + sign.
- [ ] Light-mode series slots 2–5 (< 3:1) are relieved by direct labels and the Table view.
- [ ] Series colors are never used for text.

**Keyboard**
- [ ] Every control is reachable and operable by keyboard. Focus is always visible (2px `--focus-ring`, 2px offset, never removed).
- [ ] Charts are focusable with arrow-key navigation (§5.2), and the tooltip appears on focus.
- [ ] There is no keyboard trap. Esc closes popovers and returns focus to the trigger.
- [ ] `aria-disabled` buttons remain focusable and explain why.

**Screen readers**
- [ ] Each chart SVG has `role="img"`, `<title>`, and a generated `<desc>` summary, and a Table view with a `<caption>`.
- [ ] Sortable headers use `aria-sort`. Toggles use `aria-pressed`. Segmented controls are `role="radiogroup"`.
- [ ] The probability meter uses `role="meter"` with values.
- [ ] Live regions announce refresh results, errors, and filter counts. They do not announce countdown ticks.
- [ ] External links state "(opens in new tab)" in their accessible name.
- [ ] Times use `<time datetime>`.
- [ ] Decorative sparklines are `aria-hidden`, and their information is in text.

**Motion, zoom, input**
- [ ] `prefers-reduced-motion` disables the spinner rotation, the skeleton pulse, and all transitions.
- [ ] The layout works at 200% zoom and at 320px CSS width (reflow), with no loss of content.
- [ ] Touch targets are ≥ 44px on coarse pointers, and ≥ 24px otherwise.
- [ ] `forced-colors: active` was checked: focus ring, chart lines and status icons stay visible.

**Content safety**
- [ ] Every string from JSON (titles, provider names, error messages, URLs) goes through `textContent`. URLs are validated to `https:` before being set as `href`.

---

## 8. Implementation notes for the dev

- Suggested modules: `js/main.js` (boot, fetch, refresh scheduler), `js/state.js` (filters ↔ URL), `js/format.js` (currency, compact, relative time), `js/gpu-colors.js` (model normalization + token map), `js/charts/{line.js, sparkline.js, strip.js, axis.js, tooltip.js}`, and `js/panels/{kpis,forward,history,prices,markets,health}.js`.
- Shared chart utilities: `niceTicks(min,max,count)`, `scaleLinear`, `scalePoint`, `bisectNearest`, and a `tooltip` singleton positioned with `getBoundingClientRect` relative to the card.
- One render per state change: `state → render all panels`. Panels diff cheaply by replacing their own subtree.
- Validate the palette again if any series hex changes: `node <dataviz-skill>/scripts/validate_palette.js "<hexes>" --mode dark` and `--mode light`.
