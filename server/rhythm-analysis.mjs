// [役割] リズム解析の本体（オンセット検出 → テンポ候補 → 拍グリッド → 10秒検証 → テンポ追従の拍）
// Rhythm analysis primitives fed by PCM energy envelopes decoded from the full mix
// and confirmed stems. Computes onset flux, cross-source consensus onsets,
// fractional BPM candidates with parabolic lag refinement, phase alignment, and
// 10-second verification windows without falsely claiming final certainty when
// frame resolution or evidence is insufficient.
import { buildVariableBeatGrid } from "./variable-beat-grid.mjs";
import { fitGridWithAnchor, fitVariableGrid, MATCH_FRACTION, refineOnsetTime, TIMING_PASS_MAX_MS, TIMING_PASS_P95_MS, validateTimingWindows } from "./beat-timing.mjs";
import { median, percentile } from "./stats.mjs";
import { stabilizeTempoSegments } from "./tempo-octave.mjs";
import { buildTempoMap } from "./tempo-map.mjs";

function finite(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeEnvelope(envelope) {
  return Array.from(envelope ?? [], (value) => {
    const scalar = value && typeof value === "object" ? value.rms : value;
    return Math.max(0, finite(Number(scalar)));
  });
}


/** Convert numeric or audioFeatures envelope entries into a scalar RMS series. */
export function envelopeToEnergySeries(envelope) {
  return normalizeEnvelope(envelope);
}

/** Merge same-rate energy series from the full mix and confirmed stems. */
export function mergeEnergySources(sources, options = {}) {
  const list = Array.isArray(sources) ? sources : [];
  const weighted = list.map((source) => ({
    values: envelopeToEnergySeries(source?.envelope ?? source),
    weight: Math.max(0, finite(Number(source?.weight), 1)),
  })).filter((source) => source.values.length > 0 && source.weight > 0);
  if (!weighted.length) return [];
  const length = Math.max(...weighted.map((source) => source.values.length));
  const result = Array.from({ length }, () => 0);
  const weights = Array.from({ length }, () => 0);
  for (const source of weighted) {
    for (let index = 0; index < source.values.length; index += 1) {
      result[index] += source.values[index] * source.weight;
      weights[index] += source.weight;
    }
  }
  const normalize = options.normalize === false ? false : true;
  return result.map((value, index) => normalize && weights[index] > 0 ? value / weights[index] : value);
}

/** Compute half-wave rectified onset flux (positive energy increases) from an RMS envelope. */
export function computeOnsetFlux(envelope) {
  const values = normalizeEnvelope(envelope);
  if (values.length < 2) return [];
  const flux = new Array(values.length).fill(0);
  for (let i = 1; i < values.length; i += 1) {
    const diff = values[i] - values[i - 1];
    flux[i] = diff > 0 ? diff : 0;
  }
  return flux;
}

/** Detect onset peaks using a local moving-average adaptive threshold. */
export function detectOnsetEvents(envelope, frameSec, options = {}) {
  const interval = finite(Number(frameSec));
  const sampleRate = Math.max(1, Math.floor(finite(Number(options.sampleRate), 48_000)));
  const sourceLabel = typeof options.source === "string" ? options.source : "full_mix";
  if (interval <= 0) return [];
  const flux = computeOnsetFlux(envelope);
  if (flux.length < 3) return [];
  const maxFlux = Math.max(...flux);
  if (maxFlux <= 1e-6) return [];

  const norm = flux.map((v) => v / maxFlux);
  const radius = Math.max(2, Math.round(0.3 / interval));
  const minGapFrames = Math.max(1, Math.round(0.08 / interval));
  const thresholdBoost = finite(Number(options.thresholdBoost), 0.14);
  const minStrength = finite(Number(options.minStrength), 0.12);

  const events = [];
  let lastPeak = -minGapFrames;
  for (let i = 1; i < norm.length - 1; i += 1) {
    const cur = norm[i];
    if (cur < minStrength || cur < norm[i - 1] || cur < norm[i + 1]) continue;
    const winStart = Math.max(0, i - radius);
    const winEnd = Math.min(norm.length - 1, i + radius);
    let localSum = 0;
    for (let j = winStart; j <= winEnd; j += 1) localSum += norm[j];
    const localMean = localSum / (winEnd - winStart + 1);
    if (cur < localMean + thresholdBoost) continue;
    if (i - lastPeak < minGapFrames) {
      if (events.length > 0 && cur > events[events.length - 1].strength) {
        const refined = parabolicPeakIndex(norm, i);
        const timeSec = Number((refined * interval).toFixed(6));
        events[events.length - 1] = {
          timeSec,
          sampleIndex: Math.max(0, Math.round(timeSec * sampleRate)),
          source: sourceLabel,
          strength: Number(cur.toFixed(4)),
        };
        lastPeak = i;
      }
      continue;
    }
    const refined = parabolicPeakIndex(norm, i);
    const timeSec = Number((refined * interval).toFixed(6));
    events.push({
      timeSec,
      sampleIndex: Math.max(0, Math.round(timeSec * sampleRate)),
      source: sourceLabel,
      strength: Number(cur.toFixed(4)),
    });
    lastPeak = i;
  }
  return events;
}

function parabolicPeakIndex(series, index) {
  if (index <= 0 || index >= series.length - 1) return index;
  const left = series[index - 1];
  const center = series[index];
  const right = series[index + 1];
  const denom = left - 2 * center + right;
  if (Math.abs(denom) <= 1e-9) return index;
  const delta = 0.5 * (left - right) / denom;
  return index + Math.max(-0.5, Math.min(0.5, delta));
}

/** Merge near-simultaneous onsets from full mix and confirmed stems into consensus events. */
export function buildConsensusOnsets(events, { mergeSec = 0.08, sampleRate = 48_000 } = {}) {
  const sorted = [...(events ?? [])].filter((e) => Number.isFinite(e?.timeSec)).sort((a, b) => a.timeSec - b.timeSec);
  const groups = [];
  for (const event of sorted) {
    const group = groups[groups.length - 1];
    if (group && event.timeSec - group[group.length - 1].timeSec <= mergeSec) group.push(event);
    else groups.push([event]);
  }
  return groups.map((group) => {
    const totalWeight = group.reduce((sum, item) => sum + Math.max(0.001, finite(item.strength, 0.5)), 0);
    const timeSec = Number((group.reduce((sum, item) => sum + item.timeSec * Math.max(0.001, finite(item.strength, 0.5)), 0) / totalWeight).toFixed(6));
    const sources = [...new Set(group.map((item) => item.source || "full_mix"))];
    const avgStrength = group.reduce((sum, item) => sum + finite(item.strength, 0.5), 0) / group.length;
    // Slight bonus when multiple independent sources agree on the same beat.
    const agreementBoost = Math.min(0.25, (sources.length - 1) * 0.08);
    return {
      timeSec,
      sampleIndex: Math.max(0, Math.round(timeSec * sampleRate)),
      source: sources.length === 1 ? sources[0] : "full_mix",
      sources,
      strength: Number(Math.min(1, avgStrength + agreementBoost).toFixed(4)),
    };
  });
}

function mean(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function variance(values, average) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + (value - average) ** 2, 0) / values.length;
}

