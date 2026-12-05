// [役割] パルス列とアクセントから小節の区切りと拍子の時間表を推定する
const DEFAULT_LENGTHS = Object.freeze({
  8: [2, 4, 5, 6, 7, 8, 9, 10, 12, 14],
  4: [2, 3, 4, 5, 6, 7],
});
const DEFAULT_PRIORS = Object.freeze({
  8: Object.freeze({
    2: 0.9,
    4: 0.6,
    8: 0,
    6: 0.3,
    7: 0.4,
    5: 0.5,
    10: 0.5,
    12: 0.4,
    9: 0.6,
    14: 0.5,
  }),
  4: Object.freeze({
    4: 0,
    3: 0.3,
    5: 0.5,
    6: 0.5,
    2: 0.6,
    7: 0.7,
  }),
});
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function normalizeOptions(options) {
  const source =
    options && typeof options === "object" && !Array.isArray(options)
      ? options
      : {};
  const pulseUnit = source.pulseUnit === 4 ? 4 : 8;
  const defaultLengths = DEFAULT_LENGTHS[pulseUnit];
  const allowedLengths =
    Array.isArray(source.allowedLengths) &&
    source.allowedLengths.length > 0
      ? [...new Set(
          source.allowedLengths.filter(
            (length) =>
              Number.isInteger(length) &&
              length > 0 &&
              length <= 256,
          ),
        )].sort((a, b) => a - b)
      : [...defaultLengths];
  if (allowedLengths.length === 0) {
    return null;
  }
  const changePenalty = isFiniteNumber(source.changePenalty)
    ? Math.max(0, source.changePenalty)
    : 1.0;
  const accentWeight = isFiniteNumber(source.accentWeight)
    ? Math.max(0, source.accentWeight)
    : 3;
  const firstDownbeatMaxIndex =
    Number.isInteger(source.firstDownbeatMaxIndex) &&
    source.firstDownbeatMaxIndex >= 0
      ? source.firstDownbeatMaxIndex
      : 16;
  const defaultPrior = DEFAULT_PRIORS[pulseUnit];
  const suppliedPrior =
    source.lengthPrior &&
    typeof source.lengthPrior === "object" &&
    !Array.isArray(source.lengthPrior)
      ? source.lengthPrior
      : {};
  const lengthPrior = new Map();
  for (const length of allowedLengths) {
    const value = suppliedPrior[length];
    lengthPrior.set(
      length,
      isFiniteNumber(value) ? Math.max(0, value) : (defaultPrior[length] ?? 0),
    );
  }
  const beatParity = source.beatParity === 0 || source.beatParity === 1 ? source.beatParity : null;
  const twoBarWeight = isFiniteNumber(source.twoBarWeight) ? Math.max(0, source.twoBarWeight) : (Number.isFinite(DEFAULT_TWO_BAR_WEIGHT) ? DEFAULT_TWO_BAR_WEIGHT : 0.5);
  const offbeatPenalty = isFiniteNumber(source.offbeatPenalty) ? Math.max(0, source.offbeatPenalty) : 0;
  const repeatWeight = isFiniteNumber(source.repeatWeight) ? Math.max(0, source.repeatWeight) : 0;
  return {
    repeatWeight,
    beatParity,
    offbeatPenalty,
    twoBarWeight,
    pulseUnit,
    allowedLengths,
    changePenalty,
    accentWeight,
    firstDownbeatMaxIndex,
    lengthPrior,
  };
}
function normalizePulses(pulses) {
  if (!Array.isArray(pulses) || pulses.length < 4) {
    return null;
  }
  const normalized = [];
  let previousTime = -Infinity;
  for (const pulse of pulses) {
    if (!pulse || typeof pulse !== "object") {
      return null;
    }
    if (!isFiniteNumber(pulse.timeSec)) {
      return null;
    }
    // パルス時刻は厳密な昇順である必要がある。
    if (pulse.timeSec <= previousTime) {
      return null;
    }
    const accent = isFiniteNumber(pulse.accent)
      ? Math.max(0, Math.min(1, pulse.accent))
      : 0;
    normalized.push({
      timeSec: pulse.timeSec,
      accent,
    });
    previousTime = pulse.timeSec;
  }
  return normalized;
}
// Each bar head earns accentWeight × (accent − threshold): positive only on pulses that look
// like downbeats, so neither splitting at weak pulses nor merging over a strong one pays.
// The threshold separates "downbeat-like" from "ordinary" accents for this song (Otsu).
/**
 * A bar that starts on an off-beat eighth (beatParity known) costs offbeatPenalty: a downbeat
 * normally sits on a quarter beat. The exception is a run of the same odd length (7/8 7/8):
 * its second bar starts off the beat by design, and the run lands back on the beat.
 */
