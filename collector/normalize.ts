// GPU model normalization + small numeric/date helpers. Pure functions only.

export interface NormalizedGpu {
  model: string;    // canonical gpu_model, e.g. 'H100'
  variant?: string; // 'SXM' | 'PCIe' | 'NVL' | ...
}

// Order matters: more specific patterns first. Input is upper-cased and has
// '_', '-' and repeated whitespace collapsed to single spaces.
const RULES: Array<[RegExp, string, string | undefined]> = [
  [/\bGB300\b/, 'GB300', undefined],
  [/\bGB200\b/, 'GB200', undefined],
  [/\bB300\b/, 'B300', undefined],
  [/\bB200\b/, 'B200', undefined],
  [/\bB100\b/, 'B100', undefined],
  [/\bGH200\b/, 'GH200', undefined],
  [/\bH200\b.*\bNVL\b/, 'H200', 'NVL'],
  [/\bH200\b/, 'H200', 'SXM'],
  [/\bH100\b.*\bNVL\b/, 'H100', 'NVL'],
  [/\bH100\b.*\bPCI ?E\b/, 'H100', 'PCIe'],
  [/\bH100\b/, 'H100', 'SXM'],
  [/\bH800\b/, 'H800', undefined],
  [/\bH20\b/, 'H20', undefined],
  [/\bA100\b.*\bPCI ?E\b/, 'A100', 'PCIe'],
  [/\bA100\b/, 'A100', 'SXM'],
  [/\bA800\b/, 'A800', undefined],
  [/\bA40\b/, 'A40', undefined],
  [/\bA10G\b/, 'A10G', undefined],
  [/\bA10\b/, 'A10', undefined],
  [/\bL40S\b/, 'L40S', undefined],
  [/\bL40\b/, 'L40', undefined],
  [/\bL4\b/, 'L4', undefined],
  [/\bMI355X?\b/, 'MI355X', undefined],
  [/\bMI325X\b/, 'MI325X', undefined],
  [/\bMI300X\b/, 'MI300X', undefined],
  [/\bMI250X?\b/, 'MI250', undefined],
  [/\bRTX ?PRO ?6000\b/, 'RTX PRO 6000', undefined],
  [/\bRTX ?6000 ?ADA\b|\b6000 ?ADA\b/, 'RTX 6000 Ada', undefined],
  [/\bRTX ?5090\b|\b5090\b/, 'RTX 5090', undefined],
  [/\bRTX ?5080\b/, 'RTX 5080', undefined],
  [/\bRTX ?4090\b|\b4090\b/, 'RTX 4090', undefined],
  [/\bRTX ?4080\b/, 'RTX 4080', undefined],
  [/\bRTX ?3090\b|\b3090\b/, 'RTX 3090', undefined],
  [/\b(RTX ?)?A6000\b/, 'RTX A6000', undefined],
  [/\b(RTX ?)?A5000\b/, 'RTX A5000', undefined],
  [/\b(RTX ?)?A4000\b/, 'RTX A4000', undefined],
  [/\bV100\b/, 'V100', undefined],
  [/\bT4\b/, 'T4', undefined],
];

/** Normalize a raw GPU name from any source. Returns undefined if unknown. */
export function normalizeGpu(raw: string | null | undefined): NormalizedGpu | undefined {
  if (!raw) return undefined;
  const s = ` ${String(raw).toUpperCase().replace(/NVIDIA|GEFORCE/g, ' ').replace(/[_\-/(),]+/g, ' ').replace(/\s+/g, ' ').trim()} `;
  // 'SXM5', 'SXM4' etc. → variant SXM (handled by default); 'HBM3' is not PCIe.
  for (const [re, model, variant] of RULES) {
    if (re.test(s)) return variant ? { model, variant } : { model };
  }
  return undefined;
}

export function normalizeGpuModel(raw: string | null | undefined): string | undefined {
  return normalizeGpu(raw)?.model;
}

/** Parse a number from number | numeric string; returns undefined for null/NaN/''. */
export function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

export function round(n: number, dp = 4): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/** Linear-interpolated percentile on a sorted ascending array, q in [0,1]. */
export function percentile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  if (sorted.length === 1) return sorted[0];
  const pos = (sorted.length - 1) * Math.min(1, Math.max(0, q));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(values: number[]): number {
  return percentile([...values].sort((a, b) => a - b), 0.5);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON3 = MONTHS.map((m) => m.slice(0, 3));

/** 'january' | 'jan' | 'JAN' → 0..11 */
export function monthIndex(name: string): number | undefined {
  const k = name.toLowerCase().slice(0, 3);
  const i = MON3.indexOf(k);
  return i >= 0 ? i : undefined;
}

/** Last calendar day of a month as ISO date 'YYYY-MM-DD' (UTC). month0 is 0..11. */
export function monthEndIso(year: number, month0: number): string {
  const d = new Date(Date.UTC(year, month0 + 1, 0));
  return d.toISOString().slice(0, 10);
}

export function monthLabel(year: number, month0: number): string {
  const m = MONTHS[month0];
  return `${m[0].toUpperCase()}${m.slice(1, 3)} ${year}`;
}

/** Whole days from `now` to an ISO date (end of that day UTC is not used; midnight UTC). Never negative. */
export function daysOut(isoDate: string, now: Date): number {
  const t = Date.parse(isoDate.length === 10 ? `${isoDate}T00:00:00Z` : isoDate);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.round((t - now.getTime()) / 86_400_000));
}

/** Country code from Vast-style geolocation 'Washington, US' → 'US'. */
export function countryFromGeo(geo: string | null | undefined): string | undefined {
  if (!geo) return undefined;
  const parts = String(geo).split(',').map((p) => p.trim()).filter(Boolean);
  const last = parts[parts.length - 1];
  return last && /^[A-Z]{2}$/.test(last) ? last : last || undefined;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}
