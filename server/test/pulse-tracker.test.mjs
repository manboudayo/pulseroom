import test from "node:test";
import assert from "node:assert/strict";
import { trackPulses } from "../pulse-tracker.mjs";
function makeConstantPulses({
  bpm,
  durationSec,
  phaseSec = 0,
}) {
  const periodSec = 60 / bpm;
  const result = [];
  for (
    let timeSec = phaseSec;
    timeSec <= durationSec;
    timeSec += periodSec
  ) {
    result.push({
      timeSec,
      periodSec,
      bpm,
    });
  }
  return result;
}
function makeAcceleratingPulses({
  startBpm = 215,
  endBpm = 244,
  durationSec = 180,
  phaseSec = 0,
}) {
  const result = [];
  let timeSec = phaseSec;
  let index = 0;
  while (timeSec <= durationSec) {
    const fraction = Math.min(
      1,
      index / 10000,
    );
    const bpm = startBpm + (endBpm - startBpm) * fraction;
    const periodSec = 60 / bpm;
    result.push({
      timeSec,
      periodSec,
      bpm,
    });
    timeSec += periodSec;
    index += 1;
  }
  return result;
}
function makeLinearBpmPulses({
  startBpm,
  endBpm,
  durationSec,
  phaseSec = 0,
}) {
  const result = [];
  let timeSec = phaseSec;
  let previousPeriodSec = 60 / startBpm;
  while (timeSec <= durationSec) {
    const fraction = Math.min(1, timeSec / durationSec);
    const bpm = startBpm + (endBpm - startBpm) * fraction;
    const periodSec = 60 / bpm;
    result.push({
      timeSec,
      periodSec,
      bpm,
    });
    previousPeriodSec = periodSec;
    timeSec += previousPeriodSec;
  }
  return result;
}
function makePulseLinearBpmPulses({
  startBpm,
  endBpm,
  pulseCount,
  phaseSec = 0,
}) {
  const result = [];
  let timeSec = phaseSec;
  for (let index = 0; index < pulseCount; index += 1) {
    const fraction =
      pulseCount <= 1 ? 0 : index / (pulseCount - 1);
    const bpm = startBpm + (endBpm - startBpm) * fraction;
    const periodSec = 60 / bpm;
    result.push({
      timeSec,
      periodSec,
      bpm,
    });
    timeSec += periodSec;
  }
  return result;
}
function makeOnsets(pulses) {
  return pulses.map((pulse) => ({
    timeSec: pulse.timeSec,
    weight: 1,
  }));
}
function seededRandom(seed = 123456789) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
function addJitter(onsets, maximumSec = 0.002) {
  const random = seededRandom();
  return onsets
    .map((onset) => ({
      timeSec:
        onset.timeSec +
        (random() * 2 - 1) * maximumSec,
      weight: onset.weight,
    }))
    .sort((a, b) => a.timeSec - b.timeSec);
}
function addOffbeatOnsets(onsets, pulses) {
  const result = [...onsets];
  for (let index = 0; index < pulses.length - 1; index += 2) {
    const midpoint =
      (pulses[index].timeSec + pulses[index + 1].timeSec) / 2;
    result.push({
      timeSec: midpoint,
      weight: 0.5,
    });
  }
  return result.sort((a, b) => a.timeSec - b.timeSec);
}
function absoluteErrors(actual, expected) {
  const length = Math.min(actual.length, expected.length);
  const errors = [];
  for (let index = 0; index < length; index += 1) {
    errors.push(
      Math.abs(actual[index].timeSec - expected[index].timeSec),
    );
  }
  return errors;
}
function percentile(values, fraction) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.floor((sorted.length - 1) * fraction);
  return sorted[index];
}
function assertPulseAccuracy(actual, expected, maximumErrorSec) {
  assert.equal(
    actual.length,
    expected.length,
    `パルス数が一致しない: actual=${actual.length}, expected=${expected.length}`,
  );
  const errors = absoluteErrors(actual, expected);
  const maximumError = Math.max(...errors);
  assert.ok(
    maximumError < maximumErrorSec,
    `最大誤差 ${(maximumError * 1000).toFixed(4)}ms が上限 ${(maximumErrorSec * 1000).toFixed(4)}ms を超えた`,
  );
}
test("120 BPM一定・60秒で全パルスの誤差が0.01ms未満", () => {
  const expected = makeConstantPulses({
    bpm: 120,
    durationSec: 60,
  });
  const actual = trackPulses(makeOnsets(expected), {
    initialPeriodSec: 0.5,
    initialPhaseSec: 0,
    durationSec: 60,
  });
  assertPulseAccuracy(actual, expected, 0.00001);
});
test("215→244 BPMへ3分かけて加速する曲を追跡する", () => {
  const expected = makePulseLinearBpmPulses({ startBpm: 215, endBpm: 244, pulseCount: 700 });
  const actual = trackPulses(makeOnsets(expected), {
    initialPeriodSec: 60 / 215,
    initialPhaseSec: 0,
    durationSec: expected.at(-1).timeSec + expected.at(-1).periodSec / 2,
  });
  assertPulseAccuracy(actual, expected, 0.0005);
  assert.ok(
    Math.abs(actual.at(-1).bpm - 244) <= 0.2,
    `最後のBPMが244から外れた: ${actual.at(-1).bpm}`,
  );
});
test("±2msのオンセット揺らぎがあっても誤差が基準内", () => {
  const expected = makePulseLinearBpmPulses({ startBpm: 215, endBpm: 244, pulseCount: 700 });
  const noisyOnsets = addJitter(makeOnsets(expected));
  const actual = trackPulses(noisyOnsets, {
    initialPeriodSec: 60 / 215,
    initialPhaseSec: 0,
    durationSec: expected.at(-1).timeSec + expected.at(-1).periodSec / 2,
  });
  assert.equal(actual.length, expected.length);
  const errors = absoluteErrors(actual, expected);
  const maximumError = Math.max(...errors);
  const medianError = percentile(errors, 0.5);
  assert.ok(
    maximumError < 0.003,
    `最大誤差 ${(maximumError * 1000).toFixed(3)}ms`,
  );
  assert.ok(
    medianError < 0.001,
    `中央値 ${(medianError * 1000).toFixed(3)}ms`,
  );
});
test("裏拍のオンセットが混ざっても正しい拍を追跡する", () => {
  const expected = makePulseLinearBpmPulses({ startBpm: 215, endBpm: 244, pulseCount: 700 });
  const noisyOnsets = addJitter(makeOnsets(expected));
  const withOffbeats = addOffbeatOnsets(noisyOnsets, expected);
  const actual = trackPulses(withOffbeats, {
    initialPeriodSec: 60 / 215,
    initialPhaseSec: 0,
    durationSec: expected.at(-1).timeSec + expected.at(-1).periodSec / 2,
  });
  assert.equal(actual.length, expected.length);
  const errors = absoluteErrors(actual, expected);
  assert.ok(
    Math.max(...errors) < 0.003,
    `最大誤差 ${(Math.max(...errors) * 1000).toFixed(3)}ms`,
  );
  assert.ok(
    percentile(errors, 0.5) < 0.001,
    `中央値 ${(percentile(errors, 0.5) * 1000).toFixed(3)}ms`,
  );
});
test("10秒の無音区間の後も2秒以内に誤差1ms未満へ戻る", () => {
  const expected = makePulseLinearBpmPulses({ startBpm: 215, endBpm: 244, pulseCount: 230 });
  const durationSec = expected.at(-1).timeSec + expected.at(-1).periodSec / 2;
  const silenceStartSec = 25;
  const silenceEndSec = 35;
  const onsets = makeOnsets(expected).filter(
    (onset) =>
      onset.timeSec < silenceStartSec ||
      onset.timeSec >= silenceEndSec,
  );
  const actual = trackPulses(onsets, {
    initialPeriodSec: 60 / 215,
    initialPhaseSec: 0,
    durationSec,
  });
  assert.equal(actual.length, expected.length);
  const recoveryPulses = expected
    .map((pulse, index) => ({ pulse, index }))
    .filter(
      ({ pulse }) =>
        pulse.timeSec >= silenceEndSec &&
        pulse.timeSec <= silenceEndSec + 2,
    );
  assert.ok(recoveryPulses.length > 0);
  for (const { pulse, index } of recoveryPulses) {
    assert.ok(
      Math.abs(actual[index].timeSec - pulse.timeSec) < 0.001,
      `復帰後の誤差が1ms以上: ${pulse.timeSec.toFixed(3)}秒`,
    );
  }
});
test("140→180 BPMの急な段差は区間ごとの当てはめ（fitVariableGrid）が0.01ms以内で扱う", async () => {
  const { fitVariableGrid } = await import("../beat-timing.mjs");
  const expected = [];
  let timeSec = 0;
  for (let index = 0; timeSec <= 30; index += 1) {
    expected.push(timeSec);
    timeSec += 60 / (index < 20 ? 140 : 180);
  }
  const fitted = fitVariableGrid(expected.map((t) => ({ timeSec: t })), [{ startSec: 0, bpm: 140 }, { startSec: 9, bpm: 180 }], 30);
  const worst = Math.max(...expected.map((t) => Math.min(...fitted.beats.map((b) => Math.abs(b.timeSec - t)))));
  assert.ok(worst < 0.00001, `最大誤差 ${(worst * 1000).toFixed(4)}ms`);
});
test("不正入力では例外を投げず空配列を返す", () => {
  const validOptions = {
    initialPeriodSec: 0.5,
    initialPhaseSec: 0,
    durationSec: 10,
  };
  const invalidOnsets = [
    null,
    undefined,
    {},
    [
      { timeSec: 0 },
      { timeSec: Number.NaN },
    ],
    [
      { timeSec: 1 },
      { timeSec: 0 },
    ],
    [
      { timeSec: 0, weight: -1 },
    ],
    [
      { timeSec: 0, weight: Infinity },
    ],
  ];
  for (const onsets of invalidOnsets) {
    assert.doesNotThrow(() => {
      assert.deepEqual(
        trackPulses(onsets, validOptions),
        [],
      );
    });
  }
  const invalidOptions = [
    null,
    {},
    {
      ...validOptions,
      initialPeriodSec: 0,
    },
    {
      ...validOptions,
      initialPeriodSec: Number.NaN,
    },
    {
      ...validOptions,
      initialPhaseSec: -1,
    },
    {
      ...validOptions,
      durationSec: Infinity,
    },
    {
      ...validOptions,
      windowPulses: 2,
    },
    {
      ...validOptions,
      matchFraction: 0.5,
    },
    {
      ...validOptions,
      maxPulses: 0,
    },
  ];
  for (const options of invalidOptions) {
    assert.doesNotThrow(() => {
      assert.deepEqual(
        trackPulses([], options),
        [],
      );
    });
  }
});