function correlationAtLag(values, lag) {
  const count = values.length - lag;
  if (count < 2) return 0;
  let leftMean = 0;
  let rightMean = 0;
  for (let index = 0; index < count; index += 1) {
    leftMean += values[index];
    rightMean += values[index + lag];
  }
  leftMean /= count;
  rightMean /= count;
  let numerator = 0;
  let leftVariance = 0;
  let rightVariance = 0;
  for (let index = 0; index < count; index += 1) {
    const left = values[index] - leftMean;
    const right = values[index + lag] - rightMean;
    numerator += left * right;
    leftVariance += left ** 2;
    rightVariance += right ** 2;
  }
  const denominator = Math.sqrt(leftVariance * rightVariance);
  return denominator > 0 ? numerator / denominator : 0;
}

function smoothSeries(values, sigmaFrames) {
  const radius = Math.ceil(sigmaFrames * 3);
  const kernel = Array.from({ length: radius * 2 + 1 }, (_, i) => Math.exp(-0.5 * ((i - radius) / sigmaFrames) ** 2));
  return values.map((_, index) => {
    let sum = 0, weight = 0;
    for (let j = -radius; j <= radius; j += 1) {
      const v = values[index + j];
      if (v === undefined) continue;
      sum += v * kernel[j + radius];
      weight += kernel[j + radius];
    }
    return sum / weight;
  });
}

/**
 * Estimate fractional BPM candidates from an energy envelope using autocorrelation
 * over onset flux (falling back to raw RMS) with parabolic sub-frame lag refinement.
 */
