import test from "node:test";
import assert from "node:assert/strict";
import { estimateMeterMap } from "../meter-map.mjs";
function makePulses(barLengths, options = {}) {
  const {
    pulseUnit = 8,
    intervalSec = 0.25,
    downbeatAccent = 1,
    otherAccent = 0.2,
    startSec = 0,
  } = options;
  const pulses = [];
  let timeSec = startSec;
  for (const length of barLengths) {
    for (let position = 0; position < length; position += 1) {
      pulses.push({
        timeSec,
        accent: position === 0 ? downbeatAccent : otherAccent,
      });
      timeSec += intervalSec;
    }
  }
  return pulses;
}
function assertSingleSegment(result, numerator, denominator, barCount) {
  assert.equal(result.segments.length, 1);
  assert.equal(result.segments[0].numerator, numerator);
  assert.equal(result.segments[0].denominator, denominator);
  assert.equal(result.segments[0].bars, barCount);
}
test("4/4（8分パルス8個）×8小節を推定する", () => {
  const pulses = makePulses(Array(8).fill(8));
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
  });
  assert.equal(result.firstDownbeatIndex, 0);
  assert.equal(result.bars.length, 8);
  assertSingleSegment(result, 4, 4, 8);
});
test("4/4×4 → 7/8×4 → 4/4×4を正しく区切る", () => {
  const pulses = makePulses([
    ...Array(4).fill(8),
    ...Array(4).fill(7),
    ...Array(4).fill(8),
  ]);
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
    changePenalty: 0.2,
  });
  assert.equal(result.firstDownbeatIndex, 0);
  assert.equal(result.bars.length, 12);
  assert.equal(result.segments.length, 3);
  assert.deepEqual(
    result.segments.map((segment) => ({
      numerator: segment.numerator,
      denominator: segment.denominator,
      bars: segment.bars,
    })),
    [
      { numerator: 4, denominator: 4, bars: 4 },
      { numerator: 7, denominator: 8, bars: 4 },
      { numerator: 4, denominator: 4, bars: 4 },
    ],
  );
  assert.equal(
    result.segments[0].startSec,
    pulses[0].timeSec,
  );
  assert.equal(
    result.segments[1].startSec,
    pulses[32].timeSec,
  );
  assert.equal(
    result.segments[2].startSec,
    pulses[60].timeSec,
  );
});
test("4分パルスで5/4×6 → 3/4×4を推定する", () => {
  const pulses = makePulses([
    ...Array(6).fill(5),
    ...Array(4).fill(3),
  ], {
    pulseUnit: 4,
    intervalSec: 0.5,
  });
  const result = estimateMeterMap(pulses, {
    pulseUnit: 4,
    changePenalty: 0.2,
  });
  assert.equal(result.firstDownbeatIndex, 0);
  assert.equal(result.bars.length, 10);
  assert.equal(result.segments.length, 2);
  assert.deepEqual(
    result.segments.map((segment) => ({
      numerator: segment.numerator,
      denominator: segment.denominator,
      bars: segment.bars,
    })),
    [
      { numerator: 5, denominator: 4, bars: 6 },
      { numerator: 3, denominator: 4, bars: 4 },
    ],
  );
});
test("L=6で位置3が強ければ6/8と判定する", () => {
  const pulses = makePulses(Array(8).fill(6), {
    otherAccent: 0.1,
  });
  for (let bar = 0; bar < 8; bar += 1) {
    pulses[bar * 6 + 3].accent = 0.9;
    pulses[bar * 6 + 2].accent = 0.2;
    pulses[bar * 6 + 4].accent = 0.2;
  }
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
    allowedLengths: [6],
  });
  assertSingleSegment(result, 6, 8, 8);
});
test("L=6で位置2・4が強ければ3/4と判定する", () => {
  const pulses = makePulses(Array(8).fill(6), {
    otherAccent: 0.1,
  });
  for (let bar = 0; bar < 8; bar += 1) {
    pulses[bar * 6 + 2].accent = 0.9;
    pulses[bar * 6 + 4].accent = 0.9;
    pulses[bar * 6 + 3].accent = 0.2;
  }
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
    allowedLengths: [6],
  });
  assertSingleSegment(result, 3, 4, 8);
});
test("アクセントに決定的な±0.15の揺らぎがあっても区切りを推定する", () => {
  const pulses = makePulses([
    ...Array(4).fill(8),
    ...Array(4).fill(7),
    ...Array(4).fill(8),
  ]);
  // Math.random に依存しない決定的な疑似乱数。
  let seed = 123456789;
  function random() {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0x100000000;
  }
  for (const pulse of pulses) {
    const noise = (random() * 2 - 1) * 0.15;
    pulse.accent = Math.max(
      0,
      Math.min(1, pulse.accent + noise),
    );
  }
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
    changePenalty: 0.2,
  });
  assert.equal(result.bars.length, 12);
  assert.deepEqual(
    result.segments.map((segment) => [
      segment.numerator,
      segment.denominator,
      segment.bars,
    ]),
    [
      [4, 4, 4],
      [7, 8, 4],
      [4, 4, 4],
    ],
  );
});
test("最初の3パルスがアウフタクトなら最初の小節頭を3とする", () => {
  const pulses = makePulses([
    ...Array(8).fill(8),
  ]);
  // 冒頭3パルスを弱くし、4番目を小節頭にする。
  pulses[0].accent = 0.1;
  pulses[1].accent = 0.1;
  pulses[2].accent = 0.1;
  pulses[3].accent = 1;
  for (let index = 4; index < pulses.length; index += 1) {
    pulses[index].accent = (index - 3) % 8 === 0 ? 1 : 0.2;
  }
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
    firstDownbeatMaxIndex: 8,
  });
  assert.equal(result.firstDownbeatIndex, 3);
  assert.equal(result.bars[0].startIndex, 3);
});
test("小節途中に1回だけ強いシンコペーションがあっても拍子が変わらない", () => {
  const pulses = makePulses(Array(8).fill(8));
  // 途中の1か所だけ強いアクセントを加える。
  pulses[19].accent = 1;
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
    changePenalty: 1.5,
  });
  assert.equal(result.bars.length, 8);
  assertSingleSegment(result, 4, 4, 8);
});
test("不正入力では例外を投げず空の結果を返す", () => {
  const invalidInputs = [
    [],
    null,
    undefined,
    [{ timeSec: 0, accent: 1 }],
    [
      { timeSec: 0, accent: 1 },
      { timeSec: 1, accent: 0 },
      { timeSec: 2, accent: 0 },
      { timeSec: Number.NaN, accent: 0 },
    ],
    [
      { timeSec: 0, accent: 1 },
      { timeSec: 1, accent: 0 },
      { timeSec: 0.5, accent: 0 },
      { timeSec: 2, accent: 0 },
    ],
    [
      { timeSec: 0, accent: 1 },
      { timeSec: 1, accent: 0 },
      { timeSec: 2, accent: 0 },
      { timeSec: 3, accent: 0 },
    ].map((pulse) => ({ ...pulse, timeSec: Infinity })),
  ];
  for (const input of invalidInputs) {
    assert.doesNotThrow(() => {
      const result = estimateMeterMap(input);
      assert.deepEqual(result, {
        firstDownbeatIndex: -1,
        bars: [],
        segments: [],
        score: 0,
      });
    });
  }
  assert.doesNotThrow(() => {
    estimateMeterMap(
      makePulses(Array(4).fill(8)),
      null,
    );
  });
});
test("N=4000でも1000ms以内に処理できる", () => {
  const pulses = makePulses(Array(500).fill(8));
  assert.equal(pulses.length, 4000);
  const start = performance.now();
  const result = estimateMeterMap(pulses, {
    pulseUnit: 8,
  });
  const elapsed = performance.now() - start;
  assert.equal(result.bars.length, 500);
  assert.ok(
    elapsed <= 1000,
    `処理時間が1000msを超えた: ${elapsed.toFixed(2)}ms`,
  );
});

