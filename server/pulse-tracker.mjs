// [役割] テンポが徐々に変わっても拍（パルス）を追いかけて、1つずつの時刻とBPMを出す
const MIN_SCALE_SEC = 0.0005;
const MAD_TO_SIGMA = 1.4826;
const TUKEY_C = 4.685;
const MAX_PERIOD_CHANGE = 0.03;
function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function median(values) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}
function clamp(value, minimum, maximum) {
  return Math.max(minimum, Math.min(maximum, value));
}
function normalizeOptions(options) {
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    return null;
  }
  const {
    initialPeriodSec,
    initialPhaseSec,
    durationSec,
    windowPulses = 16,
    matchFraction = 0.2,
    maxPulses = 200000,
  } = options;
  if (
    !isFiniteNumber(initialPeriodSec) ||
    initialPeriodSec <= 0 ||
    !isFiniteNumber(initialPhaseSec) ||
    initialPhaseSec < 0 ||
    !isFiniteNumber(durationSec) ||
    durationSec < 0 ||
    !Number.isInteger(windowPulses) ||
    windowPulses < 3 ||
    !isFiniteNumber(matchFraction) ||
    matchFraction <= 0 ||
    matchFraction >= 0.5 ||
    !Number.isInteger(maxPulses) ||
    maxPulses < 1
  ) {
    return null;
  }
  return {
    initialPeriodSec,
    initialPhaseSec,
    durationSec,
    windowPulses,
    matchFraction,
    maxPulses,
  };
}
function normalizeOnsets(onsets) {
  if (!Array.isArray(onsets)) {
    return null;
  }
  const result = [];
  let previousTime = -Infinity;
  for (const onset of onsets) {
    if (!onset || typeof onset !== "object" || Array.isArray(onset)) {
      return null;
    }
    if (!isFiniteNumber(onset.timeSec)) {
      return null;
    }
    // An onset before the start of the audio cannot be a pulse; skip it, keep the rest.
    if (onset.timeSec < 0) {
      continue;
    }
    if (onset.timeSec < previousTime) {
      return null;
    }
    const weight = onset.weight === undefined ? 1 : onset.weight;
    if (!isFiniteNumber(weight) || weight < 0) {
      return null;
    }
    result.push({
      timeSec: onset.timeSec,
      weight,
    });
    previousTime = onset.timeSec;
  }
  return result;
}
/*
 * 3元連立方程式をガウス消去で解く。
 * 特異行列、数値的に不安定な行列の場合は null。
 */
function solve3x3(matrix, vector) {
  const rows = matrix.map((row, index) => [
    row[0],
    row[1],
    row[2],
    vector[index],
  ]);
  for (let column = 0; column < 3; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 3; row += 1) {
      if (Math.abs(rows[row][column]) > Math.abs(rows[pivot][column])) {
        pivot = row;
      }
    }
    if (Math.abs(rows[pivot][column]) < 1e-14) {
      return null;
    }
    [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
    const divisor = rows[column][column];
    for (let index = column; index < 4; index += 1) {
      rows[column][index] /= divisor;
    }
    for (let row = 0; row < 3; row += 1) {
      if (row === column) {
        continue;
      }
      const factor = rows[row][column];
      for (let index = column; index < 4; index += 1) {
        rows[row][index] -= factor * rows[column][index];
      }
    }
  }
  const solution = [
    rows[0][3],
    rows[1][3],
    rows[2][3],
  ];
  return solution.every(Number.isFinite) ? solution : null;
}
/*
 * 重み付き最小二乗法で、
 * t = a + b*x + c*x^2
 * を求める。
 *
 * x は最新のパルス番号を原点とするため、
 * 大きなパルス番号でも数値が不安定になりにくい。
 */
function fitWeightedQuadratic(points, originIndex, weights) {
  const matrix = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const vector = [0, 0, 0];
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index];
    const weight = weights[index];
    if (weight <= 0) {
      continue;
    }
    const x = point.k - originIndex;
    const x2 = x * x;
    const basis = [1, x, x2];
    for (let row = 0; row < 3; row += 1) {
      vector[row] += weight * basis[row] * point.timeSec;
      for (let column = 0; column < 3; column += 1) {
        matrix[row][column] +=
          weight * basis[row] * basis[column];
      }
    }
  }
  return solve3x3(matrix, vector);
}
/*
 * Tukey biweightを使ったロバストな二次回帰。
 *
 * 初期の最小二乗推定から残差を求め、
 * MADでスケールを推定して重みを更新する。
 */