export function estimateTempoCandidates(envelope, frameSec, options = {}) {
  const raw = normalizeEnvelope(envelope);
  const interval = finite(Number(frameSec));
  if (raw.length < 4 || interval <= 0) return [];
  const minBpm = Math.max(20, finite(Number(options.minBpm), 55));
  const maxBpm = Math.min(320, finite(Number(options.maxBpm), 220));
  const limit = Math.max(1, Math.floor(options.limit ?? 6));

  const flux = computeOnsetFlux(raw);
  const fluxSpread = Math.sqrt(variance(flux, mean(flux)));
  const rawSpread = Math.sqrt(variance(raw, mean(raw)));
  // Narrow flux pulses at a non-integer frame period only line up every other beat,
  // which made autocorrelation prefer half tempo; a small Gaussian blur fixes that.
  const series = fluxSpread > Number.EPSILON ? smoothSeries(flux, 1.5) : raw;
  if (Math.max(fluxSpread, rawSpread) <= Number.EPSILON) return [];

  const minLag = Math.max(1, Math.floor((60 / maxBpm) / interval));
  const maxLag = Math.min(series.length - 2, Math.ceil((60 / minBpm) / interval));
  if (minLag > maxLag) return [];

  const scores = new Map();
  for (let lag = Math.max(1, minLag - 1); lag <= Math.min(series.length - 2, maxLag + 1); lag += 1) {
    scores.set(lag, correlationAtLag(series, lag));
  }

  const peaks = [];
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    const cur = scores.get(lag) ?? 0;
    const prev = scores.get(lag - 1) ?? cur;
    const next = scores.get(lag + 1) ?? cur;
    if (cur <= 0) continue;
    const isPeak = cur >= prev && cur >= next;
    if (!isPeak && maxLag - minLag > 6) continue;
    let refinedLag = lag;
    const denom = prev - 2 * cur + next;
    if (Math.abs(denom) > 1e-9 && cur >= prev && cur >= next) {
      const delta = Math.max(-0.5, Math.min(0.5, 0.5 * (prev - next) / denom));
      refinedLag = lag + delta;
    }
    const bpm = 60 / (refinedLag * interval);
    if (bpm < minBpm || bpm > maxBpm) continue;
    // Slight preference for typical musical tempo range (75-165 BPM) when scores tie.
    const octavePrior = bpm >= 75 && bpm <= 165 ? 1.03 : 0.98;
    peaks.push({
      bpm: Number(bpm.toFixed(3)),
      lagFrames: Number(refinedLag.toFixed(3)),
      score: Number(cur.toFixed(4)),
      weightedScore: cur * octavePrior,
    });
  }

  if (!peaks.length) {
    // Fallback for very short signals: evaluate best lag directly.
    let bestLag = minLag;
    let bestScore = -Infinity;
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      const score = scores.get(lag) ?? 0;
      if (score > bestScore) { bestScore = score; bestLag = lag; }
    }
    if (bestScore > 0) {
      peaks.push({
        bpm: Number((60 / (bestLag * interval)).toFixed(3)),
        lagFrames: bestLag,
        score: Number(bestScore.toFixed(4)),
        weightedScore: bestScore,
      });
    }
  }

  const deduped = [];
  for (const item of peaks.sort((a, b) => b.weightedScore - a.weightedScore || Math.abs(a.bpm - 120) - Math.abs(b.bpm - 120))) {
    if (deduped.some((existing) => Math.abs(existing.bpm - item.bpm) < 0.75)) continue;
    deduped.push(item);
    if (deduped.length >= limit) break;
  }

  const primaryBpm = deduped[0]?.bpm ?? null;
  return deduped.map(({ weightedScore: _w, ...rest }, idx) => {
    let relation = idx === 0 ? "primary" : "alternate";
    if (primaryBpm && idx > 0) {
      if (Math.abs(rest.bpm - primaryBpm * 2) / primaryBpm < 0.08) relation = "double";
      else if (Math.abs(rest.bpm - primaryBpm / 2) / primaryBpm < 0.08) relation = "half";
    }
    return { ...rest, relation };
  });
}

/** Share of beats on a grid at `bpm` that have an onset within MATCH_FRACTION of the period. */
function beatCoverage(bpm, consensusOnsets) {
  const period = 60 / bpm;
  const offset = estimateBeatOffsetSec(bpm, consensusOnsets);
  const times = consensusOnsets.map((o) => o.timeSec);
  if (times.length < 4) return 0;
  const first = Math.min(...times);
  const last = Math.max(...times);
  const hit = new Set();
  for (const t of times) {
    const k = Math.round((t - offset) / period);
    if (Math.abs(t - (offset + k * period)) <= MATCH_FRACTION * period) hit.add(k);
  }
  return hit.size / Math.max(1, Math.floor((last - first) / period) + 1);
}

/**
 * Autocorrelation of a strictly periodic signal is as high at two beats as at one, so a
 * half-tempo primary is replaced by its double when the double scores almost as well and
 * nearly every one of its beats has an onset.
 */
function preferDoubleTempo(candidates, consensusOnsets, maxBpm) {
  const primary = candidates[0];
  if (!primary || primary.bpm * 2 > maxBpm) return null;
  const double = candidates.find((c) => c.relation === "double");
  if (!double || double.score < primary.score * 0.85) return null;
  return beatCoverage(double.bpm, consensusOnsets) >= 0.8 ? double : null;
}

/**
 * Tempo octave: autocorrelation peaks equally at 1, 2 and 3 beats (a 196 BPM song can read
 * as 65 or 98). Every candidate and its ×½ ×⅓ ×2 ×3 relatives inside 55–220 BPM are scored by
 * how many of their beats carry an onset, times a broad prior around 120 BPM.
 */
