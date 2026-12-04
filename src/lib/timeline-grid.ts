// [役割] 拍子・テンポのタイムテーブルから、クリックを鳴らす拍の列を作る
export interface MeterRow {
  startSec: number;
  numerator: number;
  denominator: number;
}
export interface TempoRow {
  startSec: number;
  bpm: number;
  bpmEnd: number | null;
}
export interface GridBeat {
  timeSec: number;
  bar: number;
  beatInBar: number;
  accent: boolean;
  unit: 4 | 8;
}
const TIME_EPSILON = 1e-10;
const INTEGRAL_EPSILON = 1e-12;
/** 行の開始時刻の丸め誤差（6桁＝最大0.5µs）と手入力の差を吸収する。拍の長さ（数十ms）よりずっと小さい。 */
const ROW_START_TOLERANCE_SEC = 1e-5;
function isFinitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}
function validateMeterRows(rows: MeterRow[]): boolean {
  if (!Array.isArray(rows) || rows.length === 0) return false;
  let previousStart = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (
      row === null ||
      typeof row !== 'object' ||
      !Number.isFinite(row.startSec) ||
      row.startSec < 0 ||
      !Number.isInteger(row.numerator) ||
      row.numerator <= 0 ||
      (row.denominator !== 4 && row.denominator !== 8) ||
      row.startSec <= previousStart
    ) {
      return false;
    }
    previousStart = row.startSec;
  }
  return true;
}
function validateTempoRows(rows: TempoRow[]): boolean {
  if (!Array.isArray(rows) || rows.length === 0) return false;
  let previousStart = Number.NEGATIVE_INFINITY;
  for (const row of rows) {
    if (
      row === null ||
      typeof row !== 'object' ||
      !Number.isFinite(row.startSec) ||
      row.startSec < 0 ||
      !isFinitePositive(row.bpm) ||
      (row.bpmEnd !== null && !isFinitePositive(row.bpmEnd)) ||
      row.startSec <= previousStart
    ) {
      return false;
    }
    previousStart = row.startSec;
  }
  return true;
}
function findActiveRowIndex<T extends { startSec: number }>(
  rows: T[],
  timeSec: number,
): number {
  let low = 0;
  let high = rows.length - 1;
  let answer = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (rows[middle].startSec <= timeSec) {
      answer = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return answer;
}
function getTempoInterval(
  rows: TempoRow[],
  rowIndex: number,
  durationSec: number,
): { endSec: number; slope: number } | null {
  const row = rows[rowIndex];
  const nextRow = rows[rowIndex + 1];
  // bpmEnd がある場合、その値に到達するのは次の行の開始時刻。
  // 最終行の場合は durationSec を区間終端とする。
  const nominalEndSec = nextRow
    ? nextRow.startSec
    : durationSec;
  // 計算対象の終了時刻は durationSec で切る。
  const endSec = Math.min(nominalEndSec, durationSec);
  if (
    nominalEndSec <= row.startSec ||
    endSec <= row.startSec
  ) {
    return null;
  }
  if (row.bpmEnd === null) {
    return {
      endSec,
      slope: 0,
    };
  }
  return {
    endSec,
    // durationSec が次の行より手前でも、
    // bpmEnd は本来の区間終端で成立する。
    slope: (
      row.bpmEnd - row.bpm
    ) / (
      nominalEndSec - row.startSec
    ),
  };
}
/**
 * 現在時刻から指定された4分音符拍数だけ進んだ時刻を求める。
 *
 * BPMは時間に対して区分的に線形とし、
 * BPM / 60 を積分して拍位置を決める。
 */
function advanceByQuarterBeats(
  startTimeSec: number,
  quarterBeats: number,
  tempoRows: TempoRow[],
  durationSec: number,
): number | null {
  let timeSec = startTimeSec;
  let remainingBeats = quarterBeats;
  while (remainingBeats > INTEGRAL_EPSILON) {
    if (timeSec >= durationSec - TIME_EPSILON) {
      return null;
    }
    const rowIndex = findActiveRowIndex(
      tempoRows,
      timeSec + TIME_EPSILON,
    );
    if (rowIndex < 0) return null;
    const row = tempoRows[rowIndex];
    const interval = getTempoInterval(
      tempoRows,
      rowIndex,
      durationSec,
    );
    if (!interval) return null;
    const segmentEndSec = interval.endSec;
    const availableSec = segmentEndSec - timeSec;
    if (availableSec <= TIME_EPSILON) {
      // 区間境界なら次のテンポ行へ進む。
      timeSec = segmentEndSec;
      continue;
    }
    // 現在時刻のBPM。
    const bpmAtTime =
      row.bpm +
      interval.slope * (timeSec - row.startSec);
    // 現在の区間終端のBPM。
    const bpmAtEnd =
      bpmAtTime +
      interval.slope * availableSec;
    if (
      !isFinitePositive(bpmAtTime) ||
      !isFinitePositive(bpmAtEnd)
    ) {
      return null;
    }
    // 区間内で進める4分音符拍数。
    //
    // ∫ BPM / 60 dt
    const availableBeats = (
      bpmAtTime * availableSec +
      0.5 *
        interval.slope *
        availableSec *
        availableSec
    ) / 60;
    if (
      remainingBeats <=
      availableBeats + INTEGRAL_EPSILON
    ) {
      const targetBpmSeconds = remainingBeats * 60;
      let deltaSec: number;
      if (Math.abs(interval.slope) < 1e-14) {
        // 一定テンポの場合。
        deltaSec = targetBpmSeconds / bpmAtTime;
      } else {
        // 二次方程式を解いて到達時刻を求める。
        const discriminant =
          bpmAtTime * bpmAtTime +
          2 * interval.slope * targetBpmSeconds;
        if (
          discriminant < 0 ||
          !Number.isFinite(discriminant)
        ) {
          return null;
        }
        const root = Math.sqrt(discriminant);
        const denominator = bpmAtTime + root;
        // 数値的に安定した解。
        deltaSec = denominator !== 0
          ? (2 * targetBpmSeconds) / denominator
          : (root - bpmAtTime) / interval.slope;
      }
      if (
        !Number.isFinite(deltaSec) ||
        deltaSec < 0
      ) {
        return null;
      }
      const result = timeSec + deltaSec;
      return result <= durationSec + TIME_EPSILON
        ? result
        : null;
    }
    // この区間内では拍が到達しないため、
    // 区間全体の拍数を消費して次の区間へ進む。
    remainingBeats -= availableBeats;
    timeSec = segmentEndSec;
  }
  return timeSec;
}
/**
 * 拍子・テンポのタイムテーブルから、クリック用の拍イベント列を生成する。
 *
 * durationSec はタイムライン上の終了時刻（秒）。
 * 入力データは変更しない。
 */
export function buildTimelineGrid(
  meterRows: MeterRow[],
  tempoRows: TempoRow[],
  firstDownbeatSec: number,
  durationSec: number,
): GridBeat[] {
  try {
    if (
      !validateMeterRows(meterRows) ||
      !validateTempoRows(tempoRows) ||
      !Number.isFinite(firstDownbeatSec) ||
      firstDownbeatSec < 0 ||
      !Number.isFinite(durationSec) ||
      durationSec < 0 ||
      firstDownbeatSec > durationSec
    ) {
      return [];
    }
    const initialMeterIndex = findActiveRowIndex(
      meterRows,
      firstDownbeatSec,
    );
    const initialTempoIndex = findActiveRowIndex(
      tempoRows,
      firstDownbeatSec,
    );
    if (
      initialMeterIndex < 0 ||
      initialTempoIndex < 0
    ) {
      return [];
    }
    const result: GridBeat[] = [];
    let timeSec = firstDownbeatSec;
    let bar = 1;
    let beatInBar = 1;
    let activeMeter = meterRows[initialMeterIndex];
    let iterations = 0;
    const maxBeats = 2_000_000;
    while (timeSec <= durationSec + TIME_EPSILON) {
      if (++iterations > maxBeats) {
        return [];
      }
      // 拍子行は小節頭でのみ更新する。
      // 小節途中に拍子行が変わっても次の小節から反映する。
      if (beatInBar === 1) {
        // サーバーの開始時刻は小数6桁に丸められるため、積分で求めた小節頭が行の開始より
        // 1µs未満だけ手前になることがある。許容を入れないと前の拍子で余分な1小節を作り、以降の拍が全部ずれる。
        const nextMeterIndex = findActiveRowIndex(
          meterRows,
          timeSec + ROW_START_TOLERANCE_SEC,
        );
        if (nextMeterIndex < 0) return [];
        activeMeter = meterRows[nextMeterIndex];
      }
      const unit: 4 | 8 =
        activeMeter.denominator === 4
          ? 4
          : 8;
      result.push({
        timeSec,
        bar,
        beatInBar,
        accent: beatInBar === 1,
        unit,
      });
      // 4分音符単位で次の拍まで進む量。
      // x/4 なら1、x/8 なら0.5。
      const quarterBeatLength =
        activeMeter.denominator === 4
          ? 1
          : 0.5;
      const nextTimeSec = advanceByQuarterBeats(
        timeSec,
        quarterBeatLength,
        tempoRows,
        durationSec,
      );
      if (nextTimeSec === null) {
        break;
      }
      // 小節の最後の拍なら次の小節へ。
      if (beatInBar >= activeMeter.numerator) {
        bar += 1;
        beatInBar = 1;
      } else {
        beatInBar += 1;
      }
      timeSec = nextTimeSec;
    }
    return result;
  } catch {
    return [];
  }
}
