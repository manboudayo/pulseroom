// [役割] ステム同期の補正量（stemCorrection）のテスト
import test from "node:test";
import assert from "node:assert/strict";
import { stemCorrection } from "../../src/lib/stem-sync.ts";

test("tiny drift is left alone", () => {
  assert.deepEqual(stemCorrection(0.004, 1), { seekToMain: false, playbackRate: 1 });
});
test("a stem ahead slows down, a stem behind speeds up, scaled by tempo", () => {
  const ahead = stemCorrection(0.01, 0.8);
  assert.equal(ahead.seekToMain, false);
  assert.ok(ahead.playbackRate < 0.8 && ahead.playbackRate > 0.8 * 0.97);
  assert.ok(stemCorrection(-0.01, 1).playbackRate > 1);
});
test("the nudge is capped at 3%", () => {
  assert.ok(Math.abs(stemCorrection(0.049, 1).playbackRate - 0.97) < 1e-9);
});
test("large drift jumps to the main position", () => {
  assert.equal(stemCorrection(0.2, 1).seekToMain, true);
  assert.equal(stemCorrection(Number.NaN, 1).seekToMain, true);
});