export function chooseBeatLevel(candidates, consensusOnsets) {
  const pool = new Map();
  for (const c of candidates.slice(0, 4)) {
    for (const f of [1 / 3, 0.5, 2 / 3, 1, 1.5, 2, 3]) {
      const bpm = c.bpm * f;
      if (bpm < 55 || bpm > 220) continue;
      const key = Math.round(bpm);
      if (!pool.has(key)) pool.set(key, { ...c, bpm, relation: f === 1 ? c.relation : `x${Number(f.toFixed(3))}` });
    }
  }
  // Duple vs triple: a grid at X and one at X/1.5 share the same fast pulse (X·2 = (X/1.5)·3).
  // If that pulse groups in twos, beats at X stand out from their half points; if in threes,
  // beats at X/1.5 stand out from their third points. The weaker grouping's level is dropped.
  // This is what tells 162 from 108 when a 3+3+2 riff makes 108 look plausible.
  const contrastCache = new Map();
  const contrast = (bpm) => {
    const key = Math.round(bpm * 100);
    if (!contrastCache.has(key)) contrastCache.set(key, metricalContrast(bpm, consensusOnsets));
    return contrastCache.get(key);
  };
  const dominated = (bpm) => {
    const self = contrast(bpm);
    const faster = contrast(bpm * 1.5);
    const slower = contrast(bpm / 1.5);
    // Above ~260 BPM a "beat" grid is really a subdivision, so it is not a rival grouping.
    const asSlow = bpm * 1.5 <= 260 && self.beat - self.third < faster.beat - faster.half - CONTRAST_MARGIN;
    const asFast = self.beat - self.half < slower.beat - slower.third - CONTRAST_MARGIN;
    return asSlow || asFast;
  };
  const scored = [...pool.values()].map((c) => {
    // Precision / recall per window (own phase each), so a BPM 0.2% off is not punished for drifting.
    const agreement = contrast(c.bpm);
    const { precision, recall } = agreement;
    const f = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    const prior = Math.exp(-0.5 * (Math.log2(c.bpm / 120) / 1.0) ** 2);
    return { c, score: f * prior, precision, recall, half: agreement.half, third: agreement.third, dominated: dominated(c.bpm) };
  });
  const kept = scored.filter((x) => !x.dominated);
  if (process.env.PULSEROOM_DEBUG_TEMPO) for (const x of scored) console.error("beat level", [Math.round(x.c.bpm * 100) / 100, +x.precision.toFixed(3), +x.recall.toFixed(3), "half", +x.half.toFixed(3), "third", +x.third.toFixed(3), +x.score.toFixed(3), x.dominated ? "DOMINATED" : ""].join(" "));
  const best = (kept.length ? kept : scored).reduce((top, x) => (x.score > top.score ? x : top), { c: candidates[0], score: -1 }).c;
  return octaveCheck(best, contrast, dominated);
}

const CONTRAST_MARGIN = 0.02;
const TATUM_RATIO = 0.25;
const ACCENT_MARGIN = 0.15;

/**
 * Octave choice (X vs 2X). A beat normally has a subdivision under it; the finest grain (tatum)
 * does not. So 2X is the beat when its own half points still carry at least TATUM_RATIO of the
 * accent that X's half points (= 2X's beats between X's) carry.
 * 青い春: 200 keeps its eighths (ratio ≈ 0.35) → 200. 美しい鰭: 196's half points are empty
 * (ratio ≈ 0.17) → 98.
 */
function octaveCheck(best, contrast, dominated) {
  const fastOk = (slowBpm) => {
    const fast = slowBpm * 2;
    if (fast > 240 || dominated(fast)) return false;
    const slowHalf = contrast(slowBpm).half;
    return slowHalf > 0 && contrast(fast).half / slowHalf >= TATUM_RATIO;
  };
  if (fastOk(best.bpm)) return { ...best, bpm: best.bpm * 2, relation: "x2-octave" };
  // Downward only when the chosen level is plainly the finest grain (no subdivision under it)
  // AND the half-rate beats are accented over the notes between them. A plain click has no
  // such accent, so it keeps its own rate.
  const slow = best.bpm / 2;
  if (slow >= 50 && !dominated(slow) && !fastOk(slow)) {
    const s = contrast(slow);
    if (s.beat - s.half >= ACCENT_MARGIN) return { ...best, bpm: slow, relation: "x0.5-octave" };
  }
  return best;
}

/**
 * Local (8 s windows, 4 s hop) accent contrast of a beat grid: mean onset strength on the beats,
 * on the half points and on the third points, each relative to the window's strongest onset.
 * Each window fits its own phase, so a slightly wrong BPM does not drift off over a whole song.
 */
