import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildTimelineGrid,
} from '../../src/lib/timeline-grid.ts';
const meter44 = [
  {
    startSec: 0,
    numerator: 4,
    denominator: 4,
  },
];
function approx(
  actual,
  expected,
  tolerance = 1e-9,
) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}
test('4/4・120 BPM・10秒: 0.5秒間隔で小節番号と拍番号が進む', () => {
  const beats = buildTimelineGrid(
    meter44,
    [
      {
        startSec: 0,
        bpm: 120,
        bpmEnd: null,
      },
    ],
    0,
    10,
  );
  // 10秒ちょうどの拍も含める。
  assert.equal(beats.length, 21);
  for (let index = 0; index < beats.length; index += 1) {
    approx(beats[index].timeSec, index * 0.5);
    assert.equal(
      beats[index].bar,
      Math.floor(index / 4) + 1,
    );
    assert.equal(
      beats[index].beatInBar,
      (index % 4) + 1,
    );
    assert.equal(
      beats[index].accent,
      index % 4 === 0,
    );
    assert.equal(beats[index].unit, 4);
  }
});
test('4/4から4秒で7/8へ: 次の小節頭から8分音符単位に切り替わる', () => {
  const beats = buildTimelineGrid(
    [
      {
        startSec: 0,
        numerator: 4,
        denominator: 4,
      },
      {
        startSec: 4,
        numerator: 7,
        denominator: 8,
      },
    ],
    [
      {
        startSec: 0,
        bpm: 120,
        bpmEnd: null,
      },
    ],
    0,
    8,
  );
  const changeIndex = beats.findIndex(
    (beat) => beat.timeSec >= 4 - 1e-10,
  );
  assert.ok(changeIndex >= 0);
  approx(beats[changeIndex].timeSec, 4);
  // 120 BPMの4/4では1小節2秒なので、4秒地点は3小節目。
  assert.equal(beats[changeIndex].bar, 3);
  assert.equal(beats[changeIndex].beatInBar, 1);
  assert.equal(beats[changeIndex].unit, 8);
  const sevenEight = beats.slice(changeIndex);
  for (let index = 1; index < sevenEight.length; index += 1) {
    approx(
      sevenEight[index].timeSec -
        sevenEight[index - 1].timeSec,
      0.25,
    );
  }
  // 7つの8分音符で1小節1.75秒。
  approx(
    sevenEight[7].timeSec - sevenEight[0].timeSec,
    1.75,
  );
  assert.equal(sevenEight[7].bar, 4);
  assert.equal(sevenEight[7].beatInBar, 1);
});
test('100 BPMから10秒で140 BPMへ段差変化: 積分位相を保って間隔が切り替わる', () => {
  const beats = buildTimelineGrid(
    meter44,
    [
      {
        startSec: 0,
        bpm: 100,
        bpmEnd: null,
      },
      {
        startSec: 10,
        bpm: 140,
        bpmEnd: null,
      },
    ],
    0,
    15,
  );
  const beforeBoundary = beats.filter(
    (beat) => beat.timeSec < 10,
  );
  const afterBoundary = beats.filter(
    (beat) => beat.timeSec > 10,
  );
  assert.ok(beforeBoundary.length > 0);
  assert.ok(afterBoundary.length > 0);
  for (
    let index = 1;
    index < beforeBoundary.length;
    index += 1
  ) {
    approx(
      beforeBoundary[index].timeSec -
        beforeBoundary[index - 1].timeSec,
      0.6,
    );
  }
  // 9.6秒の次の拍は、10秒までの残り0.4秒分を
  // 100 BPMで積分し、残り1/3拍を140 BPMで進めた位置。
  const expectedFirstAfter =
    10 + (1 / 3) * (60 / 140);
  approx(
    afterBoundary[0].timeSec,
    expectedFirstAfter,
  );
  for (
    let index = 1;
    index < afterBoundary.length;
    index += 1
  ) {
    approx(
      afterBoundary[index].timeSec -
        afterBoundary[index - 1].timeSec,
      60 / 140,
    );
  }
});
test('220から247 BPMへ60秒で直線加速: 積分に沿った拍数と終端間隔', () => {
  const durationSec = 60;
  const beats = buildTimelineGrid(
    meter44,
    [
      {
        startSec: 0,
        bpm: 220,
        bpmEnd: 247,
      },
      {
        startSec: 60,
        bpm: 247,
        bpmEnd: null,
      },
    ],
    0,
    62,
  );
  // BPMが時間に対して直線なので、
  // 60秒間の積分拍数は平均BPM×時間/60。
  const integratedQuarterBeats =
    ((220 + 247) / 2) * durationSec / 60;
  const beatsThroughRamp = beats.filter(
    (beat) => beat.timeSec <= durationSec,
  );
  assert.ok(
    Math.abs(
      beatsThroughRamp.length -
        (Math.floor(integratedQuarterBeats) + 1),
    ) <= 1,
  );
  // 60秒以降は247 BPM一定。
  const afterRamp = beats.filter(
    (beat) => beat.timeSec >= 60,
  );
  assert.ok(afterRamp.length >= 2);
  approx(
    afterRamp[1].timeSec - afterRamp[0].timeSec,
    60 / 247,
    1e-6,
  );
  assert.ok(beats.at(-1).timeSec <= 62);
});
test('firstDownbeatSec=0.3: 最初の拍を指定時刻に置く', () => {
  const beats = buildTimelineGrid(
    meter44,
    [
      {
        startSec: 0,
        bpm: 120,
        bpmEnd: null,
      },
    ],
    0.3,
    2,
  );
  assert.ok(beats.length > 0);
  assert.equal(beats[0].timeSec, 0.3);
});
test('不正入力では例外を投げず空配列を返す', () => {
  const invalidCases = [
    [
      [],
      [{ startSec: 0, bpm: 120, bpmEnd: null }],
      0,
      10,
    ],
    [
      [{ startSec: 0, numerator: 4, denominator: 3 }],
      [{ startSec: 0, bpm: 120, bpmEnd: null }],
      0,
      10,
    ],
    [
      meter44,
      [],
      0,
      10,
    ],
    [
      meter44,
      [{ startSec: 0, bpm: 0, bpmEnd: null }],
      0,
      10,
    ],
    [
      meter44,
      [{ startSec: 0, bpm: 120, bpmEnd: -1 }],
      0,
      10,
    ],
    [
      meter44,
      [{ startSec: 1, bpm: 120, bpmEnd: null }],
      0,
      10,
    ],
    [
      meter44,
      [{ startSec: 0, bpm: 120, bpmEnd: null }],
      -1,
      10,
    ],
    [
      meter44,
      [{ startSec: 0, bpm: 120, bpmEnd: null }],
      0,
      -1,
    ],
    [
      [
        { startSec: 0, numerator: 4, denominator: 4 },
        { startSec: 0, numerator: 3, denominator: 4 },
      ],
      [{ startSec: 0, bpm: 120, bpmEnd: null }],
      0,
      10,
    ],
  ];
  for (const args of invalidCases) {
    assert.doesNotThrow(() => {
      assert.deepEqual(
        buildTimelineGrid(...args),
        [],
      );
    });
  }
});

test('拍子行の開始が小数6桁に丸められて小節頭より1µs遅れても、余分な小節を作らない', () => {
  const bpm = 162.010069;
  const quarter = 60 / bpm;
  const first = 10.123456789;
  const trueBoundary = first + 7 * quarter; // 7/8 の2小節ぶん＝7拍
  for (const rowStart of [Math.floor(trueBoundary * 1e6) / 1e6, Math.ceil(trueBoundary * 1e6) / 1e6]) {
    const grid = buildTimelineGrid(
      [
        { startSec: 0, numerator: 7, denominator: 8 },
        { startSec: rowStart, numerator: 4, denominator: 4 },
      ],
      [{ startSec: 0, bpm, bpmEnd: null }],
      first,
      first + 7 * quarter + 8 * quarter,
    );
    const heads = grid.filter((b) => b.beatInBar === 1);
    // 7/8, 7/8, then 4/4 right at the boundary (not one more 7/8 first)
    assert.deepEqual(heads.slice(0, 4).map((b) => b.unit), [8, 8, 4, 4]);
    approx(heads[2].timeSec, trueBoundary, 1e-6);
    approx(heads[3].timeSec - heads[2].timeSec, 4 * quarter, 1e-6);
  }
});