test("PATCH validation for the user's corrected timetable", async () => {
  const { validateSongPatch } = await import("../routes/songs.mjs");
  const ok = { meterRows: [{ startSec: 0, numerator: 4, denominator: 4 }, { startSec: 12.345678, numerator: 7, denominator: 8 }], tempoRows: [{ startSec: 0, bpm: 220, bpmEnd: 247 }], firstDownbeatSec: 0.3 };
  assert.deepEqual(validateSongPatch({ manualTimeline: ok }).updates.manualTimeline, ok);
  assert.equal(validateSongPatch({ manualTimeline: null }).updates.manualTimeline, null);
  for (const bad of [
    { ...ok, meterRows: [{ startSec: 0, numerator: 11, denominator: 8 }] },
    { ...ok, tempoRows: [{ startSec: 0, bpm: 1000, bpmEnd: null }] },
    { ...ok, meterRows: [{ startSec: 5, numerator: 4, denominator: 4 }, { startSec: 1, numerator: 3, denominator: 4 }] },
    { ...ok, firstDownbeatSec: -1 },
    [],
  ]) assert.ok(validateSongPatch({ manualTimeline: bad }).error, JSON.stringify(bad));
});

test("joinHalfBars joins 2/4 pairs only in a 4/4 song", async () => {
  const { joinHalfBars } = await import("../meter-analysis.mjs");
  const bar = (startIndex, length) => ({ startIndex, length, startSec: startIndex * 0.25, endSec: (startIndex + length) * 0.25 });
  const song = [bar(0, 8), bar(8, 8), bar(16, 4), bar(20, 4), bar(24, 4), bar(28, 8), bar(36, 8)];
  assert.deepEqual(joinHalfBars(song).map((b) => b.length), [8, 8, 8, 4, 8, 8]);
  const fiveFour = [bar(0, 10), bar(10, 10), bar(20, 4), bar(24, 4), bar(28, 10)];
  assert.deepEqual(joinHalfBars(fiveFour).map((b) => b.length), [10, 10, 4, 4, 10]);
});

