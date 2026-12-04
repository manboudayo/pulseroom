import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeRhythmSources, buildBeatGrid, buildConsensusOnsets, detectOnsetEvents, envelopeToEnergySeries, estimateTempoCandidates, mergeEnergySources, validateBeatWindows } from "../rhythm-analysis.mjs";
import { createLocalStorage } from "../storage.mjs";
import { validateSongPatch } from "../routes/songs.mjs";
import { withSongLock } from "../song-lock.mjs";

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
  assert.notEqual(result.tempoMap.status, "ready");
  assert.equal(result.tempoMap.isVariable, false);
  assert.equal(result.windowValidation.status, "not_implemented");
});

function synthPulseEnvelope({ bpm, durationSec, frameSec = 0.01, offsetSec = 0.12 }) {
  const frames = Math.floor(durationSec / frameSec);
  const beatSec = 60 / bpm;
  const envelope = [];
  for (let i = 0; i < frames; i += 1) {
    const t = i * frameSec;
    const rel = t - offsetSec;
    let rms = 0.04;
    if (rel >= -0.005) {
      const phase = ((rel % beatSec) + beatSec) % beatSec;
      const dist = Math.min(phase, beatSec - phase);
      if (dist <= 0.012) rms = 0.9;
      else if (dist <= 0.03) rms = 0.35;
    }
    envelope.push({ rms, peak: rms, startSample: Math.round(t * 48_000) });
  }
  return envelope;
}

test("onset flux + multi-source consensus + 10s window verification recover fractional BPM", () => {
  const bpm = 120.5;
  const mainEnv = synthPulseEnvelope({ bpm, durationSec: 24, frameSec: 0.01, offsetSec: 0.1 });
  const bassEnv = synthPulseEnvelope({ bpm, durationSec: 24, frameSec: 0.01, offsetSec: 0.104 });
  const onsets = detectOnsetEvents(mainEnv, 0.01, { source: "full_mix" });
  assert.ok(onsets.length >= 40, `expected >= 40 onsets, got ${onsets.length}`);

  const merged = buildConsensusOnsets([
    { timeSec: 1.0, source: "full_mix", strength: 0.8 },
    { timeSec: 1.01, source: "bass", strength: 0.6 },
    { timeSec: 1.5, source: "drums", strength: 0.9 },
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(merged[0].sources.sort(), ["bass", "full_mix"]);

  const result = analyzeRhythmSources(
    [
      { label: "main", envelope: mainEnv, frameSec: 0.01 },
      { label: "bass", envelope: bassEnv, frameSec: 0.01 },
    ],
    24,
    { sampleRate: 48_000 },
  );
  assert.equal(result.schemaVersion, 2);
  assert.ok(result.tempo.bpm && Math.abs(result.tempo.bpm - bpm) < 1.0);
  assert.equal(result.tenSecondWindows.length, 3);
  assert.ok(result.overallMedianDeviationMs !== null && result.overallMedianDeviationMs < 20);
});

test("validateSongPatch accepts manualRhythmOverrides and rejects invalid overrides", () => {
  const valid = validateSongPatch({
    manualRhythmOverrides: {
      bpmOverride: 128.437,
      beatOffsetMs: -12.5,
      meterOverride: { numerator: 6, denominator: 8 },
      note: "微調整",
      updatedAt: "2026-12-04T00:00:00.000Z",
    },
  });
  assert.equal(valid.error, undefined);
  assert.equal(valid.updates.manualRhythmOverrides.bpmOverride, 128.437);
  for (const bad of [
    { manualRhythmOverrides: { bpmOverride: 5 } },
    { manualRhythmOverrides: { bpmOverride: 999 } },
    { manualRhythmOverrides: { beatOffsetMs: 999_999 } },
    { manualRhythmOverrides: { meterOverride: { numerator: 4, denominator: 3 } } },
  ]) {
    assert.ok(validateSongPatch(bad).error, JSON.stringify(bad));
  }
});

test("createLocalStorage writes atomically and cleans temp files on error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pulseroom-storage-"));
  try {
    const storage = createLocalStorage(dir);
    const key = storage.keyFor("s1", "a1", "ok.wav");
    const saved = await storage.put(key, Readable.from([Buffer.from("hello-audio")]), 1024);
    assert.equal(saved.bytes, 11);
    const bigKey = storage.keyFor("s1", "a2", "big.wav");
    await assert.rejects(storage.put(bigKey, Readable.from([Buffer.alloc(200)]), 100), /file_too_large/);
    const files = await readdir(join(dir, "uploads", "s1"));
    assert.deepEqual(files, ["a1-ok.wav"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("withSongLock serializes concurrent tasks per song", async () => {
  const order = [];
  await Promise.all([
    withSongLock("song-1", async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 20));
      order.push("end-1");
    }),
    withSongLock("song-1", async () => {
      order.push("start-2");
      order.push("end-2");
    }),
  ]);
  assert.deepEqual(order, ["start-1", "end-1", "start-2", "end-2"]);
});

test("tempo change is surfaced as a review-only tempo map without changing the constant beat grid", () => {
  const frameSec = 0.01;
  const envelope = [];
  for (const [bpm, seconds] of [[100, 30], [140, 30]]) {
    const period = 60 / bpm;
    for (let i = 0; i < Math.floor(seconds / frameSec); i += 1) envelope.push((i * frameSec) % period < frameSec * 2 ? 1 : 0);
  }
  const result = analyzeRhythmSources([{ label: "main", frameSec, envelope }], 60);
  assert.equal(result.tempoMap.status, "variable_tempo_requires_user_review");
  assert.equal(result.tempoMap.isVariable, true);
  assert.equal(result.tempoMap.segments.length, 2);
  assert.ok(Math.abs(result.tempoMap.segments[0].bpm - 100) < 1);
  assert.ok(Math.abs(result.tempoMap.segments[1].bpm - 140) < 1);
  assert.ok(Math.abs(result.tempoMap.segments[0].endSec - 30) < 4);
  assert.notEqual(result.quality.overall, "ready");
  assert.equal(result.beatGrid.bpm, result.tempo.bpm);
  // Tempo-following grid is offered as a candidate alongside the constant grid.
  const follow = result.variableBeatGrid;
  assert.equal(follow.status, "candidate");
  const gaps = follow.beats.slice(1).map((b, k) => b.timeSec - follow.beats[k].timeSec);
  assert.ok(Math.abs(gaps[2] - 60 / result.tempoMap.segments[0].bpm) < 1e-3, "early beats follow the first tempo");
  assert.ok(Math.abs(gaps.at(-2) - 60 / result.tempoMap.segments[1].bpm) < 1e-3, "late beats follow the second tempo");
  assert.ok(follow.beats.every((b, k) => k === 0 || b.timeSec > follow.beats[k - 1].timeSec));
});

test("constant-tempo input does not offer a tempo-following grid", () => {
  const frameSec = 0.01;
  const envelope = [];
  for (let i = 0; i < 3000; i += 1) envelope.push((i * frameSec) % 0.5 < frameSec * 2 ? 1 : 0);
  const result = analyzeRhythmSources([{ label: "main", frameSec, envelope }], 30);
  assert.equal(result.tempoMap.isVariable, false);
  assert.equal(result.variableBeatGrid, null);
});
