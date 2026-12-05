// テンポを曲全体で一定にまとめる
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClient } from "./support/load-client.mjs";

const { lockTempo } = await loadClient("src/lib/tempo-lock.ts");

test("many tempo rows become one row at the first row's start with the time-weighted mean", () => {
  const rows = [
    { startSec: 0.2, bpm: 100, bpmEnd: null },
    { startSec: 10.2, bpm: 110, bpmEnd: 120 },
    { startSec: 20.2, bpm: 100, bpmEnd: null },
  ];
  const out = lockTempo(rows, 30.2);
  assert.equal(out.length, 1);
  assert.equal(out[0].startSec, 0.2);
  assert.equal(out[0].bpmEnd, null);
  assert.ok(Math.abs(out[0].bpm - (100 * 10 + 115 * 10 + 100 * 10) / 30) < 1e-4);
  assert.equal(rows.length, 3, "the input is not changed");
});

test("no rows stay no rows; one row keeps its tempo", () => {
  assert.deepEqual(lockTempo([], 100), []);
  assert.deepEqual(lockTempo([{ startSec: 0, bpm: 162.01, bpmEnd: null }], 100), [{ startSec: 0, bpm: 162.01, bpmEnd: null }]);
});
