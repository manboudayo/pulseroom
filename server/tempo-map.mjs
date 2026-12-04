// [役割] テンポが変わる大まかな区間を見つける（細かい位置は beat-timing.mjs が決め直す）
/**
 * Tempo Map Estimator
 *
 * オンセット情報から局所的なテンポを推定し、
 * テンポ変化に基づいて区間を分割する。
 *
 * Node.js 22+
 * ES Modules
 * Node.js 標準ライブラリのみ
 */

/**
 * 入力オンセットを検証して時刻順にソートする。
 *
 * 不正な要素が1つでも含まれる場合は null を返す。
 *
 * @param {Array} onsets
 * @returns {Array|null}
 */
function normalizeOnsets(onsets) {
  if (!Array.isArray(onsets)) {
    return null;
  }

  if (onsets.length === 0) {
    return [];
  }

  const normalized = [];

  for (const onset of onsets) {
    if (
      onset === null ||
      typeof onset !== 'object' ||
      typeof onset.timeSec !== 'number' ||
      !Number.isFinite(onset.timeSec) ||
      onset.timeSec < 0 ||
      !Number.isInteger(onset.sampleIndex) ||
      onset.sampleIndex < 0 ||
      typeof onset.strength !== 'number' ||
      !Number.isFinite(onset.strength) ||
      onset.strength < 0
    ) {
      return null;
    }

    normalized.push({
      timeSec: onset.timeSec,
      sampleIndex: onset.sampleIndex,
      strength: onset.strength,
    });
  }

  normalized.sort((a, b) => a.timeSec - b.timeSec);

  return normalized;
}

/**
 * テンポ推定用の拍間隔候補を生成する。
 *
 * @param {number} minBpm
 * @param {number} maxBpm
 * @returns {number[]}
 */
function createIntervalCandidates(minBpm, maxBpm) {
  const candidates = [];

  const minInterval = 60 / maxBpm;
  const maxInterval = 60 / minBpm;

  const step = 0.005;

  for (
    let interval = minInterval;
    interval <= maxInterval + step / 2;
    interval += step
  ) {
    candidates.push(interval);
  }

  return candidates;
}

const MULTIPLIERS = [1, 2, 3, 4];
const MATCH_TOLERANCE = 0.08; // |log(ratio)| まで同じ拍とみなす

/**
 * オンセット間隔が「拍間隔 candidate の k 倍」にどれだけ合うかを返す。
 * k が大きいほど支持を弱くし、観測間隔そのものに近い拍間隔を優先する
 * （半分のテンポ・倍のテンポへの誤検出を防ぐ）。
 */
function bestMatch(interval, candidate) {
  let best = null;

  for (const k of MULTIPLIERS) {
    const error = Math.abs(Math.log(interval / (candidate * k)));

    if (error > MATCH_TOLERANCE) {
      continue;
    }

    const support = (1 - error / MATCH_TOLERANCE) / k;

    if (!best || support > best.support) {
      best = { k, support };
    }
  }

  return best;
}

/**
 * 粗い候補グリッドで最良の拍間隔を選び、合致した間隔の加重平均で小数精度に詰める。
 *
 * @returns {{interval: number, confidence: number} | null}
 */
function estimateBeatInterval(intervals, candidates) {
  let bestCandidate = null;
  let bestScore = 0;

  for (const candidate of candidates) {
    let score = 0;

    for (const item of intervals) {
      const match = bestMatch(item.interval, candidate);
      if (match) score += match.support * item.strength;
    }

    if (score > bestScore) {
      bestScore = score;
      bestCandidate = candidate;
    }
  }

  if (bestCandidate === null) {
    return null;
  }

  let weightedSum = 0;
  let matchedStrength = 0;
  let totalStrength = 0;

  for (const item of intervals) {
    totalStrength += item.strength;
    const match = bestMatch(item.interval, bestCandidate);

    if (match) {
      weightedSum += (item.interval / match.k) * item.strength;
      matchedStrength += item.strength;
    }
  }

  if (matchedStrength <= 0 || totalStrength <= 0) {
    return null;
  }

  return {
    interval: weightedSum / matchedStrength,
    confidence: Math.max(0, Math.min(1, matchedStrength / totalStrength)),
  };
}