function robustQuadraticFit(points, originIndex) {
  if (points.length < 3) {
    return null;
  }
  let weights = points.map((point) => point.weight);
  let coefficients = fitWeightedQuadratic(
    points,
    originIndex,
    weights,
  );
  if (!coefficients) {
    return null;
  }
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const residuals = points.map((point) => {
      const x = point.k - originIndex;
      const predicted =
        coefficients[0] +
        coefficients[1] * x +
        coefficients[2] * x * x;
      return point.timeSec - predicted;
    });
    const residualMedian = median(residuals);
    const deviations = residuals.map((residual) =>
      Math.abs(residual - residualMedian),
    );
    const scale = Math.max(
      MIN_SCALE_SEC,
      median(deviations) * MAD_TO_SIGMA,
    );
    const cutoff = TUKEY_C * scale;
    weights = points.map((point, index) => {
      const normalizedResidual =
        Math.abs(residuals[index] - residualMedian) / cutoff;
      if (normalizedResidual >= 1) {
        return 0;
      }
      const tukeyWeight =
        (1 - normalizedResidual * normalizedResidual) ** 2;
      return point.weight * tukeyWeight;
    });
    const nextCoefficients = fitWeightedQuadratic(
      points,
      originIndex,
      weights,
    );
    if (!nextCoefficients) {
      break;
    }
    coefficients = nextCoefficients;
  }
  return coefficients;
}
function limitPeriodChange(candidatePeriod, previousPeriod) {
  const minimum = previousPeriod * (1 - MAX_PERIOD_CHANGE);
  const maximum = previousPeriod * (1 + MAX_PERIOD_CHANGE);
  return clamp(candidatePeriod, minimum, maximum);
}
/**
 * Second pass over the whole song: each pulse time is the value at k of a robust quadratic
 * fitted to the matches within ±window pulses of k (same piece only). Centred fits average
 * onset jitter instead of extrapolating it. Pulses without enough matches nearby keep the
 * online estimate; the period is the fitted slope.
 */
function smoothCentered(pulses, matches, windowPulses) {
  if (matches.length < 3) return pulses;
  const pieceOf = new Map(matches.map((m) => [m.k, m.piece]));
  let lastPiece = matches[0].piece;
  const pulsePiece = pulses.map((_, k) => {
    if (pieceOf.has(k)) lastPiece = pieceOf.get(k);
    return lastPiece;
  });
  let lo = 0;
  return pulses.map((pulse, k) => {
    while (lo < matches.length && matches[lo].k < k - windowPulses) lo += 1;
    const near = [];
    for (let i = lo; i < matches.length && matches[i].k <= k + windowPulses; i += 1) {
      if (matches[i].piece === pulsePiece[k]) near.push(matches[i]);
    }
    const hasBothSides = near.some((m) => m.k <= k) && near.some((m) => m.k >= k);
    if (near.length < 5 || !hasBothSides) return pulse;
    const coefficients = robustQuadraticFit(near, k);
    if (!coefficients) return pulse;
    const [a, b] = coefficients;
    if (!(b > 0) || !Number.isFinite(a)) return pulse;
    return { timeSec: a, periodSec: b, bpm: 60 / b };
  });
}

/**
 * オンセット列から、テンポ変化に追従するパルス列を生成する。
 *
 * @param {{timeSec:number, weight?:number}[]} onsets
 * @param {{
 *   initialPeriodSec:number,
 *   initialPhaseSec:number,
 *   durationSec:number,
 *   windowPulses?:number,
 *   matchFraction?:number,
 *   maxPulses?:number
 * }} options
 * @returns {Array<{timeSec:number, periodSec:number, bpm:number}>}
 */
