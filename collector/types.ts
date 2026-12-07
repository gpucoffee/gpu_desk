// Single source of truth for the data contract between collector, server and web UI.
// Node >= 22.18 strips these types natively; only erasable TS syntax is allowed
// (no enums, no namespaces, no parameter properties).

export type SourceKind = 'marketplace' | 'prediction';
export type SourceStatus = 'ok' | 'error' | 'skipped';
export type Contract = 'spot' | 'on_demand' | 'interruptible' | 'term';
export type CurveKind = 'spot' | 'market_implied' | 'term_quote' | 'index';
/** Who produced a curve point. 'marketplace' = the spot median computed from gpu_prices. */
export type CurveVenue = 'polymarket' | 'kalshi' | 'silicondata' | 'sfcompute' | 'marketplace';

export interface GpuPrice {
  provider: string;            // e.g. 'vast.ai'
  gpu_model: string;           // normalized: 'H100' | 'H200' | 'B200' | 'A100' | 'L40S' | 'RTX 4090' | ...
  gpu_variant?: string;        // raw name from source, e.g. 'H100 SXM5 80GB'
  gpu_count: number;
  price_per_gpu_hour: number;  // USD
  contract: Contract;
  term_days?: number;          // for term contracts
  start?: string;              // ISO date, for forward-starting terms
  region?: string;
  url?: string;
}

export interface PriceSummary {
  gpu_model: string;
  contract: Contract;
  min: number; p25: number; median: number; p75: number; max: number;
  n: number;
  providers: string[];
}

export interface CurvePoint {
  gpu_model: string;           // 'H100' | 'H200' | 'B200' | 'B300' | 'A100' ...
  tenor: string;               // display label: 'spot' | 'Jan 2027' | '3M' ...
  expiry?: string;             // ISO date the point refers to (month end / settlement); absent for spot
  days_out: number;            // 0 for spot; x-axis of the forward curve
  price: number;               // USD per GPU-hour
  kind: CurveKind;             // how the point was derived
  source: string;              // e.g. 'polymarket (Ornn OCPI)', 'vast.ai+runpod median'
  venue?: CurveVenue;          // added (optional): machine-readable producer; consumers derive it from `source` when absent
  confidence?: 'high' | 'medium' | 'low';   // e.g. from liquidity / ladder coverage
  ladder?: { strike: number; prob_above: number }[];  // for market_implied points
}

export interface PredictionMarket {
  venue: 'polymarket' | 'kalshi';
  market_id: string;
  title: string;
  outcome: string;            // e.g. 'Yes'
  probability: number;        // 0..1
  bid?: number;               // 0..1
  ask?: number;               // 0..1
  volume_usd?: number;
  liquidity_usd?: number;
  close_time?: string;        // ISO
  url: string;
  category: string;           // e.g. 'nvidia', 'ai-compute', 'chips'
  // --- optional extras (added; consumers must tolerate absence) ---
  event_title?: string;       // parent event / series title
  label?: string;             // short outcome label, e.g. 'Above $2.90'
  gpu_model?: string;         // for GPU price markets
  strike?: number;            // for GPU price markets ($/GPU-hr)
  tradable?: boolean;         // false when the venue lists it but trading is paused (Kalshi 'inactive')
  one_day_change?: number;    // probability change over 24h (Polymarket)
}

export interface SourceReport {
  id: string;
  name: string;
  kind: SourceKind;
  status: SourceStatus;
  fetched_at: string;
  latency_ms: number;
  record_count: number;
  error?: string;
  notes?: string[];            // added (optional): non-fatal warnings
  /** added (optional): set when status is 'error' and this source's rows were carried forward from an earlier
   *  successful run (ISO time of that run's fetch). Carry-forward is limited to 6 h. */
  carried_forward_from?: string;
}

export interface Snapshot {
  schema_version: 1;
  generated_at: string;
  sources: SourceReport[];
  gpu_prices: GpuPrice[];
  summary: PriceSummary[];
  forward_curve: CurvePoint[];
  prediction_markets: PredictionMarket[];
}

export interface HistoryPricePoint { ts: string; gpu_model: string; contract: Contract; median: number; min: number; p75: number; n: number; }
export interface HistoryMarketPoint { ts: string; venue: string; market_id: string; probability: number; }
export interface HistoryCurvePoint {
  ts: string; gpu_model: string; expiry: string; price: number;
  kind?: CurveKind;            // added (optional): how the point was derived; absent = 'market_implied'
  source?: string;             // added (optional): venue, e.g. 'polymarket' | 'silicondata' (Kalshi rows are not stored)
}
/**
 * data/history.json        – hourly runs, last 7 days (resolution 'hourly')
 * data/history-daily.json  – one row per UTC day (median of that day's runs), last 90 days (resolution 'daily');
 *                            ts is the day's 00:00 UTC; `n` in points is the median offer count.
 */
export interface History {
  schema_version: 1;
  updated_at: string;
  resolution?: 'hourly' | 'daily';   // added (optional); absent = hourly
  points: HistoryPricePoint[];    // marketplace price stats per run
  markets: HistoryMarketPoint[];  // prediction-market probabilities per run
  curve: HistoryCurvePoint[];     // market-implied forward prices per run (how the curve moves)
}

export interface AdapterResult {
  prices?: GpuPrice[];
  markets?: PredictionMarket[];
  curve?: CurvePoint[];        // added (optional): forward-curve points contributed by the source
  notes?: string[];            // added (optional): non-fatal warnings surfaced in logs
}

export interface FetchContext {
  fetchJson: (url: string, init?: RequestInit) => Promise<any>;
  fetchText: (url: string, init?: RequestInit) => Promise<string>;
  env: Record<string, string | undefined>;
  now: Date;
  signal?: AbortSignal;        // added (optional): aborted when the per-adapter timeout fires
}

export interface Adapter {
  id: string;
  name: string;
  kind: SourceKind;
  /** Return a reason string to skip (e.g. missing optional API key). */
  skip?: (env: Record<string, string | undefined>) => string | undefined;
  fetch: (ctx: FetchContext) => Promise<AdapterResult>;
}
