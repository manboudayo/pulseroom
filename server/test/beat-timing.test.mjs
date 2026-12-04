import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fitBeatGrid,
  fitGridWithAnchor,
  fitVariableGrid,
  refineOnsetTime,
  TIMING_PASS_MAX_MS,
  TIMING_PASS_P95_MS,
  validateTimingWindows,
} from "../beat-timing.mjs";
import { analyzeRhythmSources, buildBeatGrid } from "../rhythm-analysis.mjs";
import { decodeAudioEnvelope } from "../audio-envelope.mjs";

const SR = 48_000;
const HOP = 24;
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

/** Decaying sine bursts at exact times. */
function renderClicks(times, durationSec, { freq = 2500, decay = 300 } = {}) {
  const pcm = new Float32Array(Math.round(durationSec * SR));
  for (const t of times) {
    const start = Math.round(t * SR);
    for (let i = 0; i < 0.03 * SR && start + i < pcm.length; i += 1) {
      pcm[start + i] += 0.8 * Math.exp((-i / SR) * decay) * Math.sin((2 * Math.PI * freq * i) / SR);
    }
  }
  return pcm;
}
function fineEnergy(pcm) {
  const fine = new Float32Array(Math.floor(pcm.length / HOP));
  for (let k = 0; k < fine.length; k += 1) {
    let sum = 0;
    for (let j = 0; j < HOP; j += 1) sum += pcm[k * HOP + j] ** 2;
    fine[k] = sum;
  }
  return fine;
}
const beatTimes = (bpm, offset, duration, lagSec = 0) => {
  const out = [];
  for (let t = offset; t < duration - 0.05; t += 60 / bpm) out.push(t + lagSec);
  return out;
};
const nearestErrorMs = (grid, truth) =>
  truth.map((t) => grid.reduce((best, b) => (Math.abs(b - t) < Math.abs(best) ? b - t : best), Infinity) * 1000);

test("onset refinement places percussive attacks within 0.2 ms from a 10 ms-off coarse guess", () => {
  const truth = [0.5, 1.0037, 1.50113, 2.00271];
  const fine = fineEnergy(renderClicks(truth, 3));
  for (const t of truth) {
    for (const guessOffset of [-0.008, 0.0061, 0.009]) {
      const refined = refineOnsetTime(t + guessOffset, fine, HOP / SR);
      assert.ok(Math.abs(refined - t) < 0.0002, `t=${t} guess+${guessOffset}: error ${((refined - t) * 1000).toFixed(3)} ms`);
    }
  }
});

test("onset refinement keeps the coarse time when there is no clear attack", () => {
  const fine = new Float32Array(4000).fill(1);
  assert.equal(refineOnsetTime(0.5, fine, HOP / SR), 0.5);
  assert.equal(refineOnsetTime(0.5, null, HOP / SR), 0.5);
});

test("grid fit recovers a fractional BPM and offset to microseconds from a rough start", () => {
  const truth = beatTimes(117.3, 0.0123, 60);
  const fit = fitBeatGrid(truth.map((timeSec) => ({ timeSec })), { bpm: 117.28, offsetSec: 0.016 });
  assert.ok(Math.abs(fit.bpm - 117.3) < 1e-6, String(fit.bpm));
  assert.ok(Math.abs(fit.offsetSec - 0.0123) < 1e-6, String(fit.offsetSec));
});

test("off-beat notes and pushed outliers do not move the grid", () => {
  const truth = beatTimes(120, 0.25, 40);
  const onsets = truth.map((timeSec) => ({ timeSec }));
  // eighth notes between beats (excluded by the match window) and 15% of beats played 40 ms early
  for (const t of truth) onsets.push({ timeSec: t + 0.25 });
  truth.forEach((t, i) => { if (i % 7 === 0) onsets.push({ timeSec: t - 0.04 }); });
  const fit = fitBeatGrid(onsets, { bpm: 119.9, offsetSec: 0.255 });
  assert.ok(Math.abs(fit.offsetSec - 0.25) * 1000 < 0.01, `offset error ${((fit.offsetSec - 0.25) * 1000).toFixed(4)} ms`);
  assert.ok(Math.abs(fit.bpm - 120) < 1e-5);
});

test("a laid-back bass is reported as feel and does not drag the grid anchored on drums", () => {
  const drums = beatTimes(110, 0.2, 40).map((timeSec) => ({ timeSec }));
  const bass = beatTimes(110, 0.2, 40, 0.015).map((timeSec) => ({ timeSec }));
  const result = fitGridWithAnchor({ drums, bass }, { bpm: 110.01, offsetSec: 0.203 }, 40);
  assert.equal(result.anchor, "drums");
  assert.ok(Math.abs(result.fit.offsetSec - 0.2) * 1000 < 0.001);
  const bassFeel = result.sources.find((s) => s.label === "bass");
  assert.equal(bassFeel.feelMs, 15);
  assert.equal(bassFeel.feel, "behind");
  assert.equal(result.sources.find((s) => s.label === "drums").feel, "on_beat");
});

