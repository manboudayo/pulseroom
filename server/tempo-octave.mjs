// [役割] 局所テンポの倍・半分の取り違えを直し、本当のテンポ変化だけを区間として残す
const DEFAULT_FACTORS = Object.freeze([1 / 3, 1 / 2, 2 / 3, 1, 1.5, 2, 3]);
const CONTIGUITY_EPSILON_SEC = 1e-6;
/**
 * BPMをreferenceBpmに対する候補倍率で補正する。
 * 元のBPMが基準の±25%以内なら、実際のテンポ変化を保護するため補正しない。
 */
export function foldToReference(bpm, referenceBpm, options = {}) {
  try {
    if (!options || typeof options !== 'object' || Array.isArray(options)) {
      return bpm;
    }
    const { factors = DEFAULT_FACTORS, tolerance = 0.12 } = options;
    if (
      !Number.isFinite(bpm) || bpm <= 0 ||
      !Number.isFinite(referenceBpm) || referenceBpm <= 0 ||
      !Array.isArray(factors) ||
      !Number.isFinite(tolerance) || tolerance < 0 || tolerance >= 1
    ) {
      return bpm;
    }
    // 基準から±25%以内にある値は、倍・半分の誤検出とみなさない。
    const originalRatio = bpm / referenceBpm;
    if (originalRatio >= 0.75 && originalRatio <= 1.25) {
      return bpm;
    }
    const validFactors = factors.filter(
      (factor) => Number.isFinite(factor) && factor > 0,
    );
    if (validFactors.length === 0) return bpm;
    let bestCandidate = bpm;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const factor of validFactors) {
      const candidate = bpm * factor;
      if (!Number.isFinite(candidate) || candidate <= 0) continue;
      const distance = Math.abs(Math.log(candidate / referenceBpm));
      if (distance < bestDistance) {
        bestDistance = distance;
        bestCandidate = candidate;
      }
    }
    if (bestDistance === Number.POSITIVE_INFINITY) return bpm;
    const foldedRatio = bestCandidate / referenceBpm;
    if (Math.abs(foldedRatio - 1) > tolerance) return bpm;
    return bestCandidate;
  } catch {
    return bpm;
  }
}
function validateSegments(segments, referenceBpm, options) {
  if (!Array.isArray(segments)) return false;
  if (!Number.isFinite(referenceBpm) || referenceBpm <= 0) return false;
  if (!options || typeof options !== 'object' || Array.isArray(options)) return false;
  const { minDurationSec, minChangeRatio } = options;
  if (!Number.isFinite(minDurationSec) || minDurationSec < 0) return false;
  if (!Number.isFinite(minChangeRatio) || minChangeRatio < 0) return false;
  let previousEnd = null;
  for (const segment of segments) {
    if (!segment || typeof segment !== 'object' || Array.isArray(segment)) return false;
    const { startSec, endSec, bpm, confidence } = segment;
    if (
      !Number.isFinite(startSec) || startSec < 0 ||
      !Number.isFinite(endSec) || endSec <= startSec ||
      !Number.isFinite(bpm) || bpm <= 0 ||
      !Number.isFinite(confidence) || confidence < 0 || confidence > 1
    ) {
      return false;
    }
    if (
      previousEnd !== null &&
      Math.abs(startSec - previousEnd) > CONTIGUITY_EPSILON_SEC
    ) {
      return false;
    }
    previousEnd = endSec;
  }
  return true;
}
function durationOf(segment) {
  return segment.endSec - segment.startSec;
}
function mergeSegments(left, right) {
  const leftDuration = durationOf(left);
  const rightDuration = durationOf(right);
  const totalDuration = leftDuration + rightDuration;
  return {
    startSec: left.startSec,
    endSec: right.endSec,
    bpm: (
      left.bpm * leftDuration + right.bpm * rightDuration
    ) / totalDuration,
    confidence: (
      left.confidence * leftDuration + right.confidence * rightDuration
    ) / totalDuration,
    folded: left.folded || right.folded,
  };
}
function relativeBpmDifference(a, b) {
  const reference = (a + b) / 2;
  return Math.abs(a - b) / reference;
}
function mergeSmallChanges(segments, minChangeRatio) {
  let changed = true;
  while (changed && segments.length > 1) {
    changed = false;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const left = segments[index];
      const right = segments[index + 1];
      if (relativeBpmDifference(left.bpm, right.bpm) < minChangeRatio) {
        segments.splice(index, 2, mergeSegments(left, right));
        changed = true;
        break;
      }
    }
  }
}
function absorbShortSegments(segments, minDurationSec) {
  while (segments.length > 1) {
    const shortIndex = segments.findIndex(
      (segment) => durationOf(segment) < minDurationSec,
    );
    if (shortIndex === -1) break;
    let neighborIndex;
    if (shortIndex === 0) {
      neighborIndex = 1;
    } else if (shortIndex === segments.length - 1) {
      neighborIndex = shortIndex - 1;
    } else {
      const currentBpm = segments[shortIndex].bpm;
      const leftDistance = Math.abs(
        Math.log(currentBpm / segments[shortIndex - 1].bpm),
      );
      const rightDistance = Math.abs(
        Math.log(currentBpm / segments[shortIndex + 1].bpm),
      );
      // 同距離なら左側へ吸収し、結果を決定的にする。
      neighborIndex = leftDistance <= rightDistance
        ? shortIndex - 1
        : shortIndex + 1;
    }
    const leftIndex = Math.min(shortIndex, neighborIndex);
    const rightIndex = Math.max(shortIndex, neighborIndex);
    const merged = mergeSegments(segments[leftIndex], segments[rightIndex]);
    segments.splice(leftIndex, 2, merged);
  }
}
/**
 * 倍・半分の取り違えを補正し、小さな変化と短い外れ区間を整理する。
 * 入力配列・入力オブジェクトは変更しない。不正入力時は空配列を返す。
 */
export function stabilizeTempoSegments(segments, options = {}) {
  try {
    if (!options || typeof options !== 'object' || Array.isArray(options)) return [];
    const {
      referenceBpm,
      minDurationSec = 8,
      minChangeRatio = 0.02,
      factors = DEFAULT_FACTORS,
    } = options;
    const validationOptions = { minDurationSec, minChangeRatio };
    if (!validateSegments(segments, referenceBpm, validationOptions)) return [];
    if (segments.length === 0) return [];
    const stabilized = segments.map((segment) => {
      const foldedBpm = foldToReference(segment.bpm, referenceBpm, { factors });
      return {
        startSec: segment.startSec,
        endSec: segment.endSec,
        bpm: foldedBpm,
        confidence: segment.confidence,
        folded: foldedBpm !== segment.bpm,
      };
    });
    // (2) 小さなテンポ差を先に結合
    mergeSmallChanges(stabilized, minChangeRatio);
    // (3) 短い区間を、BPMが近い隣の区間へ吸収
    absorbShortSegments(stabilized, minDurationSec);
    // (4) 吸収後に隣接した小さなテンポ差をもう一度結合
    mergeSmallChanges(stabilized, minChangeRatio);
    return stabilized;
  } catch {
    return [];
  }
}
