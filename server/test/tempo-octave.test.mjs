import test from 'node:test';
import assert from 'node:assert/strict';
import {
  foldToReference,
  stabilizeTempoSegments,
} from '../tempo-octave.mjs';
function makeSegments(entries, startSec = 0) {
  let cursor = startSec;
  return entries.map(({ bpm, durationSec, confidence = 0.9 }) => {
    const segment = {
      startSec: cursor,
      endSec: cursor + durationSec,
      bpm,
      confidence,
    };
    cursor = segment.endSec;
    return segment;
  });
}
test('実データ例: 倍・半分の誤りと短い外れ区間を整理して1区間にする', () => {
  const bpms = [
    195.7, 157.1, 97.4, 196.4, 100.1,
    197.6, 142.8, 190.1, 100.7, 194.8,
  ];
  // 157.1 は倍率候補で許容範囲に入らない値。142.8 は1.5倍の214.2へ
  // 畳まれるが、どちらも短い区間として吸収されることを確認する。
  // 他の区間も8秒未満にし、最終的に全体が1区間へまとまる条件にする。
  const durations = [4, 2, 4, 4, 4, 4, 2, 4, 4, 4];
  const input = makeSegments(
    bpms.map((bpm, index) => ({ bpm, durationSec: durations[index] })),
  );
  const result = stabilizeTempoSegments(input, { referenceBpm: 196 });
  assert.equal(result.length, 1);
  assert.ok(Math.abs(result[0].bpm - 196) <= 2, `actual BPM: ${result[0].bpm}`);
  assert.equal(result[0].startSec, input[0].startSec);
  assert.equal(result[0].endSec, input.at(-1).endSec);
});
test('本当のテンポ変化: 120から150への変化と境界を保持する', () => {
  const input = makeSegments([
    { bpm: 120, durationSec: 30 },
    { bpm: 150, durationSec: 30 },
  ]);
  const result = stabilizeTempoSegments(input, { referenceBpm: 135 });
  assert.equal(result.length, 2);
  assert.equal(result[0].bpm, 120);
  assert.equal(result[1].bpm, 150);
  assert.equal(result[0].endSec, 30);
  assert.equal(result[1].startSec, 30);
  assert.deepEqual(result.map((segment) => segment.folded), [false, false]);
});
test('小さな恋のうた型: 2%を超えるテンポ差を6区間のまま保持する', () => {
  const input = makeSegments([
    { bpm: 220, durationSec: 20 },
    { bpm: 230, durationSec: 20 },
    { bpm: 240, durationSec: 20 },
    { bpm: 230, durationSec: 10 },
    { bpm: 247, durationSec: 15 },
    { bpm: 240, durationSec: 20 },
  ]);
  const result = stabilizeTempoSegments(input, { referenceBpm: 230 });
  assert.equal(result.length, 6);
  assert.deepEqual(result.map((segment) => segment.bpm), [220, 230, 240, 230, 247, 240]);
  assert.deepEqual(
    result.map((segment) => [segment.startSec, segment.endSec]),
    input.map((segment) => [segment.startSec, segment.endSec]),
  );
  assert.ok(result.every((segment) => segment.folded === false));
});
test('3拍の取り違え: factor 3で64 BPMを192 BPMへ畳む', () => {
  assert.equal(foldToReference(64, 192), 192);
  // 196基準では142.8×1.5=214.2が±12%以内なので、これは畳み込み対象。
  assert.ok(Math.abs(foldToReference(142.8, 196) - 214.2) < 1e-10);
  const input = makeSegments([
    { bpm: 192, durationSec: 12 },
    { bpm: 64, durationSec: 12 },
    { bpm: 128, durationSec: 12 },
    { bpm: 192, durationSec: 12 },
  ]);
  const result = stabilizeTempoSegments(input, { referenceBpm: 192 });
  assert.equal(result.length, 1);
  assert.ok(Math.abs(result[0].bpm - 192) < 1e-9);
  assert.equal(result[0].folded, true);
});
test('3秒だけの短い外れ値区間を、BPMが近い隣へ吸収する', () => {
  const input = makeSegments([
    { bpm: 120, durationSec: 12 },
    { bpm: 128, durationSec: 3 },
    { bpm: 121, durationSec: 12 },
  ]);
  const result = stabilizeTempoSegments(input, { referenceBpm: 120 });
  assert.equal(result.length, 1);
  assert.ok(Math.abs(result[0].bpm - (120 * 12 + 128 * 3 + 121 * 12) / 27) < 0.01);
  assert.equal(result[0].startSec, 0);
  assert.equal(result[0].endSec, 27);
});
test('foldToReferenceは元のBPMが基準の±25%以内なら変えない', () => {
  assert.equal(foldToReference(150, 135), 150);
  assert.equal(foldToReference(120, 135), 120);
});
test('不正入力では例外を投げず空配列を返す', () => {
  const invalidInputs = [
    null,
    {},
    [
      { startSec: 0, endSec: 2, bpm: 120, confidence: 0.9 },
      { startSec: 3, endSec: 5, bpm: 120, confidence: 0.9 },
    ],
    [{ startSec: 0, endSec: 0, bpm: 120, confidence: 0.9 }],
    [{ startSec: 0, endSec: 2, bpm: -120, confidence: 0.9 }],
    [{ startSec: 0, endSec: 2, bpm: 120, confidence: 1.1 }],
  ];
  for (const input of invalidInputs) {
    assert.doesNotThrow(() => {
      assert.deepEqual(
        stabilizeTempoSegments(input, { referenceBpm: 120 }),
        [],
      );
    });
  }
  assert.doesNotThrow(() => foldToReference(NaN, 120));
  assert.doesNotThrow(() => foldToReference(120, 120, null));
  assert.doesNotThrow(() => stabilizeTempoSegments([], null));
  assert.equal(foldToReference(NaN, 120), NaN);
  assert.doesNotThrow(() => stabilizeTempoSegments([], { referenceBpm: 0 }));
  assert.deepEqual(stabilizeTempoSegments([], { referenceBpm: 0 }), []);
});
