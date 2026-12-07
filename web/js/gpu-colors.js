// GPU model normalization and the fixed entity -> series color map.
// Color follows the entity, never its rank. New models get an explicit entry.

export const MODEL_ORDER = ['H100', 'H200', 'B200', 'B300', 'A100', 'L40S', 'RTX 4090', 'GB200'];
export const DEFAULT_MODELS = ['H100', 'H200', 'B200', 'B300'];
export const KPI_MODELS = ['H100', 'H200', 'B200', 'B300'];

const TOKEN = {
  H100: '--gpu-h100',
  H200: '--gpu-h200',
  B200: '--gpu-b200',
  B300: '--gpu-b300',
  A100: '--gpu-a100',
  L40S: '--gpu-l40s',
  'RTX 4090': '--gpu-rtx4090',
};

export function normModel(raw) {
  if (typeof raw !== 'string') return 'Other';
  let m = raw.toUpperCase().replace(/NVIDIA/g, '').trim();
  const compact = m.replace(/\s+/g, '');
  for (const k of ['GB200', 'H100', 'H200', 'B200', 'B300', 'A100', 'L40S']) {
    if (compact.startsWith(k)) return k;
  }
  if (/^RTX?4090/.test(compact)) return 'RTX 4090';
  return m || 'Other';
}

export function colorVar(model) {
  return `var(${TOKEN[normModel(model)] || '--gpu-other'})`;
}

export function modelRank(m) {
  const i = MODEL_ORDER.indexOf(m);
  return i < 0 ? 100 : i;
}

export function sortModels(arr) {
  return [...arr].sort((a, b) => modelRank(a) - modelRank(b) || String(a).localeCompare(String(b)));
}