export function trackPulses(onsets, options) {
  try {
    const normalizedOptions = normalizeOptions(options);
    const normalizedOnsets = normalizeOnsets(onsets);
    if (!normalizedOptions || !normalizedOnsets) {
      return [];
    }
    const {
      initialPeriodSec,
      initialPhaseSec,
      durationSec,
      windowPulses,
      matchFraction,
      maxPulses,
    } = normalizedOptions;
    if (initialPhaseSec > durationSec) {
      return [];
    }
    const result = [];
    const matchedPoints = [];
    let onsetCursor = 0;
    let currentTimeSec = initialPhaseSec;
    let currentPeriodSec = initialPeriodSec;
    let pulseIndex = 0;
    // Every match, for the centred second pass.
    const allMatches = [];
    const piece = 0;
    while (
      currentTimeSec <= durationSec &&
      result.length < maxPulses
    ) {
      result.push({
        timeSec: currentTimeSec,
        periodSec: currentPeriodSec,
        bpm: 60 / currentPeriodSec,
      });
      // Sudden tempo steps are the piecewise fitter's job (beat-timing.mjs fitVariableGrid);
      // this tracker follows gradual change and silences.
      const tolerance = currentPeriodSec * matchFraction;
      // 予測位置より十分に早いオンセットは対応候補から除外する。
      while (
        onsetCursor < normalizedOnsets.length &&
        normalizedOnsets[onsetCursor].timeSec <
          currentTimeSec - tolerance
      ) {
        onsetCursor += 1;
      }
      // 予測位置に最も近いオンセットを探す。
      let matchedOnset = null;
      let matchedIndex = -1;
      let bestDistance = Infinity;
      for (
        let index = onsetCursor;
        index < normalizedOnsets.length;
        index += 1
      ) {
        const onset = normalizedOnsets[index];
        const distance = onset.timeSec - currentTimeSec;
        if (distance > tolerance) {
          break;
        }
        if (Math.abs(distance) < bestDistance) {
          bestDistance = Math.abs(distance);
          matchedOnset = onset;
          matchedIndex = index;
        }
      }
      if (matchedOnset && matchedOnset.weight > 0) {
        allMatches.push({ k: pulseIndex, timeSec: matchedOnset.timeSec, weight: matchedOnset.weight, piece });
        matchedPoints.push({
          k: pulseIndex,
          timeSec: matchedOnset.timeSec,
          weight: matchedOnset.weight,
        });
        // 対応済みオンセットを再利用しない。
        onsetCursor = matchedIndex + 1;
      }
      // 最新 windowPulses 個のパルス範囲に対応する点だけを残す。
      const minimumIndex = pulseIndex - windowPulses + 1;
      // Keep the last few matches even through a silence, so the tempo trend carries on.
      while (
        matchedPoints.length > 8 &&
        matchedPoints[0].k < minimumIndex
      ) {
        matchedPoints.shift();
      }
      let nextPeriodSec = currentPeriodSec;
      let nextTimeSec = currentTimeSec + currentPeriodSec;
      if (matchedPoints.length === 2) {
        // Right after a re-lock: the spacing of the last two matches is the best tempo guess.
        const [p0, p1] = matchedPoints;
        const spacing = (p1.timeSec - p0.timeSec) / (p1.k - p0.k);
        if (spacing > 0) {
          nextPeriodSec = clamp(spacing, currentPeriodSec * 0.7, currentPeriodSec * 1.3);
          nextTimeSec = currentTimeSec + nextPeriodSec;
        }
      }
      if (matchedPoints.length >= 3) {
        const coefficients = robustQuadraticFit(
          matchedPoints,
          pulseIndex,
        );
        if (coefficients) {
          const [, b, c] = coefficients;
          const candidateInterval = b + c;
          const candidatePeriod = b + 2 * c;
          if (
            Number.isFinite(candidateInterval) &&
            candidateInterval > 0 &&
            Number.isFinite(candidatePeriod) &&
            candidatePeriod > 0
          ) {
            const limitedInterval = limitPeriodChange(
              candidateInterval,
              currentPeriodSec,
            );
            nextPeriodSec = limitPeriodChange(
              candidatePeriod,
              currentPeriodSec,
            );
            nextTimeSec = currentTimeSec + limitedInterval;
          }
        }
      }
      pulseIndex += 1;
      currentPeriodSec = nextPeriodSec;
      currentTimeSec = nextTimeSec;
      if (
        !Number.isFinite(currentTimeSec) ||
        !Number.isFinite(currentPeriodSec) ||
        currentPeriodSec <= 0
      ) {
        break;
      }
    }
    return smoothCentered(result, allMatches, windowPulses);
  } catch {
    return [];
  }
}
