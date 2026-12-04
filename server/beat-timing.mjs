// Sub-millisecond beat timing: onset refinement, robust beat-grid fitting, and
// separating "feel" (前のり / 後のり, a consistent offset) from timing error.
//
// Terms used in results (all in milliseconds, 3 decimals = 1 µs):
// - feelMs:   a source's consistent offset from the grid (+ = behind / 後のり, - = ahead / 前のり).
// - shiftMs:  a 10-second window's consistent offset (section feel or tempo sway).
// - deviation (median / p95 / max): what is left after removing the shift. This is the
//   "ずれ" that the strict pass/review judgement uses; feel never counts as error.
import { median, percentile, roundMs } from "./stats.mjs";

export const TIMING_PASS_P95_MS = 2;
export const TIMING_PASS_MAX_MS = 5;
/** An onset within ±20% of a beat period belongs to that beat; anything further is another note. */
export const MATCH_FRACTION = 0.2;
const MIN_MATCHED_FOR_WINDOW = 3;

/**
 * Move a coarse onset time (10 ms frames) to the 50% energy-rise point of a fine
 * energy series (sum of squares per hop). A step in energy is located exactly:
 * each smoothed value is a box average, so the rise is linear across the step and
 * the linear interpolation of the half-level crossing lands on the step time.
 */
export function refineOnsetTime(coarseSec, fine, hopSec, options = {}) {
  if (!fine || !(hopSec > 0) || !Number.isFinite(coarseSec)) return coarseSec;
  const smoothHops = Math.max(1, Math.round((options.smoothSec ?? 0.001) / hopSec));
  const before = options.searchBeforeSec ?? 0.02;
  const after = options.searchAfterSec ?? 0.02;
  const baselineSec = options.baselineSec ?? 0.03;
  const count = fine.length - smoothHops + 1;
  if (count < 3) return coarseSec;
  // smoothed[k] averages hops k..k+smoothHops-1; its centre is (k + smoothHops / 2) * hopSec.
  const smoothed = (k) => {
    let sum = 0;
    for (let j = 0; j < smoothHops; j += 1) sum += fine[k + j];
    return sum / smoothHops;
  };
  const centre = (k) => (k + smoothHops / 2) * hopSec;
  const toIndex = (sec) => Math.round(sec / hopSec - smoothHops / 2);
  const lo = Math.max(0, toIndex(coarseSec - before));
  const hi = Math.min(count - 1, toIndex(coarseSec + after));
  if (hi - lo < 2) return coarseSec;
  let peakK = lo;
  let peak = -Infinity;
  for (let k = lo; k <= hi; k += 1) {
    const v = smoothed(k);
    if (v > peak) { peak = v; peakK = k; }
  }
  const baseLo = Math.max(0, lo - Math.round(baselineSec / hopSec));
  let base = Infinity;
  for (let k = baseLo; k <= peakK; k += 1) base = Math.min(base, smoothed(k));
  if (!(peak > base) || peak - base < peak * 0.2) return coarseSec;
  const level = base + 0.5 * (peak - base);
  for (let k = peakK - 1; k >= baseLo; k -= 1) {
    const a = smoothed(k);
    if (a < level) {
      const b = smoothed(k + 1);
      const frac = b > a ? (level - a) / (b - a) : 0;
      return centre(k) + frac * hopSec;
    }
  }
  return coarseSec;
}

/**
 * Fit time = offset + k * period to onsets with iteratively reweighted least squares
 * (Tukey biweight). Notes that sit between beats are excluded by MATCH_FRACTION and
 * outliers lose their weight, so a few early or late notes do not move the grid.
 */
export function fitBeatGrid(onsets, init, options = {}) {
  const list = (Array.isArray(onsets) ? onsets : []).filter((o) => Number.isFinite(o?.timeSec));
  let period = 60 / Number(init?.bpm);
  let offset = Number(init?.offsetSec);
  if (!(period > 0) || !Number.isFinite(offset)) return null;
  const iterations = options.iterations ?? 20;
  const minScaleSec = (options.minScaleMs ?? 0.5) / 1000;
  let scale = MATCH_FRACTION * period;
  for (let iter = 0; iter < iterations; iter += 1) {
    let sw = 0, sk = 0, st = 0, skk = 0, skt = 0;
    const residuals = [];
    for (const onset of list) {
      const k = Math.round((onset.timeSec - offset) / period);
      const r = onset.timeSec - (offset + k * period);
      if (Math.abs(r) > MATCH_FRACTION * period) continue;
      residuals.push(r);
      const u = r / scale;
      if (Math.abs(u) >= 1) continue;
      const w = (1 - u * u) ** 2 * Math.max(0.05, Number(onset.weight ?? 1));
      sw += w; sk += w * k; st += w * onset.timeSec; skk += w * k * k; skt += w * k * onset.timeSec;
    }
    const det = sw * skk - sk * sk;
    if (residuals.length < 3 || !(det > 1e-12)) break;
    const nextPeriod = (sw * skt - sk * st) / det;
    const nextOffset = (st - nextPeriod * sk) / sw;
    if (!(nextPeriod > 0)) break;
    const moved = Math.abs(nextOffset - offset) + Math.abs(nextPeriod - period) * 100;
    period = nextPeriod;
    offset = nextOffset;
    // Tukey tuning constant from a robust spread estimate (MAD), never below minScale.
    const mad = median(residuals.map((v) => Math.abs(v - median(residuals))));
    scale = Math.min(MATCH_FRACTION * period, Math.max(minScaleSec, 4.685 * 1.4826 * mad));
    if (moved < 1e-9 && iter > 2) break;
  }
  const normalized = ((offset % period) + period) % period;
  return { bpm: 60 / period, periodSec: period, offsetSec: normalized };
}

