// [役割] 10秒窓の厳格判定（server/beat-timing.mjs と同じ処理。一致はテストで保証）
// Strict 10-second timing windows for the browser (used after manual BPM / offset edits).
// Mirror of validateTimingWindows in server/beat-timing.mjs: the server image ships only
// server/, so the two copies are kept identical by server/test/timing-parity.test.mjs.
// No imports, so Node can load this file directly in that test.

export const TIMING_PASS_P95_MS = 2;
export const TIMING_PASS_MAX_MS = 5;
export const MATCH_FRACTION = 0.2;
const MIN_MATCHED_FOR_WINDOW = 3;

export interface TimingWindow {
  startSec: number;
  endSec: number;
  eventCount: number;
  beatCount: number;
  matchedBeats: number;
  missingBeats: number;
  shiftMs: number | null;
  signedMedianMs: number | null;
  medianDeviationMs: number | null;
  p95DeviationMs: number | null;
  maxDeviationMs: number | null;
  rawMedianDeviationMs: number | null;
  status: "pass" | "review" | "insufficient";
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))];
}

const roundMs = (value: number | null) => (value === null || !Number.isFinite(value) ? null : Number(value.toFixed(3)));

export function validateTimingWindows(
  beats: { timeSec: number }[],
  onsetTimes: number[],
  durationSec: number,
  periodSec: number,
  windowSec = 10,
): TimingWindow[] {
  if (!(durationSec > 0) || !(windowSec > 0) || !(periodSec > 0)) return [];
  const times = onsetTimes.filter(Number.isFinite).sort((a, b) => a - b);
  const tolerance = MATCH_FRACTION * periodSec;
  const nearest = (t: number): number | null => {
    let lo = 0;
    let hi = times.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    let best: number | null = null;
    for (const i of [lo - 1, lo]) {
      if (i >= 0 && i < times.length && (best === null || Math.abs(times[i] - t) < Math.abs(best - t))) best = times[i];
    }
    return best !== null && Math.abs(best - t) <= tolerance ? best : null;
  };
  const windows: TimingWindow[] = [];
  for (let start = 0; start < durationSec; start += windowSec) {
    const end = Math.min(durationSec, start + windowSec);
    const inWindow = (t: number) => t >= start && (t < end || (end === durationSec && t <= end));
    const expected = beats.filter((b) => inWindow(b.timeSec));
    const signed: number[] = [];
    for (const beat of expected) {
      const hit = nearest(beat.timeSec);
      if (hit !== null) signed.push((hit - beat.timeSec) * 1000);
    }
    const shift = median(signed);
    const deviations = shift === null ? [] : signed.map((v) => Math.abs(v - shift));
    const p95 = percentile(deviations, 0.95);
    const max = deviations.length ? Math.max(...deviations) : null;
    const status = signed.length < MIN_MATCHED_FOR_WINDOW
      ? "insufficient"
      : (p95 ?? Infinity) <= TIMING_PASS_P95_MS && (max ?? Infinity) <= TIMING_PASS_MAX_MS ? "pass" : "review";
    windows.push({
      startSec: Number(start.toFixed(3)),
      endSec: Number(end.toFixed(3)),
      eventCount: times.filter(inWindow).length,
      beatCount: expected.length,
      matchedBeats: signed.length,
      missingBeats: expected.length - signed.length,
      shiftMs: roundMs(shift),
      signedMedianMs: roundMs(shift),
      medianDeviationMs: roundMs(median(deviations)),
      p95DeviationMs: roundMs(p95),
      maxDeviationMs: roundMs(max),
      rawMedianDeviationMs: roundMs(median(signed.map(Math.abs))),
      status,
    });
  }
  return windows;
}
