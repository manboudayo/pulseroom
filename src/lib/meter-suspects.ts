// [役割] 拍子タイムテーブルで「自動推定が怪しいかもしれない行」に印をつける（見直す場所の目安。正誤の判定ではない）
import { timelineBeats, type TimelineRows } from "./timeline";

/** 1〜2小節で終わる区間は、細切れの誤検出か、本物の短い変拍子かを人が聴いて決める。 */
export const SHORT_RUN_BARS = 2;

/**
 * Rows worth a second look: a 1/x bar, or a run of at most two bars (not the first row).
 * Returns row index → short reason. A flagged row can still be right; this only tells the
 * reviewer where to listen first.
 */
export function suspectMeterRows(rows: TimelineRows, durationSec: number | null): Map<number, string> {
  const out = new Map<number, string>();
  const meterRows = rows.meterRows;
  if (meterRows.length < 2 || durationSec === null || !Number.isFinite(durationSec) || durationSec <= 0) return out;
  const heads = timelineBeats(rows, durationSec, 1000).filter((beat) => beat.beatInBar === 0).map((beat) => beat.timeSec);
  const EDGE = 1e-5;
  meterRows.forEach((row, index) => {
    const endSec = meterRows[index + 1]?.startSec ?? durationSec;
    const bars = heads.filter((t) => t >= row.startSec - EDGE && t < endSec - EDGE).length;
    if (row.numerator === 1) out.set(index, "1拍だけの小節です（細切れの誤検出の可能性）");
    else if (index > 0 && index < meterRows.length - 1 && bars > 0 && bars <= SHORT_RUN_BARS) out.set(index, `${bars}小節だけの区間です（前後と違う拍子が本当に必要か確認）`);
  });
  return out;
}
