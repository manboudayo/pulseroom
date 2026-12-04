// Tests the frontend look-ahead scheduler (src/lib/click-scheduler.ts) with Node's type stripping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { beatIntervalAt, firstBeatAtOrAfter, isDiscontinuous, planClicks, planCountIn, PositionEstimator, smoothContextTime } from "../../src/lib/click-scheduler.ts";

const grid = (times, perBar = 4) => times.map((timeSec, i) => ({ timeSec, beatInBar: i % perBar }));
const every = (step, until) => { const out = []; for (let t = 0; t < until - 1e-9; t += step) out.push(Number(t.toFixed(9))); return out; };

test("only beats inside the look-ahead window are planned, mapped to context time", () => {
  const beats = grid(every(0.5, 10));
  const scheduled = new Set();
  const plan = planClicks(beats, { positionSec: 1.9, contextNow: 100, rate: 1, lookaheadSec: 0.12, scheduled });
  assert.deepEqual(plan.map((c) => c.index), [4]);
  assert.ok(Math.abs(plan[0].contextTime - 100.1) < 1e-9);
  assert.equal(plan[0].accent, true);
});

test("a beat is never planned twice across ticks", () => {
  const beats = grid(every(0.5, 10));
  const scheduled = new Set();
  const first = planClicks(beats, { positionSec: 1.95, contextNow: 10, rate: 1, lookaheadSec: 0.12, scheduled });
  const second = planClicks(beats, { positionSec: 1.975, contextNow: 10.025, rate: 1, lookaheadSec: 0.12, scheduled });
  assert.deepEqual(first.map((c) => c.index), [4]);
  assert.deepEqual(second, []);
});

test("playback rate shrinks context time and widens the song window", () => {
  const beats = grid(every(0.1, 5));
  const plan = planClicks(beats, { positionSec: 1, contextNow: 0, rate: 2, lookaheadSec: 0.12, scheduled: new Set() });
  // window = 0.24 song-seconds → beats at 1.0, 1.1, 1.2
  assert.deepEqual(plan.map((c) => c.index), [10, 11, 12]);
  assert.ok(Math.abs(plan[2].contextTime - 0.1) < 1e-9, "0.2 song-seconds ahead at 2x = 0.1 context-seconds");
});

test("a beat just behind the position plays now; older beats are skipped (no burst after resume)", () => {
  const beats = grid([0, 0.5, 1, 1.5]);
  const plan = planClicks(beats, { positionSec: 1.01, contextNow: 5, rate: 1, lookaheadSec: 0.12, scheduled: new Set() });
  assert.deepEqual(plan.map((c) => [c.index, c.contextTime]), [[2, 5]]);
});

test("tempo-following grids with uneven gaps are honoured", () => {
  const beats = grid([0, 0.6, 1.2, 1.8, 2.2286, 2.6571]);
  const plan = planClicks(beats, { positionSec: 2.15, contextNow: 0, rate: 1, lookaheadSec: 0.12, scheduled: new Set() });
  assert.deepEqual(plan.map((c) => c.index), [4]);
  assert.ok(Math.abs(plan[0].contextTime - 0.0786) < 1e-6);
});

test("invalid input plans nothing", () => {
  const beats = grid([0, 0.5]);
  assert.deepEqual(planClicks(beats, { positionSec: NaN, contextNow: 0, rate: 1, lookaheadSec: 0.1, scheduled: new Set() }), []);
  assert.deepEqual(planClicks([], { positionSec: 0, contextNow: 0, rate: 1, lookaheadSec: 0.1, scheduled: new Set() }), []);
});

test("firstBeatAtOrAfter is a lower bound", () => {
  const beats = grid([0, 0.5, 1, 1.5]);
  assert.equal(firstBeatAtOrAfter(beats, -1), 0);
  assert.equal(firstBeatAtOrAfter(beats, 0.5), 1);
  assert.equal(firstBeatAtOrAfter(beats, 0.51), 2);
  assert.equal(firstBeatAtOrAfter(beats, 9), 4);
});

test("seek, loop jump and stall are discontinuities; normal playback is not", () => {
  const prev = { positionSec: 10, contextNow: 50 };
  assert.equal(isDiscontinuous(null, 3, 50, 1), false);
  assert.equal(isDiscontinuous(prev, 10.025, 50.025, 1), false);
  assert.equal(isDiscontinuous(prev, 10.05, 50.025, 2), false, "2x playback advances twice as fast");
  assert.equal(isDiscontinuous(prev, 30, 50.025, 1), true, "seek forward");
  assert.equal(isDiscontinuous(prev, 2, 50.025, 1), true, "loop back");
  assert.equal(isDiscontinuous(prev, 10, 50.5, 1), true, "stalled while buffering");
});

