// Pure rhythm-analysis primitives. The worker can later feed this module with a
// multi-band energy envelope decoded from the full mix and confirmed stems.
// Results are deliberately named candidates until cross-source consensus is added.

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

/**
 * Estimate fractional BPM candidates from an energy envelope.
 * `frameSec` is the exact interval between envelope samples.
 * The output is a candidate, not a final tempo map.
 */
export function estimateTempoCandidates(envelope, frameSec, options = {}) {
  const values = normalizeEnvelope(envelope);
  const interval = finite(Number(frameSec));
  if (values.length < 4 || interval <= 0) return [];
  const minBpm = Math.max(20, finite(Number(options.minBpm), 40));
  const maxBpm = Math.min(320, finite(Number(options.maxBpm), 240));
  const step = Math.max(0.01, finite(Number(options.step), 0.01));
  const average = mean(values);
  const spread = Math.sqrt(variance(values, average));
  if (spread <= Number.EPSILON) return [];
  const candidates = [];
  for (let bpm = minBpm; bpm <= maxBpm + step / 2; bpm += step) {
    const lag = Math.round((60 / bpm) / interval);
    if (lag < 1 || lag >= values.length - 1) continue;
    const score = correlationAtLag(values, lag);
    candidates.push({ bpm: Number(bpm.toFixed(3)), lagFrames: lag, score });
  }
  return candidates
    .sort((left, right) => right.score - left.score || Math.abs(left.bpm - 120) - Math.abs(right.bpm - 120))
    .slice(0, Math.max(1, Math.floor(options.limit ?? 5)));
}

/**
 * Produce an explicitly provisional rhythm result from envelope sources.
 * No onset evidence is available yet, so a result is never reported as final.
 */
export function analyzeRhythmSources(sources, durationSec, options = {}) {
  const usable = (Array.isArray(sources) ? sources : []).filter((source) => Array.isArray(source?.envelope) && Number(source?.frameSec) > 0);
  const frameSec = Number(options.frameSec) > 0 ? Number(options.frameSec) : Number(usable[0]?.frameSec);
  const merged = mergeEnergySources(usable, options);
  const candidates = estimateTempoCandidates(merged, frameSec, { minBpm: 40, maxBpm: 240, step: 0.01, limit: options.limit ?? 8 });
  if (!candidates.length || !Number.isFinite(Number(durationSec))) {
    return {
      schemaVersion: 1,
      algorithmVersion: "envelope-autocorrelation-v1",
      quality: { overall: "insufficient_evidence", reason: "no_stable_tempo_candidate" },
      tempo: { status: "insufficient_evidence", bpm: null, candidates },
      beatGrid: { status: "not_implemented", beats: [] },
      tempoMap: { status: "not_implemented", segments: [] },
      windowValidation: { status: "not_implemented", windows: [] },
    };
  }
  const selected = candidates[0];
  const beats = buildBeatGrid({ bpm: selected.bpm, durationSec: Number(durationSec) });
  return {
    schemaVersion: 1,
    algorithmVersion: "envelope-autocorrelation-v1",
    quality: { overall: "low_confidence", reason: "onset_and_drift_evidence_not_connected" },
    tempo: { status: "low_confidence", bpm: selected.bpm, selectedBpm: null, candidates },
    beatGrid: { status: "low_confidence", source: "tempo_candidate", bpm: selected.bpm, beats },
    tempoMap: { status: "not_implemented", segments: [] },
    windowValidation: { status: "not_implemented", windows: validateBeatWindows(beats, Number(durationSec)) },
  };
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
    // Half-open windows avoid counting a boundary beat twice.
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