test("joinSevenPairs writes 7/8 pairs as 7/4, keeps an odd leftover and leaves other bars alone", async () => {
  const { joinSevenPairs, joinHalfBars, meterSegments, barMeter } = await import("../meter-analysis.mjs");
  const mk = (lengths, gapAfter = -1) => {
    let at = 0;
    return lengths.map((length, n) => {
      const b = { startIndex: at, length, startSec: at * 0.25, endSec: (at + length) * 0.25 };
      at += length + (n === gapAfter ? 1 : 0);
      return b;
    });
  };
  // 4 sevens → 2 x 14
  assert.deepEqual(joinSevenPairs(mk([8, 7, 7, 7, 7, 8])).map((b) => b.length), [8, 14, 14, 8]);
  // 3 sevens → 14 + 7 (the leftover is the last bar)
  assert.deepEqual(joinSevenPairs(mk([8, 7, 7, 7, 8])).map((b) => b.length), [8, 14, 7, 8]);
  // a single 7, other lengths, 5/4 and 9/8 untouched
  assert.deepEqual(joinSevenPairs(mk([8, 7, 8, 10, 9, 6])).map((b) => b.length), [8, 7, 8, 10, 9, 6]);
  // two runs separated by a 4/4 bar are paired separately
  assert.deepEqual(joinSevenPairs(mk([7, 7, 8, 7, 7, 7])).map((b) => b.length), [14, 8, 14, 7]);
  // sevens that are not back to back (a gap in the pulse indexes) never join
  assert.deepEqual(joinSevenPairs(mk([7, 7, 7], 0)).map((b) => b.length), [7, 14]);
  // times and indexes: the joined bar starts where the first started and ends where the second ended
  const src = mk([8, 7, 7, 8]);
  const [, joined] = joinSevenPairs(src);
  assert.equal(joined.startIndex, 8); assert.equal(joined.startSec, src[1].startSec); assert.equal(joined.endSec, src[2].endSec);
  // pulses are conserved and bars stay contiguous
  const out = joinSevenPairs(mk([7, 7, 7, 7, 7, 8, 7, 7]));
  assert.equal(out.reduce((a, b) => a + b.length, 0), 7 * 7 + 8);
  out.slice(1).forEach((b, n) => assert.equal(b.startIndex, out[n].startIndex + out[n].length));
  // 14 eighths read as 7/4; the timetable row counts the joined bars
  assert.deepEqual(barMeter(14, () => 0), { numerator: 7, denominator: 4 });
  const rows = meterSegments(joinSevenPairs(mk([8, 7, 7, 7, 7, 7, 7, 8])).map((b) => ({ ...b, ...barMeter(b.length, () => 0) })));
  assert.deepEqual(rows.map((r) => `${r.numerator}/${r.denominator}x${r.bars}`), ["4/4x1", "7/4x3", "4/4x1"]);
  // the 2/4 → 4/4 join still works next to it
  assert.deepEqual(joinSevenPairs(joinHalfBars(mk([8, 8, 4, 4, 8, 7, 7]))).map((b) => b.length), [8, 8, 8, 8, 14]);
});

