// [役割] 各パルス（8分音符など）が「小節の頭らしいか」を音から数値にする（低音の立ち上がり・和音の変化・全体の立ち上がり）
//
// Downbeats usually carry a kick / bass note and a chord change. Each pulse gets three
// features measured around it, each normalized to 0..1 over the song, then combined:
//   low      energy rise below ~150 Hz (kick, bass)
//   harmony  chroma change between just before and just after the pulse
//   onset    broadband energy rise
import { computeChroma } from "./chord-estimation.mjs";
import { percentile } from "./stats.mjs";

export const ACCENT_WEIGHTS = { low: 0.45, harmony: 0.4, onset: 0.15 };

/** RBJ biquad low-pass, applied twice (24 dB/oct). */
export function lowPass(pcm, sampleRate, cutoffHz = 150) {
  const w = (2 * Math.PI * cutoffHz) / sampleRate;
  const alpha = Math.sin(w) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w);
  const a0 = 1 + alpha;
  const b0 = (1 - cos) / 2 / a0, b1 = (1 - cos) / a0, b2 = b0, a1 = (-2 * cos) / a0, a2 = (1 - alpha) / a0;
  let input = pcm;
  for (let pass = 0; pass < 2; pass += 1) {
    const out = new Float32Array(input.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < input.length; i += 1) {
      const x = input[i];
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      out[i] = y; x2 = x1; x1 = x; y2 = y1; y1 = y;
    }
    input = out;
  }
  return input;
}

/** Prefix sums of squares, so any window's energy costs O(1). */
function energyIndex(signal) {
  const prefix = new Float64Array(signal.length + 1);
  for (let i = 0; i < signal.length; i += 1) prefix[i + 1] = prefix[i] + signal[i] * signal[i];
  return (fromSec, toSec, sampleRate) => {
    const a = Math.max(0, Math.min(signal.length, Math.round(fromSec * sampleRate)));
    const b = Math.max(a, Math.min(signal.length, Math.round(toSec * sampleRate)));
    return b > a ? (prefix[b] - prefix[a]) / (b - a) : 0;
  };
}

/**
 * Amplitude rise at t (RMS after minus RMS before, positive part). Linear, not a log ratio:
 * a log ratio turns a faint hi-hat after a decayed kick into a "big" rise.
 */
function rise(energy, t, windowSec, sampleRate) {
  const before = Math.sqrt(energy(t - windowSec, t, sampleRate));
  const after = Math.sqrt(energy(t, t + windowSec, sampleRate));
  return Math.max(0, after - before);
}

function normalize(values) {
  const top = percentile(values.filter((v) => v > 0), 0.95) ?? 0;
  return values.map((v) => (top > 0 ? Math.min(1, v / top) : 0));
}

function cosineDistance(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < 12; i += 1) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na > 0 && nb > 0 ? 1 - dot / Math.sqrt(na * nb) : 0;
}

/**
 * Accent per pulse. pcm: mono Float32Array; pulses: sorted times (s).
 * Returns [{ timeSec, accent, low, harmony, onset }] with every value in 0..1.
 */
export function pulseAccents(pcm, sampleRate, pulseTimes, options = {}) {
  const times = (pulseTimes ?? []).filter(Number.isFinite);
  if (!(pcm?.length > 0) || !(sampleRate > 0) || times.length === 0) return [];
  const weights = { ...ACCENT_WEIGHTS, ...(options.weights ?? {}) };
  const spacing = times.length > 1 ? (times[times.length - 1] - times[0]) / (times.length - 1) : 0.25;
  const riseWindow = Math.min(0.06, spacing * 0.45);
  // 90 Hz keeps the kick (50–90 Hz) and drops most of a snare's 180–250 Hz body.
  const lowEnergy = energyIndex(lowPass(pcm, sampleRate, options.lowCutoffHz ?? 90));
  const fullEnergy = energyIndex(pcm);
  // Chroma at ~46 ms hops; the harmony window spans about two pulses on each side.
  const { frames, frameSec, centerOffsetSec } = computeChroma(pcm, sampleRate, { frameSize: 2048, hopSize: 512 });
  const chromaWindow = Math.max(0.12, Math.min(0.5, spacing * 1.5));
  // Frames are weighted by loudness: computeChroma normalizes each frame, so a near-silent
  // frame of drum noise would otherwise count as much as a sounding chord.
  const frameLoudness = frames.map((_, k) => {
    const centre = k * frameSec + centerOffsetSec;
    return Math.sqrt(fullEnergy(centre - frameSec / 2, centre + frameSec / 2, sampleRate));
  });
  const meanChroma = (fromSec, toSec) => {
    const out = new Array(12).fill(0);
    for (let k = 0; k < frames.length; k += 1) {
      const centre = k * frameSec + centerOffsetSec;
      if (centre < fromSec || centre >= toSec) continue;
      for (let i = 0; i < 12; i += 1) out[i] += frames[k][i] * frameLoudness[k];
    }
    return out;
  };
  const low = normalize(times.map((t) => rise(lowEnergy, t, riseWindow, sampleRate)));
  const onset = normalize(times.map((t) => rise(fullEnergy, t, riseWindow, sampleRate)));
  const harmony = normalize(times.map((t) => cosineDistance(meanChroma(t - chromaWindow, t), meanChroma(t, t + chromaWindow))));
  return times.map((timeSec, i) => ({
    timeSec,
    accent: weights.low * low[i] + weights.harmony * harmony[i] + weights.onset * onset[i],
    low: low[i],
    harmony: harmony[i],
    onset: onset[i],
  }));
}

/** Broadband amplitude rise at each time (no normalization): how strongly a note starts there. */
export function onsetStrengths(pcm, sampleRate, times, windowSec = 0.03) {
  if (!(pcm?.length > 0) || !(sampleRate > 0)) return times.map(() => 0);
  const energy = energyIndex(pcm);
  return times.map((t) => rise(energy, t, windowSec, sampleRate));
}