test("smoothContextTime interpolates from the output timestamp and falls back when unusable", () => {
  assert.equal(smoothContextTime({ contextTime: 10, performanceTime: 5000 }, 5012.5, 99), 10.0125);
  assert.equal(smoothContextTime({ contextTime: 0, performanceTime: 0 }, 5000, 3.2), 3.2, "timestamp not ready yet");
  assert.equal(smoothContextTime(undefined, 5000, 3.2), 3.2);
  assert.equal(smoothContextTime({ contextTime: NaN, performanceTime: 1 }, 5000, 3.2), 3.2);
});

test("PositionEstimator removes reading noise without lag", () => {
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  const est = new PositionEstimator();
  let worst = 0;
  let sumSq = 0;
  let n = 0;
  for (let i = 0; i < 200; i += 1) {
    const ctx = 100 + i * 0.025;
    const truePos = 7 + (ctx - 100) * 1.25; // 1.25x playback
    const estimate = est.update(truePos + rnd() * 0.0004, ctx, 1.25);
    if (i >= 40) { const e = estimate - truePos; worst = Math.max(worst, Math.abs(e)); sumSq += e * e; n += 1; }
  }
  const rms = Math.sqrt(sumSq / n);
  assert.ok(worst < 0.00015 && rms < 0.00006, `worst ${(worst * 1000).toFixed(3)} ms, rms ${(rms * 1000).toFixed(3)} ms with ±0.4 ms reading noise`);
  est.reset();
  assert.equal(est.update(42, 200, 1), 42, "after reset the first reading is used as is");
});

test("count-in flows into the song: next beat lands one interval after the last click", () => {
  const beats = grid(every(0.5, 30).map((t) => t + 0.25));
  const plan = planCountIn({ beats, positionSec: 10.1, rate: 1, count: 4, now: 100, fallbackIntervalSec: 0.5, beatsPerBar: 4 });
  assert.deepEqual(plan.clicks.map((c) => +(c.at - 100).toFixed(9)), [0.1, 0.6, 1.1, 1.6]);
  assert.equal(plan.firstBeat.index, 20); // 10.25 s
  assert.ok(Math.abs(plan.firstBeat.at - plan.clicks[3].at - 0.5) < 1e-9);
  // the song must be at 10.1 s exactly 0.15 s before its beat at 10.25 s
  assert.ok(Math.abs(plan.firstBeat.at - plan.playAt - 0.15) < 1e-9);
});

test("count-in accents follow the bar position of the beats they stand in for", () => {
  const beats = grid(every(0.5, 20), 4); // beatInBar = index % 4
  // next beat is index 6 (beatInBar 2): count-in stands in for indexes 2,3,4,5 → accent on 4
  const plan = planCountIn({ beats, positionSec: 2.9, rate: 1, count: 4, now: 0, fallbackIntervalSec: 0.5, beatsPerBar: 4 });
  assert.deepEqual(plan.clicks.map((c) => c.accent), [false, false, true, false]);
  assert.equal(plan.firstBeat.accent, false);
});

test("count-in honours playback rate and uses the local interval of a tempo-following grid", () => {
  const beats = grid([0, 0.6, 1.2, 1.8, 2.2286, 2.6571, 3.0857]);
  const plan = planCountIn({ beats, positionSec: 2.0, rate: 2, count: 2, now: 0, fallbackIntervalSec: 0.5, beatsPerBar: 4 });
  const interval = (2.6571 - 2.2286) / 2;
  assert.ok(Math.abs(plan.clicks[1].at - plan.clicks[0].at - interval) < 1e-9);
  assert.ok(Math.abs(plan.firstBeat.at - plan.playAt - (2.2286 - 2.0) / 2) < 1e-9);
});

test("count-in without any beat ahead still counts and starts right after", () => {
  const plan = planCountIn({ beats: [], positionSec: 5, rate: 1, count: 4, now: 10, fallbackIntervalSec: 0.6, beatsPerBar: 4 });
  assert.equal(plan.firstBeat, null);
  assert.equal(plan.clicks.length, 4);
  assert.ok(Math.abs(plan.playAt - (plan.clicks[3].at + 0.6)) < 1e-9);
  assert.equal(beatIntervalAt([], 0), null);
  assert.equal(beatIntervalAt(grid([0, 0.5, 1.25]), 9), 0.75, "clamped to the last pair");
});
