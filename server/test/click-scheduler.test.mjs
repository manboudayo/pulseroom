// Tests the frontend look-ahead scheduler (src/lib/click-scheduler.ts) with Node's type stripping.
import { test } from "node:test";
import assert from "node:assert/strict";
import { firstBeatAtOrAfter, isDiscontinuous, planClicks } from "../../src/lib/click-scheduler.ts";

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