export function metricalContrast(bpm, onsets, { windowSec = 8, hopSec = 4 } = {}) {
  const period = 60 / bpm;
  const list = (Array.isArray(onsets) ? onsets : []).filter((o) => Number.isFinite(o?.timeSec)).sort((a, b) => a.timeSec - b.timeSec);
  const empty = { beat: 0, half: 0, third: 0, precision: 0, recall: 0 };
  if (!(period > 0) || list.length < 4) return empty;
  const tol = 0.07 * period;
  const sigma = 0.04 * period;
  const end = list[list.length - 1].timeSec;
  let beat = 0, half = 0, third = 0, hitBeats = 0, allBeats = 0, onBeat = 0, allOnsets = 0, windows = 0, lo = 0;
  for (let start = list[0].timeSec; start + windowSec <= end + hopSec; start += hopSec) {
    while (lo < list.length && list[lo].timeSec < start) lo += 1;
    let hi = lo;
    while (hi < list.length && list[hi].timeSec < start + windowSec) hi += 1;
    const win = list.slice(lo, hi);
    if (win.length < 4) continue;
    const strength = (o) => Math.max(0.05, finite(o.strength, 0.5));
    let bestScore = -1, phase = start;
    for (let s = 0; s < 48; s += 1) {
      const offset = start + (s / 48) * period;
      let score = 0;
      for (const o of win) {
        const d = (((o.timeSec - offset) % period) + period) % period;
        const dist = Math.min(d, period - d);
        score += strength(o) * Math.exp(-0.5 * (dist / sigma) ** 2);
      }
      if (score > bestScore) { bestScore = score; phase = offset; }
    }
    let j = 0;
    const at = (t) => {
      while (j < win.length && win[j].timeSec < t - tol) j += 1;
      let m = 0;
      for (let k = j; k < win.length && win[k].timeSec <= t + tol; k += 1) m = Math.max(m, strength(win[k]));
      return m;
    };
    let b = 0, h = 0, r = 0, n = 0;
    for (let t = phase; t + period <= start + windowSec; t += period) {
      const onIt = at(t);
      b += onIt;
      if (onIt > 0) hitBeats += 1;
      allBeats += 1; r += at(t + period / 3) / 2; h += at(t + period / 2); r += at(t + (2 * period) / 3) / 2; n += 1;
      j = Math.max(0, j - 4);
    }
    if (!n) continue;
    for (const o of win) {
      const d = (((o.timeSec - phase) % period) + period) % period;
      if (Math.min(d, period - d) <= tol) onBeat += 1;
      allOnsets += 1;
    }
    const top = Math.max(...win.map(strength));
    beat += b / n / top; half += h / n / top; third += r / n / top; windows += 1;
  }
  return windows
    ? { beat: beat / windows, half: half / windows, third: third / windows, precision: hitBeats / Math.max(1, allBeats), recall: onBeat / Math.max(1, allOnsets) }
    : empty;
}

/** Find the beat phase offset (0..beatSec) that best aligns a beat grid to consensus onsets. */
export function estimateBeatOffsetSec(bpm, consensusOnsets) {
  const tempo = Number(bpm);
  if (!Number.isFinite(tempo) || tempo <= 0 || !Array.isArray(consensusOnsets) || !consensusOnsets.length) return 0;
  const beatSec = 60 / tempo;
  const steps = 60;
  let bestOffset = 0;
  let bestScore = -1;
  const sigma = Math.max(0.015, beatSec * 0.06);
  for (let s = 0; s < steps; s += 1) {
    const offset = (s / steps) * beatSec;
    let score = 0;
    for (const onset of consensusOnsets) {
      const phase = ((onset.timeSec - offset) % beatSec + beatSec) % beatSec;
      const dist = Math.min(phase, beatSec - phase);
      const weight = Math.max(0.1, finite(onset.strength, 0.5));
      score += weight * Math.exp(-0.5 * (dist / sigma) ** 2);
    }
    if (score > bestScore) {
      bestScore = score;
      bestOffset = offset;
    }
  }
  return Number(bestOffset.toFixed(6));
}

function onsetAlignmentScore(bpm, offsetSec, consensusOnsets) {
  const beatSec = 60 / bpm;
  const sigma = Math.max(0.012, beatSec * 0.045);
  let score = 0;
  for (const onset of consensusOnsets) {
    const phase = ((onset.timeSec - offsetSec) % beatSec + beatSec) % beatSec;
    const dist = Math.min(phase, beatSec - phase);
    const weight = Math.max(0.1, finite(onset.strength, 0.5));
    score += weight * Math.exp(-0.5 * (dist / sigma) ** 2);
  }
  return score;
}

/** Refine fractional BPM and phase offset jointly against consensus onsets (coarse -> fine). */
export function refineTempoAndOffset(initialBpm, consensusOnsets) {
  const base = Number(initialBpm);
  if (!Number.isFinite(base) || base <= 0) return { bpm: base, offsetSec: 0 };
  if (!Array.isArray(consensusOnsets) || consensusOnsets.length < 4) {
    return { bpm: Number(base.toFixed(3)), offsetSec: estimateBeatOffsetSec(base, consensusOnsets) };
  }
  const sample = consensusOnsets.length > 320 ? consensusOnsets.slice(0, 320) : consensusOnsets;
  let bestBpm = base;
  let bestOffset = estimateBeatOffsetSec(base, sample);
  let bestScore = onsetAlignmentScore(bestBpm, bestOffset, sample);

  // Coarse search: +/- 2.5 BPM in 0.25 BPM steps
  for (let delta = -2.5; delta <= 2.5 + 1e-9; delta += 0.25) {
    const candidate = base + delta;
    if (candidate < 40 || candidate > 260) continue;
    const offset = estimateBeatOffsetSec(candidate, sample);
    const score = onsetAlignmentScore(candidate, offset, sample);
    if (score > bestScore) { bestScore = score; bestBpm = candidate; bestOffset = offset; }
  }
  // Fine search: +/- 0.30 BPM in 0.02 BPM steps
  const center = bestBpm;
  for (let delta = -0.3; delta <= 0.3 + 1e-9; delta += 0.02) {
    const candidate = center + delta;
    if (candidate < 40 || candidate > 260) continue;
    const offset = estimateBeatOffsetSec(candidate, sample);
    const score = onsetAlignmentScore(candidate, offset, sample);
    if (score > bestScore) { bestScore = score; bestBpm = candidate; bestOffset = offset; }
  }
  return { bpm: Number(bestBpm.toFixed(3)), offsetSec: Number(bestOffset.toFixed(6)) };
}