test("the steadiest source anchors the grid even if it is not drums", () => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const sloppyDrums = beatTimes(100, 0.1, 40).map((t) => ({ timeSec: t + rnd() * 0.008 }));
  const tightGuitar = beatTimes(100, 0.1, 40).map((timeSec) => ({ timeSec }));
  assert.equal(fitGridWithAnchor({ drums: sloppyDrums, guitar: tightGuitar }, { bpm: 100, offsetSec: 0.1 }, 40).anchor, "guitar");
});

test("window judgement: a consistent shift is feel (not error); jitter is judged strictly", () => {
  const beats = buildBeatGrid({ bpm: 120, offsetSec: 0, durationSec: 20 });
  // 0-10 s: every note 12 ms late (feel). 10-20 s: on the grid but with -3 / 0 / +3 ms jitter.
  const onsets = beats.map((b, i) => ({ timeSec: b.timeSec < 10 ? b.timeSec + 0.012 : b.timeSec + [-0.003, 0, 0.003][i % 3] }));
  const [feelWindow, jitterWindow] = validateTimingWindows(beats, onsets, 20, 0.5, 10);
  assert.equal(feelWindow.shiftMs, 12);
  assert.equal(feelWindow.maxDeviationMs, 0);
  assert.equal(feelWindow.rawMedianDeviationMs, 12);
  assert.equal(feelWindow.status, "pass");
  assert.equal(jitterWindow.p95DeviationMs, 3);
  assert.equal(jitterWindow.status, "review", `p95 ${jitterWindow.p95DeviationMs} > ${TIMING_PASS_P95_MS}`);
});

test("window judgement uses exact thresholds and keeps microsecond precision", () => {
  const beats = buildBeatGrid({ bpm: 120, offsetSec: 0, durationSec: 10 });
  assert.equal(beats.length, 21);
  const onsetsWith = (last) => beats.map((b, i) => ({ timeSec: b.timeSec + (i === 5 ? 0.0015 : i === 20 ? last : 0) }));
  // p95 (nearest rank of 21 → 2nd largest) = 1.5 ms ≤ 2, max = 4.9995 ms ≤ 5 → pass
  const [w] = validateTimingWindows(beats, onsetsWith(-0.0049995), 10, 0.5, 10);
  assert.equal(w.p95DeviationMs, 1.5);
  assert.equal(w.maxDeviationMs, 5); // displayed as 5.000, judged on the unrounded 4.9995
  assert.equal(w.status, "pass");
  assert.equal(validateTimingWindows(beats, onsetsWith(-0.0050005), 10, 0.5, 10)[0].status, "review");
  assert.ok(TIMING_PASS_MAX_MS === 5 && TIMING_PASS_P95_MS === 2);
});

test("beats without a nearby onset are counted as missing, not as deviation", () => {
  const beats = buildBeatGrid({ bpm: 120, offsetSec: 0, durationSec: 10 });
  const onsets = beats.filter((_, i) => i % 2 === 0).map((b) => ({ timeSec: b.timeSec }));
  const [w] = validateTimingWindows(beats, onsets, 10, 0.5, 10);
  assert.equal(w.missingBeats, w.beatCount - w.matchedBeats);
  assert.equal(w.maxDeviationMs, 0);
});

test("two sources with identical periods no longer collapse to half tempo", () => {
  const frameSec = 0.01;
  const pulse = (lag) => Array.from({ length: 4000 }, (_, i) => {
    const t = i * frameSec - lag;
    const phase = ((t % (60 / 110)) + 60 / 110) % (60 / 110);
    return phase < 0.012 ? 1 : 0;
  });
  const result = analyzeRhythmSources([{ label: "main", frameSec, envelope: pulse(0) }, { label: "bass", frameSec, envelope: pulse(0.015) }], 40);
  assert.ok(Math.abs(result.tempo.bpm - 110) < 0.05, String(result.tempo.bpm));
});