/** minBpm〜maxBpm に入るよう 2倍・半分で正規化する（小数は保持）。 */
function normalizeBpm(bpm, minBpm, maxBpm) {
  let value = bpm;

  while (value < minBpm && value * 2 <= maxBpm) value *= 2;
  while (value > maxBpm && value / 2 >= minBpm) value /= 2;

  return value;
}

/**
 * オンセット間隔から局所テンポを推定する。
 *
 * 各オンセット間隔について、2倍・半分の関係も考慮し、
 * 拍間隔候補への支持度を計算する。
 *
 * @param {Array} onsets
 * @param {Object} options
 * @returns {Array}
 */
export function estimateLocalTempos(
  onsets,
  {
    windowSec = 8,
    hopSec = 2,
    minBpm = 60,
    maxBpm = 200,
  } = {}
) {
  const sorted = normalizeOnsets(onsets);

  if (
    !sorted ||
    sorted.length < 2 ||
    !Number.isFinite(windowSec) ||
    windowSec <= 0 ||
    !Number.isFinite(hopSec) ||
    hopSec <= 0 ||
    !Number.isFinite(minBpm) ||
    !Number.isFinite(maxBpm) ||
    minBpm <= 0 ||
    maxBpm <= minBpm
  ) {
    return [];
  }

  const startTime = sorted[0].timeSec;
  const endTime = sorted[sorted.length - 1].timeSec;

  if (endTime <= startTime) {
    return [];
  }

  const candidates = createIntervalCandidates(minBpm, maxBpm);

  const windows = [];

  for (
    let startSec = startTime;
    startSec < endTime;
    startSec += hopSec
  ) {
    const endSec = Math.min(startSec + windowSec, endTime);

    const windowOnsets = sorted.filter(
      onset =>
        onset.timeSec >= startSec &&
        onset.timeSec < endSec
    );

    if (windowOnsets.length < 4) {
      windows.push({
        startSec,
        endSec,
        bpm: null,
        confidence: 0,
      });

      continue;
    }

    const intervals = [];

    for (let i = 1; i < windowOnsets.length; i++) {
      const interval =
        windowOnsets[i].timeSec -
        windowOnsets[i - 1].timeSec;

      if (interval > 0 && Number.isFinite(interval)) {
        const strength =
          Math.sqrt(
            windowOnsets[i].strength *
            windowOnsets[i - 1].strength
          );

        if (strength > 0) {
          intervals.push({
            interval,
            strength,
          });
        }
      }
    }

    if (intervals.length < 3) {
      windows.push({
        startSec,
        endSec,
        bpm: null,
        confidence: 0,
      });

      continue;
    }

    const estimate = estimateBeatInterval(intervals, candidates);

    if (!estimate) {
      windows.push({
        startSec,
        endSec,
        bpm: null,
        confidence: 0,
      });

      continue;
    }

    windows.push({
      startSec,
      endSec,
      bpm: normalizeBpm(60 / estimate.interval, minBpm, maxBpm),
      confidence: estimate.confidence,
    });
  }

  return windows;
}

/**
 * 局所テンポを連続したテンポ区間にまとめる。
 *
 * @param {Array} localTempos
 * @param {Object} options
 * @returns {Array}
 */