/** Validate onset-to-beat deviations and drift independently in 10-second windows. */

/**
 * Produce a structured rhythm analysis from envelope sources (full mix + confirmed stems).
 * Keeps legacy quality/tempo/beatGrid/windowValidation fields for compatibility while
 * adding real onset flux, multi-source consensus, phase alignment and 10-second metrics.
 */
export function analyzeRhythmSources(sources, durationSec, options = {}) {
  const usable = (Array.isArray(sources) ? sources : []).filter((source) => Array.isArray(source?.envelope) && Number(source?.frameSec) > 0);
  const frameSec = Number(options.frameSec) > 0 ? Number(options.frameSec) : Number(usable[0]?.frameSec);
  const sampleRate = Math.max(1, Math.floor(finite(Number(options.sampleRate), 48_000)));
  const merged = mergeEnergySources(usable, options);

  const perSourceOnsets = usable.flatMap((source) => {
    const label = source.label === "main" ? "full_mix" : (source.label || "full_mix");
    const events = detectOnsetEvents(source.envelope, source.frameSec, { source: label, sampleRate });
    if (!source.fine || !(source.fineHopSec > 0)) return events;
    return events.map((event) => {
      const timeSec = Number(refineOnsetTime(event.timeSec, source.fine, source.fineHopSec).toFixed(6));
      return { ...event, timeSec, sampleIndex: Math.max(0, Math.round(timeSec * sampleRate)) };
    });
  });
  const consensusOnsets = buildConsensusOnsets(perSourceOnsets, { sampleRate });
  const candidates = estimateTempoCandidates(merged, frameSec, { minBpm: 55, maxBpm: 220, limit: options.limit ?? 8 });

  if (!candidates.length || !Number.isFinite(Number(durationSec))) {
    return {
      schemaVersion: 2,
      algorithmVersion: "onset-flux-consensus-v2",
      sampleRate,
      durationSec: finite(Number(durationSec), 0),
      quality: { overall: "insufficient_evidence", reason: "no_stable_tempo_candidate" },
      tempo: { status: "insufficient_evidence", bpm: null, candidates },
      beatGrid: { status: "not_implemented", beats: [] },
      tempoMap: { status: "not_implemented", segments: [] },
      windowValidation: { status: "insufficient_evidence", windows: [] },
      featureEvents: perSourceOnsets,
      consensusOnsets,
      tenSecondWindows: [],
      phaseOffsetSec: 0,
      overallMedianDeviationMs: null,
      overallMaxDeviationMs: null,
      driftMs: null,
      sourceLabels: usable.map((s) => s.label || "main"),
    };
  }

  const selected = chooseBeatLevel(candidates, consensusOnsets);
  const coarse = refineTempoAndOffset(selected.bpm, consensusOnsets);
  // Fine fit: the steadiest source anchors the grid; the others' consistent offset is feel.
  const bySource = {};
  for (const event of perSourceOnsets) (bySource[event.source] ??= []).push({ timeSec: event.timeSec, weight: event.strength });
  const anchored = fitGridWithAnchor(bySource, coarse, Number(durationSec));
  const finalBpm = Number((anchored ? anchored.fit.bpm : coarse.bpm).toFixed(6));
  const phaseOffsetSec = Number((anchored ? anchored.fit.offsetSec : coarse.offsetSec).toFixed(6));
  const anchorOnsets = anchored ? bySource[anchored.anchor] : consensusOnsets;
  const refinedCandidates = candidates.map((c) => (c === selected ? { ...c, bpm: finalBpm, selected: true } : c));
  const beats = buildBeatGrid({ bpm: finalBpm, offsetSec: phaseOffsetSec, durationSec: Number(durationSec) });
  const legacyWindows = validateBeatWindows(beats, Number(durationSec));
  const tenSecondWindows = validateTimingWindows(beats, anchorOnsets, Number(durationSec), 60 / finalBpm, 10);
  const validMedians = tenSecondWindows.map((w) => w.medianDeviationMs).filter((v) => v !== null);
  const validSigned = tenSecondWindows.map((w) => w.signedMedianMs).filter((v) => v !== null);
  const overallMedianDeviationMs = median(validMedians);
  const overallMaxDeviationMs = tenSecondWindows.reduce((max, w) => w.maxDeviationMs === null ? max : Math.max(max ?? 0, w.maxDeviationMs), null);
  const driftMs = validSigned.length >= 2 ? Number((validSigned[validSigned.length - 1] - validSigned[0]).toFixed(3)) : null;

  const hasFineResolution = frameSec <= 0.025;
  const hasOnsets = consensusOnsets.length >= 4;
  const qualityOverall = !hasOnsets ? "insufficient_evidence" : "low_confidence";
  const qualityReason = !hasOnsets
    ? "too_few_onset_events"
    : hasFineResolution
      ? "provisional_onset_consensus_requires_user_review"
      : "coarse_envelope_resolution_requires_user_review";
  const coarseTempoMap = tempoMapResult(consensusOnsets, finalBpm, Number(durationSec), selected.score, qualityOverall);
  const variableBeatGrid = variableBeatGridResult(coarseTempoMap, phaseOffsetSec, Number(durationSec), sampleRate, anchorOnsets);
  // When the piecewise fit succeeded, show its change points and tempos (the coarse ones can be off by ~1 s).
  // Model choice: tempo changes are reported only if the piecewise grid fits the anchor's onsets
  // clearly better (≥ 30 % smaller typical distance) than one constant grid, or if all refitted
  // pieces agree within 0.3 % anyway. Noisy local tempo estimates alone never make a song "variable".
  const fittedBpms = variableBeatGrid?.segments?.map((seg) => seg.bpm) ?? [];
  const constantError = gridError(beats.map((b) => b.timeSec), anchorOnsets);
  const variableError = variableBeatGrid ? gridError(variableBeatGrid.beats.map((b) => b.timeSec), anchorOnsets) : Infinity;
  const steady = Boolean(variableBeatGrid) && (
    (fittedBpms.length >= 2 && (Math.max(...fittedBpms) - Math.min(...fittedBpms)) / Math.min(...fittedBpms) < 0.003) ||
    !(variableError < constantError * 0.7)
  );
  const tempoMap = steady
    ? { ...coarseTempoMap, status: qualityOverall, isVariable: false, segments: [{ startSec: 0, endSec: Number(durationSec), bpm: finalBpm, confidence: selected.score }], coarseSegments: coarseTempoMap.segments }
    : variableBeatGrid?.segments
      ? { ...coarseTempoMap, segments: variableBeatGrid.segments, coarseSegments: coarseTempoMap.segments }
      : coarseTempoMap;

  return {
    schemaVersion: 2,
    algorithmVersion: "onset-anchor-fit-v3",
    sampleRate,
    durationSec: Number(durationSec),
    quality: { overall: qualityOverall, reason: qualityReason },
    tempo: { status: qualityOverall, bpm: finalBpm, selectedBpm: finalBpm, candidates: refinedCandidates },
    beatGrid: { status: qualityOverall, source: "onset_consensus_candidate", bpm: finalBpm, offsetSec: phaseOffsetSec, beats },
    timing: {
      anchor: anchored ? anchored.anchor : "consensus",
      passP95Ms: TIMING_PASS_P95_MS,
      passMaxMs: TIMING_PASS_MAX_MS,
      sources: anchored ? anchored.sources : [],
      anchorOnsets: anchorOnsets.slice(0, 20_000).map((o) => Number(o.timeSec.toFixed(6))),
    },
    tempoMap,
    variableBeatGrid: steady ? null : variableBeatGrid,
    windowValidation: { status: "not_implemented", windows: legacyWindows },
    featureEvents: perSourceOnsets.slice(0, 2000),
    consensusOnsets: consensusOnsets.slice(0, 1000),
    tenSecondWindows,
    phaseOffsetSec,
    overallMedianDeviationMs: overallMedianDeviationMs === null ? null : Number(overallMedianDeviationMs.toFixed(3)),
    overallMaxDeviationMs: overallMaxDeviationMs === null ? null : Number(overallMaxDeviationMs.toFixed(3)),
    driftMs,
    sourceLabels: usable.map((s) => s.label || "main"),
  };
}