function offbeatCost(startIndex, length, previousLength, options) {
  if (options.beatParity === null || startIndex % 2 === options.beatParity) return 0;
  if (previousLength !== null && previousLength % 2 === 1 && length === previousLength) return 0;
  return options.offbeatPenalty;
}

function getBarPenalty(pulses, startIndex, length, options) {
  const headAccent = pulses[startIndex].accent;
  const endIndex = Math.min(pulses.length, startIndex + length);
  let insideMax = 0;
  for (let index = startIndex + 1; index < endIndex; index += 1) insideMax = Math.max(insideMax, pulses[index].accent);
  // A bar cut off by the end of the song has no known length: no length cost, so the
  // change penalty makes it keep the previous bar's length.
  const truncated = startIndex + length >= pulses.length;
  return (
    options.accentWeight * (headAccent - options.threshold) -
    (truncated ? 0 : (options.lengthPrior.get(length) ?? 0)) -
    options.accentWeight * 0.6 * Math.max(0, insideMax - options.threshold) +
    (options.repeatWeight > 0 ? options.repeatWeight * Math.max(periodSimilarity(pulses, startIndex, length), options.twoBarWeight * periodSimilarity(pulses, startIndex, length * 2)) : 0)
  );
}

/**
 * A phrase that repeats every two bars (e.g. a two-bar riff in 4/4) matches at 2×length, not at length.
 * It counts a little less than a bar-by-bar repeat, so plain one-bar repetition still wins ties.
 */
const DEFAULT_TWO_BAR_WEIGHT = (() => {
  // `process` does not exist in a browser Web Worker: there the default applies.
  const raw = typeof process !== "undefined" && process.env ? process.env.PULSEROOM_TWO_BAR_WEIGHT : undefined;
  const value = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(value) ? value : 0.5;
})();

/** Pulses compared when asking "does the music repeat every `length` pulses here?" */
const REPEAT_WINDOW = 16;

/**
 * Correlation (−1..1) between the accents starting at `startIndex` and those one bar earlier.
 * A riff repeats with the bar length, so this tells a 7/4 riff (repeats every 14 eighths, with
 * strong accents inside the bar) from a string of short bars cut at each strong accent.
 * The window has a fixed size, so short and long bars are judged on the same amount of music.
 */
export function periodSimilarity(pulses, startIndex, length) {
  // Near the end of the song the window shrinks (but never below half), so the last bars count too.
  const window = Math.min(REPEAT_WINDOW, pulses.length - startIndex);
  if (startIndex - length < 0 || window < REPEAT_WINDOW / 2) return 0;
  let sa = 0, sb = 0;
  for (let k = 0; k < window; k += 1) { sa += pulses[startIndex + k].accent; sb += pulses[startIndex - length + k].accent; }
  const ma = sa / window, mb = sb / window;
  let cov = 0, va = 0, vb = 0;
  for (let k = 0; k < window; k += 1) {
    const a = pulses[startIndex + k].accent - ma;
    const b = pulses[startIndex - length + k].accent - mb;
    cov += a * b; va += a * a; vb += b * b;
  }
  return va > 1e-9 && vb > 1e-9 ? cov / Math.sqrt(va * vb) : 0;
}

