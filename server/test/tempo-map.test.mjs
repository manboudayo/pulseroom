import test from 'node:test';
import assert from 'node:assert/strict';

import {
  estimateLocalTempos,
  segmentTempoMap,
  buildTempoMap,
} from '../tempo-map.mjs';

/**
 * 指定テンポの合成オンセットを生成する。
 *
 * strength = 1
 * sampleIndex = Math.round(timeSec * 48000)
 *
 * @param {number} bpm
 * @param {number} durationSec
 * @param {number} startSec
 * @returns {Array}
 */
function generateOnsets(bpm, durationSec, startSec = 0) {
  const onsets = [];
  const beatInterval = 60 / bpm;

  for (
    let timeSec = startSec;
    timeSec < startSec + durationSec;
    timeSec += beatInterval
  ) {
    onsets.push({
      timeSec,
      sampleIndex: Math.round(timeSec * 48000),
      strength: 1,
    });
  }

  return onsets;
}

/**
 * 前半と後半でテンポが異なるオンセットを生成する。
 */
function generateVariableOnsets() {
  return [
    ...generateOnsets(100, 30, 0),
    ...generateOnsets(140, 30, 30),
  ];
}

test('一定テンポ120 BPMを正しく推定する', () => {
  const onsets = generateOnsets(120, 60);

  const result = buildTempoMap(onsets);

  assert.equal(result.isVariable, false);
  assert.equal(result.segments.length, 1);

  assert.ok(
    Math.abs(result.segments[0].bpm - 120) <= 0.5,
    `Expected approximately 120 BPM, got ${result.segments[0].bpm}`
  );

  assert.ok(
    result.segments[0].confidence >= 0 &&
    result.segments[0].confidence <= 1
  );
});

test('100 BPMから140 BPMへの変化を検出する', () => {
  const onsets = generateVariableOnsets();

  const result = buildTempoMap(onsets);

  assert.equal(result.isVariable, true);
  assert.equal(result.segments.length, 2);

  const [first, second] = result.segments;

  assert.ok(
    Math.abs(first.bpm - 100) <= 1.5,
    `Expected approximately 100 BPM, got ${first.bpm}`
  );

  assert.ok(
    Math.abs(second.bpm - 140) <= 1.5,
    `Expected approximately 140 BPM, got ${second.bpm}`
  );

  assert.ok(
    Math.abs(first.endSec - 30) <= 4,
    `Expected boundary near 30 sec, got ${first.endSec}`
  );

  // 区間は重ならず連続していること
  assert.equal(first.endSec, second.startSec);
});

test('小数テンポ128.4 BPMを丸めずに推定する', () => {
  const onsets = generateOnsets(128.4, 60);

  const result = buildTempoMap(onsets);

  assert.equal(result.segments.length, 1);

  const bpm = result.segments[0].bpm;

  assert.ok(
    Math.abs(bpm - 128.4) <= 0.3,
    `Expected approximately 128.4 BPM, got ${bpm}`
  );

  assert.notEqual(bpm, Math.round(bpm));
});

test('空配列を渡しても例外を投げない', () => {
  assert.doesNotThrow(() => {
    const result = buildTempoMap([]);

    assert.deepEqual(result, {
      segments: [],
      isVariable: false,
    });
  });

  assert.deepEqual(estimateLocalTempos([]), []);
  assert.deepEqual(segmentTempoMap([]), []);
});

test('NaNを含む入力を渡しても例外を投げない', () => {
  const invalidOnsets = [
    {
      timeSec: 0,
      sampleIndex: 0,
      strength: 1,
    },
    {
      timeSec: NaN,
      sampleIndex: 24000,
      strength: 1,
    },
  ];

  assert.doesNotThrow(() => {
    const result = buildTempoMap(invalidOnsets);

    assert.deepEqual(result, {
      segments: [],
      isVariable: false,
    });
  });

  assert.deepEqual(
    estimateLocalTempos(invalidOnsets),
    []
  );
});

test('時刻順でない入力でも推定結果が変わらない', () => {
  const sorted = generateOnsets(120, 60);

  const shuffled = [...sorted].reverse();

  const normalResult = buildTempoMap(sorted);
  const shuffledResult = buildTempoMap(shuffled);

  assert.deepEqual(
    shuffledResult,
    normalResult
  );
});

test('不正な時刻やサンプル位置を拒否する', () => {
  const invalidCases = [
    [{ timeSec: -1, sampleIndex: 0, strength: 1 }],
    [{ timeSec: 0, sampleIndex: -1, strength: 1 }],
    [{ timeSec: Infinity, sampleIndex: 0, strength: 1 }],
    [{ timeSec: 0, sampleIndex: 0.5, strength: 1 }],
    [{ timeSec: 0, sampleIndex: 0, strength: NaN }],
    [null],
    [undefined],
  ];

  for (const input of invalidCases) {
    assert.doesNotThrow(() => {
      const result = buildTempoMap(input);

      assert.deepEqual(result, {
        segments: [],
        isVariable: false,
      });
    });
  }
});

test('局所テンポ推定で窓ごとの結果を返す', () => {
  const onsets = generateOnsets(120, 30);

  const result = estimateLocalTempos(onsets, {
    windowSec: 8,
    hopSec: 2,
  });

  assert.ok(result.length > 1);

  for (const window of result) {
    assert.ok(window.startSec < window.endSec);

    if (window.bpm !== null) {
      assert.ok(
        Math.abs(window.bpm - 120) <= 0.5
      );

      assert.ok(
        window.confidence >= 0 &&
        window.confidence <= 1
      );
    }
  }
});

test('隣接するテンポ区間を統合する', () => {
  const localTempos = [
    {
      startSec: 0,
      endSec: 8,
      bpm: 120,
      confidence: 0.8,
    },
    {
      startSec: 2,
      endSec: 10,
      bpm: 121,
      confidence: 0.9,
    },
    {
      startSec: 4,
      endSec: 12,
      bpm: 120.5,
      confidence: 0.7,
    },
  ];

  const result = segmentTempoMap(localTempos);

  assert.equal(result.length, 1);

  assert.ok(
    Math.abs(result[0].bpm - 120.5) < 1
  );
});

test('confidenceが0の窓をテンポ区間に含めない', () => {
  const localTempos = [
    {
      startSec: 0,
      endSec: 8,
      bpm: 120,
      confidence: 0.8,
    },
    {
      startSec: 2,
      endSec: 10,
      bpm: null,
      confidence: 0,
    },
  ];

  const result = segmentTempoMap(localTempos);

  assert.equal(result.length, 1);
  assert.equal(result[0].bpm, 120);
});

test('短い区間を近いテンポの隣接区間に吸収する', () => {
  const localTempos = [
    {
      startSec: 0,
      endSec: 10,
      bpm: 100,
      confidence: 1,
    },
    {
      startSec: 10,
      endSec: 14,
      bpm: 102,
      confidence: 1,
    },
    {
      startSec: 14,
      endSec: 24,
      bpm: 140,
      confidence: 1,
    },
  ];

  const result = segmentTempoMap(localTempos, {
    changeThresholdBpm: 3,
    minSegmentSec: 8,
  });

  assert.equal(result.length, 2);

  assert.equal(result[0].startSec, 0);
  assert.equal(result[0].endSec, 14);

  assert.equal(result[1].startSec, 14);
  assert.equal(result[1].endSec, 24);
});