/**
 * Provisional tempo-change candidates from consensus onsets. The beat grid stays constant-tempo;
 * a variable result is surfaced for user review only and never marks the analysis as final.
 */
function tempoMapResult(consensusOnsets, finalBpm, durationSec, score, qualityOverall) {
  const raw = buildTempoMap(consensusOnsets);
  // Local tempo estimates jump to ×½ ×2 ×⅓ ×3 of the real tempo; fold them back and keep only
  // (×1.5 / ×⅔ are not folded here: they cannot be told apart from a real 40 % tempo change)
  // sustained changes (≥ 8 s, ≥ 2 %), so a steady song is not reported as changing tempo.
  const segments = raw.segments.length
    ? stabilizeTempoSegments(raw.segments.map((s) => ({ startSec: s.startSec, endSec: s.endSec, bpm: s.bpm, confidence: Math.max(0, Math.min(1, s.confidence ?? 0.5)) })), { referenceBpm: finalBpm, factors: [1 / 3, 0.5, 1, 2, 3] })
    : [];
  const isVariable = segments.length >= 2;
  if (!segments.length) {
    return {
      status: "insufficient_evidence",
      isVariable: false,
      segments: [{ startSec: 0, endSec: durationSec, bpm: finalBpm, confidence: score }],
    };
  }
  return {
    status: isVariable ? "variable_tempo_requires_user_review" : qualityOverall,
    isVariable,
    segments: segments.map((segment) => ({
      startSec: Number(segment.startSec.toFixed(6)),
      endSec: Number(segment.endSec.toFixed(6)),
      bpm: segment.bpm,
      confidence: Number(segment.confidence.toFixed(4)),
    })),
  };
}

