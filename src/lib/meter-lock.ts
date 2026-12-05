// [役割] 拍子の行を「曲全体で1つの拍子」にまとめる（誤検出の拍子変更をまとめて消す一括の手直し。テンポの行は触らない）
import type { MeterRow } from "./timeline-grid";

/** One meter row from the first row's start to the end of the song. */
export function lockMeter(meterRows: readonly MeterRow[], meter: { numerator: number; denominator: number }): MeterRow[] {
  if (meterRows.length === 0) return [];
  return [{ startSec: meterRows[0].startSec, numerator: meter.numerator, denominator: meter.denominator }];
}
