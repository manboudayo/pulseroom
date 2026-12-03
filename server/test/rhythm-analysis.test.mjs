import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeRhythmSources, buildBeatGrid, envelopeToEnergySeries, estimateTempoCandidates, mergeEnergySources, validateBeatWindows } from "../rhythm-analysis.mjs";

function periodicEnvelope({ bpm, frameSec, seconds }) {
  const period = 60 / bpm;
  return Array.from({ length: Math.ceil(seconds / frameSec) }, (_, index) => {
    const phase = (index * frameSec) % period;
    return phase < frameSec * 2 ? 1 : 0;
  });
}

test("tempo candidates preserve fractional BPM from a multi-band envelope", () => {
  const target = 127.35;
  const candidates = estimateTempoCandidates(periodicEnvelope({ bpm: target, frameSec: 0.001, seconds: 8 }), 0.001, { minBpm: 125, maxBpm: 130, step: 0.01 });
  assert.ok(candidates.length > 0);
  assert.ok(Math.abs(candidates[0].bpm - target) < 0.2, JSON.stringify(candidates[0]));
  assert.ok(candidates[0].score > 0.7);
});

test("beat grid remains continuous through silent sections and keeps sub-millisecond precision", () => {
  const grid = buildBeatGrid({ bpm: 127.35, offsetSec: 0.000123456, durationSec: 25 });
  assert.ok(grid.length > 50);
  assert.equal(grid[0].timeSec, 0.000123456);
  assert.ok(grid.some((beat) => beat.timeSec > 10));
  assert.ok(grid.every((beat, index) => index === 0 || beat.timeSec > grid[index - 1].timeSec));
});

test("beat validation uses ten-second windows", () => {
  const grid = buildBeatGrid({ bpm: 120, durationSec: 21 });
  const windows = validateBeatWindows(grid, 21, 10);
  assert.deepEqual(windows.map((window) => [window.startSec, window.endSec]), [[0, 10], [10, 20], [20, 21]]);
  assert.equal(windows[0].observedIntervalSec, 0.5);
  assert.equal(windows[1].observedIntervalSec, 0.5);
});

test("audioFeatures envelope objects adapt to numeric energy and support multi-source merging", () => {
  const entries = [{ rms: 0.25, peak: 0.5, startSample: 0 }, { rms: 0.75, peak: 1, startSample: 4800 }];
  assert.deepEqual(envelopeToEnergySeries(entries), [0.25, 0.75]);
  assert.deepEqual(mergeEnergySources([
    { envelope: entries },
    { envelope: [{ rms: 0.75 }, { rms: 0.25 }] },
  ]), [0.5, 0.5]);
  assert.deepEqual(estimateTempoCandidates(entries, 0.1), []);
});

test("beat validation treats ten-second windows as half-open at boundaries", () => {
  const grid = [0, 10, 20].map((timeSec, index) => ({ index, timeSec }));
  const windows = validateBeatWindows(grid, 21, 10);
  assert.deepEqual(windows.map((window) => window.beatCount), [1, 1, 1]);
});

test("rhythm result exposes a provisional candidate without claiming final analysis", () => {
  const result = analyzeRhythmSources([{ frameSec: 0.001, envelope: periodicEnvelope({ bpm: 127.35, frameSec: 0.001, seconds: 8 }) }], 8);
  assert.equal(result.quality.overall, "low_confidence");
  assert.equal(result.tempo.status, "low_confidence");
  assert.ok(Math.abs(result.tempo.bpm - 127.35) < 0.2);
  assert.ok(result.beatGrid.beats.length > 10);
  assert.equal(result.tempoMap.status, "not_implemented");
  assert.equal(result.windowValidation.status, "not_implemented");
});