/**
 * Tempo-following beat grid, offered only when the tempo map found tempo changes.
 * Always a candidate: the click uses it only after the user turns "follow tempo" on.
 */
function variableBeatGridResult(tempoMap, firstBeatSec, durationSec, sampleRate, anchorOnsets) {
  if (!tempoMap?.isVariable) return null;
  // Preferred: each tempo piece refitted to the anchor's onsets, change points moved to
  // where the onsets say the tempo changed. Fallback: the coarse tempo map as given.
  const fitted = fitVariableGrid(anchorOnsets, tempoMap.segments, durationSec);
  const beats = fitted
    ? fitted.beats.map((beat) => ({ ...beat, sampleIndex: Math.round(beat.timeSec * sampleRate) }))
    : buildVariableBeatGrid({ segments: tempoMap.segments, firstBeatSec, durationSec, sampleRate });
  if (beats.length < 2) return null;
  return {
    status: "candidate",
    source: fitted ? "anchor_piecewise_fit" : "tempo_map_candidate",
    segments: fitted ? fitted.segments.map((seg) => ({ startSec: Number(seg.startSec.toFixed(6)), endSec: Number(seg.endSec.toFixed(6)), bpm: Number(seg.bpm.toFixed(6)), confidence: seg.confidence })) : null,
    beats: beats.map((beat) => ({ timeSec: Number(beat.timeSec.toFixed(6)), sampleIndex: beat.sampleIndex, bpm: beat.bpm, confidence: beat.confidence })),
  };
}

/** Median distance from onsets to the nearest grid beat (onsets within 20 % of a beat spacing). */
function gridError(beatTimes, onsets) {
  if (beatTimes.length < 2) return Infinity;
  const distances = [];
  let j = 0;
  for (const onset of onsets) {
    const t = onset.timeSec;
    while (j < beatTimes.length - 2 && beatTimes[j + 1] <= t) j += 1;
    const spacing = beatTimes[j + 1] - beatTimes[j];
    const d = Math.min(Math.abs(t - beatTimes[j]), Math.abs(beatTimes[j + 1] - t));
    if (d <= 0.2 * spacing) distances.push(d);
  }
  return distances.length >= 8 ? median(distances) : Infinity;
}

/** Create a continuous beat grid; no grid entries are dropped for quiet sections. */
export function buildBeatGrid({ bpm, offsetSec = 0, durationSec, maxBeats = 100_000 }) {
  const tempo = Number(bpm);
  const duration = Number(durationSec);
  if (!Number.isFinite(tempo) || tempo <= 0 || !Number.isFinite(duration) || duration < 0) return [];
  const beatSec = 60 / tempo;
  const first = Number(offsetSec);
  if (!Number.isFinite(first)) return [];
  const start = first < 0 ? Math.ceil(-first / beatSec) : 0;
  const grid = [];
  for (let index = start; index < maxBeats; index += 1) {
    const timeSec = first + index * beatSec;
    if (timeSec > duration + 1e-9) break;
    grid.push({ index, timeSec: Number(timeSec.toFixed(9)) });
  }
  return grid;
}

/** Validate drift independently in ten-second windows without changing the grid. */
export function validateBeatWindows(grid, durationSec, windowSec = 10) {
  const duration = Number(durationSec);
  const width = Number(windowSec);
  if (!Number.isFinite(duration) || duration < 0 || !Number.isFinite(width) || width <= 0) return [];
  const beats = Array.isArray(grid) ? grid : [];
  const windows = [];
  for (let start = 0; start < duration || (duration === 0 && start === 0); start += width) {
    const end = Math.min(duration, start + width);
    const inside = beats.filter((beat) => beat.timeSec >= start && (beat.timeSec < end || (end === duration && beat.timeSec <= end)));
    const expected = inside.length > 1 ? (inside[inside.length - 1].timeSec - inside[0].timeSec) / (inside.length - 1) : null;
    windows.push({
      startSec: Number(start.toFixed(3)),
      endSec: Number(end.toFixed(3)),
      beatCount: inside.length,
      observedIntervalSec: expected === null ? null : Number(expected.toFixed(9)),
    });
  }
  return windows;
}