/** Otsu threshold of values in 0..1 (64 bins): the split with the largest between-class variance. */
export function otsuThreshold(values) {
  const bins = new Array(64).fill(0);
  for (const v of values) bins[Math.min(63, Math.max(0, Math.floor(v * 64)))] += 1;
  const total = values.length;
  let sumAll = 0;
  bins.forEach((n, i) => { sumAll += n * (i + 0.5); });
  let weightBelow = 0, sumBelow = 0, best = -1, bestIndex = 32;
  for (let i = 0; i < 63; i += 1) {
    weightBelow += bins[i];
    sumBelow += bins[i] * (i + 0.5);
    const weightAbove = total - weightBelow;
    if (weightBelow === 0 || weightAbove === 0) continue;
    const meanBelow = sumBelow / weightBelow;
    const meanAbove = (sumAll - sumBelow) / weightAbove;
    const between = weightBelow * weightAbove * (meanBelow - meanAbove) ** 2;
    if (between > best) { best = between; bestIndex = i + 1; }
  }
  return bestIndex / 64;
}
function getNotation(length, pulseUnit, bars, pulses) {
  if (pulseUnit === 4) {
    return {
      numerator: length,
      denominator: 4,
    };
  }
  // 8分パルス：6 と 12 だけが「2拍ずつ（3/4・6/4）」か「3つずつ（6/8・12/8）」かで迷う。
  // それ以外の偶数は4分音符の拍子（2→1/4、4→2/4、8→4/4、10→5/4）、奇数は x/8。
  if (length % 2 === 0 && length !== 6 && length !== 12) {
    return { numerator: length / 2, denominator: 4 };
  }
  if (length % 2 !== 0) {
    return {
      numerator: length,
      denominator: 8,
    };
  }
  let evenPositionSum = 0;
  let evenPositionCount = 0;
  let position3Sum = 0;
  let position3Count = 0;
  for (const bar of bars) {
    if (bar.length !== length) {
      continue;
    }
    const available = Math.min(
      length,
      pulses.length - bar.startIndex,
    );
    for (let position = 2; position < available; position += 2) {
      evenPositionSum += pulses[bar.startIndex + position].accent;
      evenPositionCount += 1;
    }
    if (available > 3) {
      position3Sum += pulses[bar.startIndex + 3].accent;
      position3Count += 1;
    }
  }
  const evenAverage =
    evenPositionCount > 0
      ? evenPositionSum / evenPositionCount
      : 0;
  const position3Average =
    position3Count > 0
      ? position3Sum / position3Count
      : 0;
  if (
    evenPositionCount > 0 &&
    evenAverage > position3Average
  ) {
    return {
      numerator: length / 2,
      denominator: 4,
    };
  }
  return {
    numerator: length,
    denominator: 8,
  };
}
function getLastBarEndSec(pulses) {
  const lastIndex = pulses.length - 1;
  const interval =
    pulses[lastIndex].timeSec - pulses[lastIndex - 1].timeSec;
  return pulses[lastIndex].timeSec + interval;
}
/**
 * パルス列から小節境界と拍子の時間表を推定する。
 *
 * @param {{timeSec:number, accent:number}[]} pulses
 * @param {object} [options]
 * @returns {{
 *   firstDownbeatIndex:number,
 *   bars:Array<{startIndex:number,length:number,startSec:number,endSec:number}>,
 *   segments:Array<{startSec:number,endSec:number,numerator:number,denominator:number,bars:number,startBar:number}>,
 *   score:number
 * }}
 */
