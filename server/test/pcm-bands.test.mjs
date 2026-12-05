// ffmpegなしの帯域フィルタ・エネルギー列・リサンプラ（ブラウザでも同じ解析にするための部品）
import { test } from "node:test";
import assert from "node:assert/strict";
import { ANALYSIS_BANDS, analysisSourcesFromPcm, envelopeFromPcm, filterPcm, resamplePcm } from "../pcm-bands.mjs";
import { buildEnergyEnvelope } from "../audio-envelope.mjs";

const RATE = 48_000;
const sine = (freq, seconds, rate = RATE, amp = 0.5) => Float32Array.from({ length: Math.floor(seconds * rate) }, (_, i) => amp * Math.sin((2 * Math.PI * freq * i) / rate));
const rms = (pcm, from = 0) => { let s = 0; for (let i = from; i < pcm.length; i += 1) s += pcm[i] * pcm[i]; return Math.sqrt(s / (pcm.length - from)); };

test("high-pass keeps a 10 kHz tone and removes a 60 Hz tone; low-pass does the opposite", () => {
  const hp = ANALYSIS_BANDS[1].stages, lp = ANALYSIS_BANDS[2].stages;
  const settle = RATE / 2;
  assert.ok(rms(filterPcm(sine(10_000, 1), RATE, hp), settle) > 0.9 * rms(sine(10_000, 1), settle));
  assert.ok(rms(filterPcm(sine(60, 1), RATE, hp), settle) < 0.001);
  assert.ok(rms(filterPcm(sine(60, 1), RATE, lp), settle) > 0.9 * rms(sine(60, 1), settle));
  assert.ok(rms(filterPcm(sine(2_000, 1), RATE, lp), settle) < 0.001);
  assert.equal(filterPcm(sine(440, 0.1), RATE, []).length, RATE * 0.1);
});

test("envelopeFromPcm gives the same frames as buildEnergyEnvelope on the same samples", () => {
  const pcm = sine(220, 1);
  const a = envelopeFromPcm(pcm, { sampleRate: RATE, frameSamples: 480 });
  const b = buildEnergyEnvelope(Buffer.from(pcm.buffer), { sampleRate: RATE, frameSamples: 480 });
  assert.equal(a.envelope.length, b.envelope.length);
  assert.equal(a.sampleCount, b.sampleCount);
  for (let i = 0; i < a.envelope.length; i += 50) {
    assert.ok(Math.abs(a.envelope[i].rms - b.envelope[i].rms) < 1e-6);
    assert.ok(Math.abs(a.envelope[i].peak - b.envelope[i].peak) < 1e-6);
    assert.equal(a.envelope[i].startSample, b.envelope[i].startSample);
  }
});

test("the fine series is the sum of squares per hop", () => {
  const pcm = Float32Array.from({ length: 480 }, (_, i) => (i < 24 ? 1 : 0));
  const result = envelopeFromPcm(pcm, { sampleRate: RATE, frameSamples: 480, fineHopSamples: 24 });
  assert.equal(result.fine.length, 20);
  assert.equal(result.fine[0], 24);
  assert.equal(result.fine[1], 0);
  assert.ok(Math.abs(result.fineHopSec - 0.0005) < 1e-12);
});

test("analysisSourcesFromPcm builds the three bands with the shape analyzeRhythmSources expects", () => {
  const sources = analysisSourcesFromPcm(sine(1_000, 1), { sampleRate: RATE });
  assert.deepEqual(sources.map((s) => s.label), ["main", "band_high", "band_low"]);
  for (const source of sources) {
    assert.equal(source.sampleRate, RATE);
    assert.equal(source.frameSamples, 480);
    assert.ok(source.envelope.length > 90 && source.fine.length > 1900);
    assert.ok(Math.abs(source.durationSec - 1) < 1e-9);
  }
});

test("resamplePcm keeps the length ratio and a tone's level, and removes what the lower rate cannot hold", () => {
  const down = resamplePcm(sine(440, 1), RATE, 11_025);
  assert.ok(Math.abs(down.length - 11_025) <= 1);
  assert.ok(Math.abs(rms(down, 2000) - rms(sine(440, 1, 11_025), 2000)) < 0.01);
  assert.ok(rms(resamplePcm(sine(10_000, 1), RATE, 11_025), 2000) < 0.02); // above the new Nyquist
  assert.equal(resamplePcm(sine(440, 0.1), RATE, RATE).length, RATE * 0.1);
});
