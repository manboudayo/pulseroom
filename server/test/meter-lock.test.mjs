// 拍子を曲全体で1つにまとめる
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadClient } from "./support/load-client.mjs";

const { lockMeter } = await loadClient("src/lib/meter-lock.ts");

test("many meter rows become one row at the first row's start; no rows stay no rows", () => {
  const rows = [
    { startSec: 3.176803, numerator: 4, denominator: 4 },
    { startSec: 136.697267, numerator: 7, denominator: 8 },
    { startSec: 140.500065, numerator: 4, denominator: 4 },
  ];
  assert.deepEqual(lockMeter(rows, { numerator: 4, denominator: 4 }), [{ startSec: 3.176803, numerator: 4, denominator: 4 }]);
  assert.deepEqual(lockMeter([], { numerator: 4, denominator: 4 }), []);
  assert.equal(rows.length, 3, "the input is not changed");
});
