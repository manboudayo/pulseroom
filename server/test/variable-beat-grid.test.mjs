import test from 'node:test';
import assert from 'node:assert/strict';
import { buildVariableBeatGrid } from '../variable-beat-grid.mjs';
const closeTo = (actual, expected, tolerance = 1e-9) => {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
};
test('120 BPM for 10 seconds produces 20 evenly spaced beats', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 10, bpm: 120, confidence: 0.9 }],
    durationSec: 10,
  });
  assert.equal(beats.length, 20);
  assert.equal(beats[0].timeSec, 0);
  for (let i = 1; i < beats.length; i += 1) {
    closeTo(beats[i].timeSec - beats[i - 1].timeSec, 0.5);
  }
  assert.ok(beats.every((beat) => beat.timeSec < 10));
});
test('tempo changes from 100 BPM to 140 BPM without resetting beat phase', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 0, endSec: 10, bpm: 100, confidence: 0.8 },
      { startSec: 10, endSec: 20, bpm: 140, confidence: 0.95 },
    ],
    durationSec: 20,
  });
  const intervals = beats.slice(1).map(
    (beat, i) => beat.timeSec - beats[i].timeSec,
  );
  const newBeatInterval = 60 / 140;
  const crossingIndex = intervals.findIndex(
    (interval, i) =>
      beats[i].timeSec < 10 && beats[i + 1].timeSec > 10,
  );
  assert.notEqual(
    crossingIndex,
    -1,
    'expected one beat interval to cross 10 seconds',
  );
  for (let i = 0; i < intervals.length; i += 1) {
    if (i < crossingIndex) {
      closeTo(intervals[i], 0.6);
    } else if (i > crossingIndex) {
      closeTo(intervals[i], newBeatInterval);
    }
  }
  assert.ok(intervals[crossingIndex] > newBeatInterval);
  assert.ok(intervals[crossingIndex] < 0.6);
  assert.equal(beats.find((beat) => beat.timeSec > 10).bpm, 140);
  assert.equal(beats.find((beat) => beat.timeSec > 10).confidence, 0.95);
});
test('a crossing beat preserves one complete beat of integrated phase', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 0, endSec: 10, bpm: 100, confidence: 0.8 },
      { startSec: 10, endSec: 20, bpm: 140, confidence: 0.95 },
    ],
    durationSec: 20,
  });
  const before = beats.find((beat, i) =>
    i < beats.length - 1 &&
    beat.timeSec < 10 &&
    beats[i + 1].timeSec > 10,
  );
  assert.ok(before, 'expected a beat interval crossing the tempo boundary');
  const after = beats[beats.indexOf(before) + 1];
  const phaseBeforeBoundary =
    (10 - before.timeSec) / (60 / 100);
  const phaseAfterBoundary =
    (after.timeSec - 10) / (60 / 140);
  closeTo(phaseBeforeBoundary + phaseAfterBoundary, 1);
});
test('beatInBar and bar wrap correctly with four beats per bar', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 10, bpm: 120, confidence: 1 }],
    durationSec: 3,
  });
  assert.deepEqual(
    beats.map(({ beatInBar, bar }) => [beatInBar, bar]),
    [
      [0, 0],
      [1, 0],
      [2, 0],
      [3, 0],
      [0, 1],
      [1, 1],
    ],
  );
});
test('beatInBar and bar wrap correctly with three beats per bar', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 10, bpm: 120, confidence: 1 }],
    durationSec: 3.5,
    beatsPerBar: 3,
  });
  assert.deepEqual(
    beats.map(({ beatInBar, bar }) => [beatInBar, bar]),
    [
      [0, 0],
      [1, 0],
      [2, 0],
      [0, 1],
      [1, 1],
      [2, 1],
      [0, 2],
    ],
  );
});
test('firstBeatSec is used as the first beat and no earlier beats are emitted', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 10, bpm: 120, confidence: 1 }],
    firstBeatSec: 0.25,
    durationSec: 2,
  });
  assert.equal(beats[0].timeSec, 0.25);
  assert.ok(beats.every((beat) => beat.timeSec >= 0.25));
});
test('extends the first and last segment tempos beyond their ranges', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 2, endSec: 3, bpm: 120, confidence: 0.7 },
      { startSec: 3, endSec: 4, bpm: 60, confidence: 0.9 },
    ],
    firstBeatSec: 0,
    durationSec: 6,
  });
  assert.equal(beats[0].timeSec, 0);
  assert.equal(beats[0].bpm, 120);
  assert.equal(beats[0].confidence, 0.7);
  assert.equal(beats.at(-1).bpm, 60);
});
test('sampleIndex is rounded from timeSec and sampleRate', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 2, bpm: 120, confidence: 1 }],
    firstBeatSec: 0.00002,
    durationSec: 1,
    sampleRate: 48000,
  });
  assert.equal(
    beats[0].sampleIndex,
    Math.round(0.00002 * 48000),
  );
});
test('returns an empty array for empty or invalid input without throwing', () => {
  const invalidCases = [
    {
      segments: [],
      durationSec: 10,
    },
    {
      segments: [
        { startSec: 0, endSec: 10, bpm: 0, confidence: 1 },
      ],
      durationSec: 10,
    },
    {
      segments: [
        { startSec: 0, endSec: 10, bpm: Number.NaN, confidence: 1 },
      ],
      durationSec: 10,
    },
    {
      segments: [
        { startSec: 0, endSec: 10, bpm: 120, confidence: 1 },
      ],
      durationSec: -1,
    },
  ];
  for (const input of invalidCases) {
    assert.doesNotThrow(() => {
      assert.deepEqual(buildVariableBeatGrid(input), []);
    });
  }
});
test('stops at maxBeats', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 100, bpm: 120, confidence: 1 }],
    durationSec: 100,
    maxBeats: 3,
  });
  assert.equal(beats.length, 3);
  assert.deepEqual(
    beats.map((beat) => beat.timeSec),
    [0, 0.5, 1],
  );
});
test('rejects malformed or overlapping tempo maps', () => {
  assert.deepEqual(
    buildVariableBeatGrid({
      segments: [{ startSec: 0, endSec: 0, bpm: 120, confidence: 1 }],
      durationSec: 5,
    }),
    [],
  );
  assert.deepEqual(
    buildVariableBeatGrid({
      segments: [
        { startSec: 0, endSec: 2, bpm: 120, confidence: 1 },
        { startSec: 1, endSec: 3, bpm: 100, confidence: 1 },
      ],
      durationSec: 5,
    }),
    [],
  );
});