export function estimateMeterMap(pulses, options = {}) {
  try {
    const normalizedPulses = normalizePulses(pulses);
    if (!normalizedPulses) {
      return {
        firstDownbeatIndex: -1,
        bars: [],
        segments: [],
        score: 0,
      };
    }
    const normalizedOptions = normalizeOptions(options);
    if (!normalizedOptions) {
      return {
        firstDownbeatIndex: -1,
        bars: [],
        segments: [],
        score: 0,
      };
    }
    const count = normalizedPulses.length;
    normalizedOptions.threshold = isFiniteNumber(options?.threshold) ? options.threshold : otsuThreshold(normalizedPulses.map((p) => p.accent));
    const maxStartIndex = Math.min(
      count - 1,
      normalizedOptions.firstDownbeatMaxIndex,
    );
    /*
     * dp[index] は、その index を小節頭とする状態の Map。
     * Map のキーは現在の小節の長さ。
     *
     * 各状態には累積スコアと、小節開始位置の経路を保持する。
     */
    // dp[index] : Map(length → { score, prev }) where prev = { index, length } of the previous bar.
    const dp = Array.from({ length: count }, () => new Map());
    for (let startIndex = 0; startIndex <= maxStartIndex; startIndex += 1) {
      for (const length of normalizedOptions.allowedLengths) {
        dp[startIndex].set(length, { score: getBarPenalty(normalizedPulses, startIndex, length, normalizedOptions) - offbeatCost(startIndex, length, null, normalizedOptions), prev: null, first: startIndex });
      }
    }
    for (let startIndex = 0; startIndex < count; startIndex += 1) {
      for (const [previousLength, state] of dp[startIndex]) {
        const nextIndex = startIndex + previousLength;
        if (nextIndex >= count) continue;
        for (const nextLength of normalizedOptions.allowedLengths) {
          const candidateScore =
            state.score +
            getBarPenalty(normalizedPulses, nextIndex, nextLength, normalizedOptions) -
            offbeatCost(nextIndex, nextLength, previousLength, normalizedOptions) -
            (nextLength === previousLength ? 0 : normalizedOptions.changePenalty);
          const existing = dp[nextIndex].get(nextLength);
          if (!existing || candidateScore > existing.score) {
            dp[nextIndex].set(nextLength, { score: candidateScore, prev: { index: startIndex, length: previousLength }, first: state.first });
          }
        }
      }
    }
    // The last bar may run past the end of the pulses.
    let bestState = null;
    let bestKey = null;
    for (let startIndex = 0; startIndex < count; startIndex += 1) {
      for (const [length, state] of dp[startIndex]) {
        if (startIndex + length < count) continue;
        if (!bestState || state.score > bestState.score) { bestState = state; bestKey = { index: startIndex, length }; }
      }
    }
    if (!bestState) {
      return { firstDownbeatIndex: -1, bars: [], segments: [], score: 0 };
    }
    const bestFirstIndex = bestState.first;
    const path = [];
    for (let key = bestKey; key; key = dp[key.index].get(key.length).prev) path.push({ startIndex: key.index, length: key.length });
    path.reverse();
    bestState.path = path;
    const bars = bestState.path.map((item, index, path) => {
      const startSec = normalizedPulses[item.startIndex].timeSec;
      const nextBar = path[index + 1];
      const endSec = nextBar
        ? normalizedPulses[nextBar.startIndex].timeSec
        : getLastBarEndSec(normalizedPulses);
      return {
        startIndex: item.startIndex,
        length: item.length,
        startSec,
        endSec,
      };
    });
    // 長さごとに拍子表記を決定する。
    const notationByLength = new Map();
    for (const length of normalizedOptions.allowedLengths) {
      if (!bars.some((bar) => bar.length === length)) {
        continue;
      }
      notationByLength.set(
        length,
        getNotation(
          length,
          normalizedOptions.pulseUnit,
          bars,
          normalizedPulses,
        ),
      );
    }
    // 同じ長さ・同じ拍子表記の連続区間をまとめる。
    const segments = [];
    for (let barIndex = 0; barIndex < bars.length; barIndex += 1) {
      const bar = bars[barIndex];
      const notation = notationByLength.get(bar.length);
      const previous = segments[segments.length - 1];
      if (
        previous &&
        previous.numerator === notation.numerator &&
        previous.denominator === notation.denominator
      ) {
        previous.bars += 1;
        previous.endSec = bar.endSec;
      } else {
        segments.push({
          startSec: bar.startSec,
          endSec: bar.endSec,
          numerator: notation.numerator,
          denominator: notation.denominator,
          bars: 1,
          startBar: barIndex,
        });
      }
    }
    return {
      firstDownbeatIndex: bestFirstIndex,
      bars,
      segments,
      score: bestState.score,
    };
  } catch {
    // 不正なオプションや予期しない入力でも例外を外へ出さない。
    return {
      firstDownbeatIndex: -1,
      bars: [],
      segments: [],
      score: 0,
    };
  }
}
