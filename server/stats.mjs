// [役割] 中央値・パーセンタイルなど、解析で共通に使う統計の小道具
// Small robust-statistics helpers shared by the analysis modules.

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Nearest-rank percentile (p in 0..1). */
export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[idx];
}

/** Round to 1 microsecond when the value is in milliseconds (3 decimals). */
export function roundMs(value) {
  return value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toFixed(3));
}