test("offbeatPenalty keeps downbeats on the beat parity but allows a 7/8 pair", () => {
  // 4/4 bars (8 eighths) with one 7/8 pair in the middle; accents on every bar head
  const lengths = [8, 8, 8, 7, 7, 8, 8, 8];
  const heads = new Set();
  let at = 0;
  for (const l of lengths) { heads.add(at); at += l; }
  const pulses = Array.from({ length: at }, (_, i) => ({ timeSec: i * 0.25, accent: heads.has(i) ? 1 : 0.1 }));
  const plain = estimateMeterMap(pulses, { pulseUnit: 8 });
  const guarded = estimateMeterMap(pulses, { pulseUnit: 8, beatParity: 0, offbeatPenalty: 1 });
  assert.deepEqual(guarded.bars.map((b) => b.length), lengths);
  assert.deepEqual(plain.bars.map((b) => b.length), lengths);
  // a lone weak off-beat accent does not pull the rest of the song off the beat
  const shifted = pulses.map((p, i) => (i === 21 ? { ...p, accent: 0.6 } : p));
  const lone = estimateMeterMap(shifted, { pulseUnit: 8, beatParity: 0, offbeatPenalty: 1 });
  assert.deepEqual(lone.bars.map((b) => b.length), lengths);
});

test("periodSimilarity: a riff repeating every 14 eighths correlates at 14, not at 8", async () => {
  const { periodSimilarity } = await import("../meter-map.mjs");
  // a 7-beat riff (14 eighths) with strong hits inside the bar: positions 0, 2, 5, 11
  const riff = [1, 0.1, 0.8, 0.1, 0.1, 0.7, 0.1, 0.2, 0.1, 0.1, 0.1, 0.75, 0.1, 0.2];
  const pulses = Array.from({ length: 14 * 6 }, (_, i) => ({ timeSec: i * 0.185, accent: riff[i % 14] }));
  assert.ok(periodSimilarity(pulses, 28, 14) > 0.99);
  assert.ok(periodSimilarity(pulses, 28, 8) < 0.5);
  assert.equal(periodSimilarity(pulses, 4, 14), 0, "no earlier bar to compare with");
});

test("repeatWeight keeps a 7-beat riff in 14-eighth bars instead of cutting at each strong hit", () => {
  const riff = [1, 0.1, 0.8, 0.1, 0.1, 0.7, 0.1, 0.2, 0.1, 0.1, 0.1, 0.75, 0.1, 0.2];
  const pulses = Array.from({ length: 14 * 8 }, (_, i) => ({ timeSec: i * 0.185, accent: riff[i % 14] }));
  const withRepeat = estimateMeterMap(pulses, { pulseUnit: 8, repeatWeight: 0.75 });
  // every bar line falls on a riff start (a 7/8 pair or one 14-eighth span — both repeat every 14)
  const heads = new Set(withRepeat.bars.map((b) => b.startIndex % 14));
  assert.ok([...heads].every((h) => h === 0 || h === 7), JSON.stringify(withRepeat.bars.map((b) => [b.startIndex, b.length])));
});