test("decoded audio end to end: off-frame 117.3 BPM grid within 0.2 ms of the true beats", { skip: haveFfmpeg ? false : "ffmpeg not installed" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "timing-"));
  try {
    const truth = beatTimes(117.3, 0.0123, 30);
    const pcm = renderClicks(truth, 30);
    const raw = join(dir, "c.f32");
    await writeFile(raw, Buffer.from(pcm.buffer));
    const wav = join(dir, "c.wav");
    assert.equal(spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "f32le", "-ar", String(SR), "-ac", "1", "-i", raw, wav]).status, 0);
    const decoded = await decodeAudioEnvelope(wav, { sampleRate: SR, frameSamples: 480, fineHopSamples: HOP, maxSeconds: 60 });
    const result = analyzeRhythmSources([{ label: "main", ...decoded }], 30, { sampleRate: SR });
    const errors = nearestErrorMs(result.beatGrid.beats.map((b) => b.timeSec), truth);
    const max = Math.max(...errors.map(Math.abs));
    assert.ok(max < 0.2, `max grid error ${max.toFixed(3)} ms`);
    assert.equal(result.timing.anchor, "full_mix");
    assert.ok(result.tenSecondWindows.every((w) => w.status === "pass"), JSON.stringify(result.tenSecondWindows.map((w) => [w.status, w.p95DeviationMs])));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** Beats with tempo changes; the beat that crosses a change point keeps the old spacing. */
function changingBeats(first, parts) {
  const out = [];
  let t = first;
  let start = 0;
  for (const [bpm, len] of parts) {
    const end = start + len;
    while (t < end) { out.push(t); t += 60 / bpm; }
    start = end;
  }
  return { times: out, durationSec: start };
}
const maxErrMs = (grid, truth) => Math.max(...nearestErrorMs(grid, truth).map(Math.abs));

for (const [name, first, parts, coarse] of [
  ["100→140, coarse change 0.4 s early", 0.6, [[100, 30], [140, 30]], [[0.6, 100.02], [29.6, 139.9]]],
  ["96.5→123.25, coarse change 0.75 s late", 0.1234, [[96.5, 20.37], [123.25, 25]], [[0.12, 96.49], [21.12, 123.3]]],
  ["120→90→150", 0.25, [[120, 15], [90, 15], [150, 15]], [[0.25, 120], [15.25, 90.1], [29.25, 149.9]]],
]) {
  test(`piecewise fit: ${name} lands within 0.001 ms with the right change points`, () => {
    const { times, durationSec } = changingBeats(first, parts);
    const segments = coarse.map(([startSec, bpm], i) => ({ startSec, endSec: coarse[i + 1]?.[0] ?? durationSec, bpm, confidence: 0.5 }));
    const result = fitVariableGrid(times.map((timeSec) => ({ timeSec })), segments, durationSec);
    const grid = result.beats.map((b) => b.timeSec);
    assert.ok(maxErrMs(grid, times) < 0.001, `max ${maxErrMs(grid, times).toFixed(4)} ms`);
    const spurious = grid.filter((g) => g > times[0] + 0.01 && g < times.at(-1) - 0.01 && !times.some((t) => Math.abs(t - g) < 1e-4));
    assert.deepEqual(spurious, [], "no beats where the music has none");
    parts.forEach(([bpm], i) => assert.ok(Math.abs(result.segments[i].bpm - bpm) < 1e-6, `piece ${i} bpm ${result.segments[i].bpm}`));
  });
}

test("piecewise fit tolerates jitter, off-beat notes and a silent bar at the change", () => {
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const { times, durationSec } = changingBeats(0.4, [[110, 25], [132, 25]]);
  const onsets = [];
  for (const t of times) {
    if (t > 23.5 && t < 25.6) continue; // a silent stretch across the change
    onsets.push({ timeSec: t + rnd() * 0.002 });
    if (rnd() > 0.3) onsets.push({ timeSec: t + (t < 25 ? 60 / 110 : 60 / 132) / 2 }); // eighth notes
  }
  const result = fitVariableGrid(onsets, [{ startSec: 0.4, bpm: 110 }, { startSec: 24, bpm: 132 }], durationSec);
  const audible = times.filter((t) => t < 23.5 || t > 25.6);
  assert.ok(maxErrMs(result.beats.map((b) => b.timeSec), audible) < 1, `max ${maxErrMs(result.beats.map((b) => b.timeSec), audible).toFixed(3)} ms`);
  const spacing = result.beats.slice(1).map((b, i) => b.timeSec - result.beats[i].timeSec);
  assert.ok(spacing.every((d) => d > 0.4 && d < 0.6), "the silent gap is filled with plausible beats");
});

test("piecewise fit returns null when a piece has too few onsets", () => {
  const onsets = Array.from({ length: 20 }, (_, i) => ({ timeSec: i * 0.5 }));
  assert.equal(fitVariableGrid(onsets, [{ startSec: 0, bpm: 120 }, { startSec: 30, bpm: 90 }], 40), null);
  assert.equal(fitVariableGrid(onsets, [{ startSec: 0, bpm: 120 }], 10), null);
});