test('a gap between segments keeps the previous tempo until the next segment starts', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 0, endSec: 2, bpm: 120, confidence: 1 },
      { startSec: 3, endSec: 5, bpm: 60, confidence: 0.5 },
    ],
    durationSec: 5,
  });
  assert.deepEqual(beats.map((b) => [b.timeSec, b.bpm]), [[0, 120], [0.5, 120], [1, 120], [1.5, 120], [2, 120], [2.5, 120], [3, 60], [4, 60]]);
});

test('rounding noise between segments (0.1 + 0.2 vs 0.3) does not empty the grid', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 0, endSec: 0.1 + 0.2, bpm: 120, confidence: 1 },
      { startSec: 0.3, endSec: 2, bpm: 120, confidence: 1 },
    ],
    durationSec: 1,
  });
  assert.equal(beats.length, 2);
});

test('null, undefined and non-object options return [] without throwing', () => {
  for (const input of [null, undefined, 42, 'x']) {
    assert.deepEqual(buildVariableBeatGrid(input), []);
  }
});

test('a beat exactly on a boundary belongs to the new tempo', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 0, endSec: 1, bpm: 120, confidence: 1 },
      { startSec: 1, endSec: 3, bpm: 60, confidence: 1 },
    ],
    durationSec: 3,
  });
  assert.deepEqual(beats.map((b) => [b.timeSec, b.bpm]), [[0, 120], [0.5, 120], [1, 60], [2, 60]]);
});

test('several boundaries inside one beat consume exactly one beat of phase', () => {
  const beats = buildVariableBeatGrid({
    segments: [
      { startSec: 0, endSec: 0.1, bpm: 60, confidence: 1 },
      { startSec: 0.1, endSec: 0.2, bpm: 120, confidence: 1 },
      { startSec: 0.2, endSec: 5, bpm: 240, confidence: 1 },
    ],
    durationSec: 1,
  });
  // 0.1 s @60 = 0.1 beat, 0.1 s @120 = 0.2 beat, remaining 0.7 beat @240 = 0.175 s
  closeTo(beats[1].timeSec, 0.375);
});

test('missing confidence becomes null and a beat at durationSec is excluded', () => {
  const beats = buildVariableBeatGrid({
    segments: [{ startSec: 0, endSec: 2, bpm: 120 }],
    durationSec: 1,
  });
  assert.deepEqual(beats.map((b) => b.timeSec), [0, 0.5]);
  assert.equal(beats[0].confidence, null);
});
