// [役割] デコード済みのPCMから、帯域フィルタと10ms/0.5msのエネルギー列を作る（ffmpegなし。ブラウザでもNodeでも同じ結果）

/** Second-order Butterworth (Q = 0.7071) coefficients, the same formulas as ffmpeg's highpass/lowpass. */
function biquadCoefficients(kind, freq, sampleRate) {
  const w0 = (2 * Math.PI * freq) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * 0.707);
  const a0 = 1 + alpha;
  const norm = kind === "highpass"
    ? { b0: (1 + cos) / 2, b1: -(1 + cos), b2: (1 + cos) / 2 }
    : { b0: (1 - cos) / 2, b1: 1 - cos, b2: (1 - cos) / 2 };
  return { b0: norm.b0 / a0, b1: norm.b1 / a0, b2: norm.b2 / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

/** Apply one biquad stage (direct form I, float64) and return a new Float32Array. */
function applyBiquad(input, c) {
  const out = new Float32Array(input.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < input.length; i += 1) {
    const x0 = input[i];
    const y0 = c.b0 * x0 + c.b1 * x1 + c.b2 * x2 - c.a1 * y1 - c.a2 * y2;
    out[i] = y0;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
  }
  return out;
}

/**
 * Band filter chain: `[["highpass", 5000], ["highpass", 5000]]` is what `highpass=f=5000,highpass=f=5000`
 * does in ffmpeg. An empty list returns the input unchanged.
 */
export function filterPcm(pcm, sampleRate, stages = []) {
  let current = pcm;
  for (const [kind, freq] of stages) current = applyBiquad(current, biquadCoefficients(kind, freq, sampleRate));
  return current;
}

/** The three bands the rhythm analysis listens to (full mix, hi-hat region, kick region). */
export const ANALYSIS_BANDS = Object.freeze([
  Object.freeze({ label: "main", stages: [] }),
  Object.freeze({ label: "band_high", stages: [["highpass", 5000], ["highpass", 5000]] }),
  Object.freeze({ label: "band_low", stages: [["lowpass", 120], ["lowpass", 120]] }),
]);

/**
 * Same result shape as decodeAudioEnvelope() (audio-envelope.mjs), computed from PCM that is already
 * in memory: RMS/peak frames of `frameSamples` and the sum-of-squares series every `fineHopSamples`.
 */
export function envelopeFromPcm(pcm, { sampleRate = 48_000, frameSamples = 480, fineHopSamples = 0 } = {}) {
  const sampleCount = pcm.length;
  const envelope = [];
  for (let start = 0; start + frameSamples <= sampleCount; start += frameSamples) {
    let sumSquares = 0;
    let peak = 0;
    for (let i = 0; i < frameSamples; i += 1) {
      const value = Math.max(-1, Math.min(1, pcm[start + i]));
      sumSquares += value * value;
      peak = Math.max(peak, Math.abs(value));
    }
    envelope.push({ rms: Math.sqrt(sumSquares / frameSamples), peak, startSample: start, startSec: Number((start / sampleRate).toFixed(9)) });
  }
  const result = { sampleRate, frameSamples, frameSec: frameSamples / sampleRate, sampleCount: envelope.length * frameSamples + (sampleCount % frameSamples), durationSec: sampleCount / sampleRate, envelope };
  result.sampleCount = sampleCount;
  if (fineHopSamples > 0) {
    const count = Math.floor(sampleCount / fineHopSamples);
    const fine = new Float32Array(count);
    for (let k = 0; k < count; k += 1) {
      let sum = 0;
      const base = k * fineHopSamples;
      for (let i = 0; i < fineHopSamples; i += 1) { const v = Math.max(-1, Math.min(1, pcm[base + i])); sum += v * v; }
      fine[k] = sum;
    }
    result.fine = fine;
    result.fineHopSec = fineHopSamples / sampleRate;
  }
  return result;
}

/** The sources that analyzeRhythmSources() takes, built from one decoded mono PCM (no ffmpeg). */
export function analysisSourcesFromPcm(pcm, { sampleRate = 48_000, frameSamples = 480, fineHopSamples = 24 } = {}) {
  return ANALYSIS_BANDS.map((band) => ({ label: band.label, ...envelopeFromPcm(filterPcm(pcm, sampleRate, band.stages), { sampleRate, frameSamples, fineHopSamples }) }));
}

/**
 * Windowed-sinc resampler (mono Float32Array → Float32Array). Used to get the low-rate PCM for the
 * chroma/accent analysis from the same decoded samples, so no second decode is needed.
 * `halfTaps` input samples on each side of the output position at the *lower* of the two rates.
 */
export function resamplePcm(pcm, fromRate, toRate, { halfTaps = 16 } = {}) {
  if (fromRate === toRate) return pcm;
  const ratio = fromRate / toRate; // input samples per output sample
  const cutoff = Math.min(1, toRate / fromRate) * 0.97; // fraction of the input Nyquist
  const outLength = Math.floor(pcm.length / ratio);
  const out = new Float32Array(outLength);
  const reach = Math.ceil(halfTaps * Math.max(1, ratio));
  for (let n = 0; n < outLength; n += 1) {
    const center = n * ratio;
    const first = Math.max(0, Math.ceil(center - reach));
    const last = Math.min(pcm.length - 1, Math.floor(center + reach));
    let sum = 0;
    let weight = 0;
    for (let i = first; i <= last; i += 1) {
      const x = i - center;
      const arg = Math.PI * x * cutoff;
      const sinc = x === 0 ? cutoff : Math.sin(arg) / (Math.PI * x);
      const window = 0.5 + 0.5 * Math.cos((Math.PI * x) / (reach + 1)); // Hann
      const w = sinc * window;
      sum += pcm[i] * w;
      weight += w;
    }
    out[n] = weight !== 0 ? sum / weight : 0;
  }
  return out;
}