export function segmentTempoMap(
  localTempos,
  {
    changeThresholdBpm = 3,
    minSegmentSec = 8,
  } = {}
) {
  if (
    !Array.isArray(localTempos) ||
    !Number.isFinite(changeThresholdBpm) ||
    changeThresholdBpm < 0 ||
    !Number.isFinite(minSegmentSec) ||
    minSegmentSec < 0
  ) {
    return [];
  }

  if (localTempos.length === 0) {
    return [];
  }

  const sorted = [...localTempos].sort(
    (a, b) => a.startSec - b.startSec
  );

  const valid = sorted.filter(item =>
    item &&
    Number.isFinite(item.startSec) &&
    Number.isFinite(item.endSec) &&
    item.startSec >= 0 &&
    item.endSec > item.startSec &&
    (
      item.bpm === null ||
      (
        Number.isFinite(item.bpm) &&
        item.bpm > 0
      )
    ) &&
    Number.isFinite(item.confidence) &&
    item.confidence >= 0 &&
    item.confidence <= 1
  );

  if (valid.length === 0) {
    return [];
  }

  const groups = [];

  for (const item of valid) {
    if (item.bpm === null || item.confidence === 0) {
      continue;
    }

    const previous = groups[groups.length - 1];

    if (
      previous &&
      Math.abs(previous.bpm - item.bpm) <= changeThresholdBpm
    ) {
      previous.items.push(item);
      previous.endSec = item.endSec;

      previous.bpm = weightedAverage(previous.items);
      previous.confidence = averageConfidence(previous.items);
    } else {
      groups.push({
        startSec: item.startSec,
        endSec: item.endSec,
        bpm: item.bpm,
        confidence: item.confidence,
        items: [item],
      });
    }
  }

  if (groups.length === 0) {
    return [];
  }

  // 短すぎる区間を隣接区間に吸収する。
  let changed = true;

  while (changed && groups.length > 1) {
    changed = false;

    for (let i = 0; i < groups.length; i++) {
      const current = groups[i];
      const duration = current.endSec - current.startSec;

      if (duration >= minSegmentSec) {
        continue;
      }

      let targetIndex;

      if (i === 0) {
        targetIndex = 1;
      } else if (i === groups.length - 1) {
        targetIndex = i - 1;
      } else {
        const previousDiff = Math.abs(
          current.bpm - groups[i - 1].bpm
        );

        const nextDiff = Math.abs(
          current.bpm - groups[i + 1].bpm
        );

        targetIndex =
          previousDiff <= nextDiff ? i - 1 : i + 1;
      }

      const target = groups[targetIndex];

      target.items.push(...current.items);
      target.items.sort((a, b) => a.startSec - b.startSec);

      target.startSec = Math.min(
        target.startSec,
        current.startSec
      );

      target.endSec = Math.max(
        target.endSec,
        current.endSec
      );

      target.bpm = weightedAverage(target.items);
      target.confidence = averageConfidence(target.items);

      groups.splice(i, 1);

      changed = true;
      break;
    }
  }

  // 窓は重なっているため、隣り合う区間の境界は重なりの中点にそろえる。
  for (let i = 1; i < groups.length; i++) {
    const previous = groups[i - 1];
    const current = groups[i];

    if (previous.endSec > current.startSec) {
      const boundary = (previous.endSec + current.startSec) / 2;
      previous.endSec = boundary;
      current.startSec = boundary;
    }
  }

  return groups.map(group => ({
    startSec: group.startSec,
    endSec: group.endSec,
    bpm: group.bpm,
    confidence: group.confidence,
  }));
}

/**
 * confidence 加重平均を計算する。
 */
function weightedAverage(items) {
  let weightedSum = 0;
  let totalWeight = 0;

  for (const item of items) {
    weightedSum += item.bpm * item.confidence;
    totalWeight += item.confidence;
  }

  if (totalWeight === 0) {
    return items.reduce(
      (sum, item) => sum + item.bpm,
      0
    ) / items.length;
  }

  return weightedSum / totalWeight;
}

/**
 * confidence の平均を計算する。
 */
function averageConfidence(items) {
  return items.reduce(
    (sum, item) => sum + item.confidence,
    0
  ) / items.length;
}

/**
 * オンセットからテンポマップを生成する。
 *
 * @param {Array} onsets
 * @param {Object} options
 * @returns {{segments: Array, isVariable: boolean}}
 */
export function buildTempoMap(onsets, options = {}) {
  const sorted = normalizeOnsets(onsets);

  if (!sorted || sorted.length < 2) {
    return {
      segments: [],
      isVariable: false,
    };
  }

  const {
    windowSec = 8,
    hopSec = 2,
    minBpm = 60,
    maxBpm = 200,
    changeThresholdBpm = 3,
    minSegmentSec = 8,
  } = options;

  const localTempos = estimateLocalTempos(sorted, {
    windowSec,
    hopSec,
    minBpm,
    maxBpm,
  });

  const segments = segmentTempoMap(localTempos, {
    changeThresholdBpm,
    minSegmentSec,
  });

  return {
    segments,
    isVariable: segments.length >= 2,
  };
}
