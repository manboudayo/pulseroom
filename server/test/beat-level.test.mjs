// [役割] 拍の階層（162か108か、200か100か）の選び方のテスト。3+3+2リフ・8分の刻み・クリックだけ
import test from "node:test";
import assert from "node:assert/strict";
import { chooseBeatLevel } from "../rhythm-analysis.mjs";

/** Onsets on an eighth grid at `bpm` for `seconds`; strength(eighthIndex) decides each hit (0 = none). */
function eighths(bpm, seconds, strength) {
  const eighth = 30 / bpm;
  const out = [];
  for (let i = 0; i * eighth < seconds; i++) {
    const s = strength(i);
    if (s > 0) out.push({ timeSec: 0.5 + i * eighth, strength: s });
  }
  return out;
}
const cands = (...bpms) => bpms.map((bpm, i) => ({ bpm, confidence: 1 - i * 0.1, relation: "candidate" }));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) / expected < 0.01, `${actual} should be ≈ ${expected}`);

test("a 3+3+2 riff over a 4/4 backbeat at 162 is 162, not 108", () => {
  // eighth positions in a bar of 8: riff accents at 0, 3, 6; snare on beats 2 and 4 (eighths 2, 6); hats every eighth
  const onsets = eighths(162, 60, (i) => {
    const p = i % 8;
    if (p === 0 || p === 3 || p === 6) return 1;
    if (p === 2 || p === 4) return 0.8;
    return 0.3;
  });
  near(chooseBeatLevel(cands(108, 162, 81), onsets).bpm, 162);
});

test("quarters at 200 with eighths under them are 200, not 100 or 133", () => {
  const onsets = eighths(200, 60, (i) => (i % 8 === 0 ? 1 : i % 2 === 0 ? 0.8 : 0.35));
  near(chooseBeatLevel(cands(100, 200, 133.33), onsets).bpm, 200);
});

test("quarters at 98 with only eighths under them stay 98 (196 would be the finest grain)", () => {
  const onsets = eighths(98, 60, (i) => (i % 8 === 0 ? 1 : i % 2 === 0 ? 0.8 : 0.4));
  near(chooseBeatLevel(cands(98, 196, 65.33), onsets).bpm, 98);
});

test("a plain click keeps its own rate", () => {
  const onsets = eighths(120, 60, (i) => (i % 2 === 0 ? 1 : 0));
  near(chooseBeatLevel(cands(120, 60, 80), onsets).bpm, 120);
});