/** Signed residuals (ms) of onsets against a grid; only onsets within MATCH_FRACTION of a beat. */
export function residualsAgainstGrid(onsets, periodSec, offsetSec) {
  const out = [];
  for (const onset of onsets) {
    const k = Math.round((onset.timeSec - offsetSec) / periodSec);
    const r = onset.timeSec - (offsetSec + k * periodSec);
    if (Math.abs(r) <= MATCH_FRACTION * periodSec) out.push({ timeSec: onset.timeSec, beat: k, residualMs: r * 1000 });
  }
  return out;
}

/** Feel of one source against the grid: consistent offset + spread around it. */
export function measureFeel(onsets, periodSec, offsetSec, durationSec) {
  const residuals = residualsAgainstGrid(onsets, periodSec, offsetSec);
  const values = residuals.map((r) => r.residualMs);
  const feel = median(values);
  const spread = feel === null ? null : median(values.map((v) => Math.abs(v - feel)));
  const beats = Math.max(1, Math.floor(durationSec / periodSec));
  return {
    feelMs: roundMs(feel),
    spreadMs: roundMs(spread),
    matchedOnsets: residuals.length,
    coverage: Number(Math.min(1, new Set(residuals.map((r) => r.beat)).size / beats).toFixed(4)),
  };
}

export function feelLabel(feelMs) {
  if (feelMs === null) return "unknown";
  if (feelMs > 1) return "behind";
  if (feelMs < -1) return "ahead";
  return "on_beat";
}

const ANCHOR_PRIORITY = ["drums", "full_mix", "guitar", "piano", "bass", "synth", "other", "strings", "vocal"];
function anchorPriority(label) {
  const index = ANCHOR_PRIORITY.indexOf(label);
  return index === -1 ? ANCHOR_PRIORITY.length : index;
}

/**
 * Pick the source whose timing is steadiest (smallest spread with enough coverage) as the
 * grid's anchor, so laid-back or pushed instruments do not drag the grid. Returns the fit,
 * the anchor label and every source's feel measured against the final grid.
 */
export function fitGridWithAnchor(sourceOnsets, init, durationSec) {
  const fits = [];
  for (const [label, onsets] of Object.entries(sourceOnsets)) {
    if (onsets.length < 8) continue;
    const fit = fitBeatGrid(onsets, init);
    if (!fit) continue;
    const feel = measureFeel(onsets, fit.periodSec, fit.offsetSec, durationSec);
    if (feel.coverage < 0.3 || feel.spreadMs === null) continue;
    fits.push({ label, fit, spreadMs: feel.spreadMs });
  }
  if (!fits.length) return null;
  // Steadiest source wins; sources within a hair of the best spread are ranked by how
  // reliably their attacks mark the beat (drums first), so ties never anchor on bass.
  const best = Math.min(...fits.map((f) => f.spreadMs));
  const nearBest = fits.filter((f) => f.spreadMs <= best + Math.max(0.5, best * 0.25));
  nearBest.sort((a, b) => anchorPriority(a.label) - anchorPriority(b.label) || a.spreadMs - b.spreadMs);
  const anchor = nearBest[0];
  const sources = Object.entries(sourceOnsets).map(([label, onsets]) => {
    const feel = measureFeel(onsets, anchor.fit.periodSec, anchor.fit.offsetSec, durationSec);
    return { label, ...feel, feel: feelLabel(feel.feelMs) };
  });
  return { anchor: anchor.label, fit: anchor.fit, sources };
}

/**
 * Strict 10-second verification against the anchor's onsets. Each window's consistent
 * shift (feel or sway) is reported separately and removed before judging deviation.
 */
export function validateTimingWindows(beats, onsets, durationSec, periodSec, windowSec = 10) {
  const duration = Number(durationSec);
  if (!(duration > 0) || !(windowSec > 0) || !(periodSec > 0)) return [];
  const times = (Array.isArray(onsets) ? onsets : []).map((o) => o.timeSec).filter(Number.isFinite).sort((a, b) => a - b);
  const tolerance = MATCH_FRACTION * periodSec;
  const nearest = (t) => {
    let lo = 0, hi = times.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (times[mid] < t) lo = mid + 1; else hi = mid; }
    let best = null;
    for (const i of [lo - 1, lo]) if (i >= 0 && i < times.length && (best === null || Math.abs(times[i] - t) < Math.abs(best - t))) best = times[i];
    return best !== null && Math.abs(best - t) <= tolerance ? best : null;
  };
  const windows = [];
  for (let start = 0; start < duration; start += windowSec) {
    const end = Math.min(duration, start + windowSec);
    const inWindow = (t) => t >= start && (t < end || (end === duration && t <= end));
    const expected = (beats ?? []).filter((b) => inWindow(b.timeSec));
    const signed = [];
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
      : p95 <= TIMING_PASS_P95_MS && max <= TIMING_PASS_MAX_MS ? "pass" : "review";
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
