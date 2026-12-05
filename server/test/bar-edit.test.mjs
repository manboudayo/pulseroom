// 小節ごとの確認・手直し：拍の時刻は変えず、小節のまとめ方だけを変える
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClient } from "./support/load-client.mjs";

const { barsFromGrid, meterRowsFromBars, splitBar, mergeBars, swapUnit, unitTwin } = await loadClient("src/lib/bar-edit.ts");
const { buildTimelineGrid } = await loadClient("src/lib/timeline-grid.ts");

const tempo = [{ startSec: 0, bpm: 120, bpmEnd: null }];
const rows = [{ startSec: 1, numerator: 4, denominator: 4 }];
const dur = 30;
const beatTimes = (r) => buildTimelineGrid(r.map((x, i) => (i === 0 ? { ...x, startSec: 0 } : x)), tempo, 1, dur).map((b) => b.timeSec);

test("bars list: 4 beats each from the first downbeat; rows round-trip", () => {
  const bars = barsFromGrid(rows, tempo, 1, dur);
  assert.ok(bars.length >= 14);
  assert.ok(Math.abs(bars[1].startSec - 3) < 1e-6);
  assert.equal(bars[0].beatTimes.length, 4);
  assert.deepEqual(meterRowsFromBars(bars), rows);
  assert.equal(unitTwin(4, 4), null);
  assert.deepEqual(unitTwin(3, 4), { numerator: 6, denominator: 8 });
});

test("splitting and merging change the grouping, never the beat times", () => {
  const bars = barsFromGrid(rows, tempo, 1, dur);
  const split = splitBar(bars, 2, 3); // bar 3 becomes 3 + 1 beats
  const splitRows = meterRowsFromBars(split);
  assert.equal(splitRows.length > 1, true);
  assert.ok(Math.abs(splitRows[1].startSec - bars[2].startSec) < 1e-9);
  assert.deepEqual(splitRows.slice(0, 3).map((r) => r.numerator), [4, 3, 1]);
  const a = beatTimes(rows), b = beatTimes(splitRows);
  assert.equal(a.length, b.length);
  a.forEach((t, i) => assert.ok(Math.abs(t - b[i]) < 1e-6, `beat ${i}`));
  const merged = mergeBars(split, 2); // back to 3+1 -> 4
  assert.deepEqual(meterRowsFromBars(merged), rows);
});

test("impossible edits leave the bars as they are", () => {
  const bars = barsFromGrid(rows, tempo, 1, dur);
  assert.deepEqual(splitBar(bars, 0, 4), bars);
  assert.deepEqual(splitBar(bars, 99, 1), bars);
  assert.deepEqual(mergeBars(bars, bars.length - 1), bars);
});

test("3/4 reads as 6/8 over the same duration", () => {
  const r3 = [{ startSec: 1, numerator: 3, denominator: 4 }];
  const bars = barsFromGrid(r3, tempo, 1, dur);
  const swapped = swapUnit(bars, 1);
  const out = meterRowsFromBars(swapped);
  assert.deepEqual(out.map((r) => `${r.numerator}/${r.denominator}`), ["3/4", "6/8", "3/4"]);
  const g = buildTimelineGrid([{ startSec: 0, numerator: 3, denominator: 4 }, { ...out[1] }, { ...out[2] }], tempo, 1, dur);
  const second = g.filter((x) => x.timeSec >= out[1].startSec - 1e-6 && x.timeSec < out[2].startSec - 1e-6);
  assert.equal(second.length, 6);
});
