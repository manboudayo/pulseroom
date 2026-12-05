import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { labelBars } from "../meter-analysis.mjs";

const mk = (lengths) => { let t = 0, idx = 0; return lengths.map((L) => { const b = { length: L, startIndex: idx, startSec: t, endSec: t + L * 0.25 }; idx += L; t += L * 0.25; return b; }); };
// accents: onset array indexed by pulse
const accentsFor = (bars, fn) => { const n = bars.reduce((a, b) => a + b.length, 0); return Array.from({ length: n }, (_, i) => ({ onset: fn(i) })); };

describe("labelBars", () => {
  it("votes 6-eighth bars once per run (no 3/4 ↔ 6/8 flicker)", () => {
    const bars = mk(Array(20).fill(6));
    // mostly quarter feel (positions 2,4), but a few bars lean the other way
    const acc = accentsFor(bars, (i) => { const p = i % 6; const bar = Math.floor(i / 6); return bar % 5 === 0 ? (p === 3 ? 1 : 0) : (p === 2 || p === 4 ? 1 : 0); });
    const out = labelBars(bars, acc, 100);
    assert.ok(out.every((b) => b.numerator === 3 && b.denominator === 4));
  });
  it("folds a short tail of odd bars into the long section before it", () => {
    const bars = mk([...Array(20).fill(8), 4, 12]);
    const out = labelBars(bars, accentsFor(bars, () => 0), 100);
    assert.ok(out.every((b) => b.numerator === 4 && b.denominator === 4));
  });
  it("keeps a real mid-song change", () => {
    const bars = mk([...Array(12).fill(8), 14, 14, ...Array(12).fill(8)]);
    const out = labelBars(bars, accentsFor(bars, () => 0), 1000);
    assert.equal(out[12].numerator, 7);
  });
});
