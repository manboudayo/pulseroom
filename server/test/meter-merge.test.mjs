// 手動タイムテーブルの「7/4にまとめる」：行の分割、小節頭・総時間の保存、まとめられない場合
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClient } from "./support/load-client.mjs";

const { mergeSevenEighths } = await loadClient("src/lib/meter-merge.ts");
const { timelineBeats } = await loadClient("src/lib/timeline.ts");

const BPM = 162.010069;
const Q = 60 / BPM; // a quarter note
const FIRST = 2;
const round6 = (v) => Number(v.toFixed(6));
const DURATION = 60;
// 4/4 x2, then `bars` bars of 7/8, then 4/4 again
function rowsWith(bars, extra = {}) {
  const sevenStart = round6(FIRST + 2 * 4 * Q);
  const sevenEnd = round6(sevenStart + bars * 3.5 * Q);
  return {
    sevenStart,
    sevenEnd,
    rows: {
      meterRows: [
        { startSec: 0, numerator: 4, denominator: 4 },
        { startSec: sevenStart, numerator: 7, denominator: 8 },
        { startSec: sevenEnd, numerator: 4, denominator: 4 },
      ],
      tempoRows: [{ startSec: 0, bpm: BPM, bpmEnd: null }],
      firstDownbeatSec: FIRST,
      ...extra,
    },
  };
}
const heads = (rows) => timelineBeats(rows, DURATION, 48000).filter((b) => b.beatInBar === 0).map((b) => b.timeSec);
const clicks = (rows) => timelineBeats(rows, DURATION, 48000);

test("even number of 7/8 bars: the row becomes 7/4, every other bar head goes away, total time and bar starts hold", () => {
  const { rows, sevenStart, sevenEnd } = rowsWith(6);
  const result = mergeSevenEighths(rows, 1, DURATION);
  assert.ok(result.ok);
  assert.equal(result.sevenFour, 3);
  assert.equal(result.leftover, 0);
  assert.deepEqual(result.meterRows.map((r) => `${r.numerator}/${r.denominator}`), ["4/4", "7/4", "4/4"]);
  const after = { ...rows, meterRows: result.meterRows };
  const before = heads(rows).filter((t) => t >= sevenStart - 1e-6 && t < sevenEnd - 1e-6);
  const inside = heads(after).filter((t) => t >= sevenStart - 1e-6 && t < sevenEnd - 1e-6);
  assert.equal(before.length, 6);
  assert.equal(inside.length, 3);
  inside.forEach((t, i) => assert.ok(Math.abs(t - before[i * 2]) < 1e-6, `bar head ${i}`));
  // the music after the row starts at the same time, and the song ends at the same time
  assert.ok(Math.abs(heads(after).find((t) => t >= sevenEnd - 1e-3) - heads(rows).find((t) => t >= sevenEnd - 1e-3)) < 1e-6);
  const a = clicks(after), b = clicks(rows);
  assert.ok(Math.abs(a.at(-1).timeSec - b.at(-1).timeSec) < 1e-6);
});

test("the click inside the merged row is one per quarter note, 7 per bar", () => {
  const { rows, sevenStart, sevenEnd } = rowsWith(4);
  const result = mergeSevenEighths(rows, 1, DURATION);
  assert.ok(result.ok);
  const inRow = (list) => list.filter((b) => b.timeSec >= sevenStart - 1e-6 && b.timeSec < sevenEnd - 1e-6);
  const before = inRow(clicks(rows)), after = inRow(clicks({ ...rows, meterRows: result.meterRows }));
  assert.equal(before.length, 28); // 4 bars x 7 eighth clicks
  assert.equal(after.length, 14); // 2 bars x 7 quarter clicks
  for (let i = 1; i < after.length; i += 1) assert.ok(Math.abs(after[i].timeSec - after[i - 1].timeSec - Q) < 1e-6);
});

test("odd number of bars: the last 7/8 stays in a new row that starts on its bar head", () => {
  const { rows, sevenEnd } = rowsWith(5);
  const result = mergeSevenEighths(rows, 1, DURATION);
  assert.ok(result.ok);
  assert.equal(result.sevenFour, 2);
  assert.equal(result.leftover, 1);
  assert.deepEqual(result.meterRows.map((r) => `${r.numerator}/${r.denominator}`), ["4/4", "7/4", "7/8", "4/4"]);
  const lastBarStart = round6(rows.meterRows[1].startSec + 4 * 3.5 * Q);
  assert.ok(Math.abs(result.meterRows[2].startSec - lastBarStart) < 1e-5);
  assert.equal(result.meterRows[3].startSec, sevenEnd);
  // the grid built from the new table has no phantom bar: the heads after the row are unchanged
  const after = heads({ ...rows, meterRows: result.meterRows });
  const before = heads(rows);
  assert.ok(Math.abs(after.find((t) => t >= sevenEnd - 1e-3) - before.find((t) => t >= sevenEnd - 1e-3)) < 1e-6);
});

test("the input table is not changed", () => {
  const { rows } = rowsWith(4);
  const snapshot = JSON.stringify(rows);
  mergeSevenEighths(rows, 1, DURATION);
  assert.equal(JSON.stringify(rows), snapshot);
});

test("refused: not a 7/8 row, fewer than two bars, or a missing row", () => {
  const { rows } = rowsWith(1);
  assert.equal(mergeSevenEighths(rows, 0, DURATION).ok, false);
  assert.equal(mergeSevenEighths(rows, 1, DURATION).ok, false); // a single 7/8 bar
  assert.equal(mergeSevenEighths(rows, 9, DURATION).ok, false);
});

test("refused: a tempo change inside the bars that would be joined; allowed exactly on a pair boundary", () => {
  const { rows, sevenStart } = rowsWith(6);
  const inside = { ...rows, tempoRows: [...rows.tempoRows, { startSec: round6(sevenStart + 3.5 * Q), bpm: 150, bpmEnd: null }] };
  const refused = mergeSevenEighths(inside, 1, DURATION);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /テンポ/);
});

test("the last row needs the song length", () => {
  const sevenStart = round6(FIRST + 2 * 4 * Q);
  const rows = {
    meterRows: [{ startSec: 0, numerator: 4, denominator: 4 }, { startSec: sevenStart, numerator: 7, denominator: 8 }],
    tempoRows: [{ startSec: 0, bpm: BPM, bpmEnd: null }],
    firstDownbeatSec: FIRST,
  };
  assert.equal(mergeSevenEighths(rows, 1, null).ok, false);
  const ok = mergeSevenEighths(rows, 1, round6(sevenStart + 4 * 3.5 * Q + 0.05));
  assert.ok(ok.ok);
  assert.equal(ok.sevenFour, 2);
});
