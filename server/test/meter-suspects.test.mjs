// 「要確認」印：1拍の小節・1〜2小節だけの区間に印がつき、普通の区間にはつかない
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClient } from "./support/load-client.mjs";

const { suspectMeterRows } = await loadClient("src/lib/meter-suspects.ts");
const BPM = 162.010069;
const Q = 60 / BPM;
const tempoRows = [{ startSec: 0, bpm: BPM, bpmEnd: null }];
const at = (bars4) => Number((bars4 * 4 * Q).toFixed(6));

test("a 1/4 row and a two-bar 7/8 run are flagged, ordinary 4/4 runs are not", () => {
  const rows = {
    meterRows: [
      { startSec: 0, numerator: 4, denominator: 4 },
      { startSec: at(6), numerator: 7, denominator: 8 }, // 2 bars of 7/8 = 7 quarters
      { startSec: Number((at(6) + 7 * Q).toFixed(6)), numerator: 1, denominator: 4 },
      { startSec: Number((at(6) + 8 * Q).toFixed(6)), numerator: 4, denominator: 4 },
    ],
    tempoRows,
    firstDownbeatSec: 0,
  };
  const out = suspectMeterRows(rows, 60);
  assert.deepEqual([...out.keys()], [1, 2]);
});

test("the first row, the last row and long runs are never flagged; unknown duration flags nothing", () => {
  const rows = {
    meterRows: [
      { startSec: 0, numerator: 4, denominator: 4 },
      { startSec: at(8), numerator: 7, denominator: 8 }, // 8 bars of 7/8
      { startSec: Number((at(8) + 14 * Q).toFixed(6)), numerator: 4, denominator: 4 },
    ],
    tempoRows,
    firstDownbeatSec: 0,
  };
  assert.equal(suspectMeterRows(rows, 60).size, 0);
  assert.equal(suspectMeterRows(rows, null).size, 0);
});
