// [役割] 手動タイムテーブルで、連続する7/8の行を2小節ずつ7/4にまとめる（行の分割位置と、まとめられない理由を計算する）
import { timelineBeats, type TimelineRows } from "./timeline";
import type { MeterRow } from "./timeline-grid";

export type MergeResult =
  | { ok: true; meterRows: MeterRow[]; sevenFour: number; leftover: number }
  | { ok: false; reason: string };

const EDGE_SEC = 1e-5;
const round6 = (value: number) => Number(value.toFixed(6));

/**
 * Turns the 7/8 row at `index` into 7/4: two 7/8 bars (14 eighths) become one 7/4 bar, so the
 * click goes from eighth-note to quarter-note spacing (7 clicks per bar, bar length unchanged).
 * With an odd number of bars the last one stays 7/8 in a new row. Nothing else in the table moves.
 *
 * Refused when the row is not 7/8, has fewer than two bars, or a tempo row starts inside the
 * bars that would be joined (a bar must not straddle a tempo change).
 */
export function mergeSevenEighths(rows: TimelineRows, index: number, durationSec: number | null): MergeResult {
  const row = rows.meterRows[index];
  if (!row) return { ok: false, reason: "行が見つかりません" };
  if (row.numerator !== 7 || row.denominator !== 8) return { ok: false, reason: "7/8の行だけまとめられます" };
  const endSec = rows.meterRows[index + 1]?.startSec ?? durationSec;
  if (endSec === null || !Number.isFinite(endSec)) return { ok: false, reason: "曲の長さが分からないので、最後の行はまとめられません" };

  const heads = timelineBeats(rows, Math.max(endSec, durationSec ?? 0), 1000)
    .filter((beat) => beat.beatInBar === 0 && beat.timeSec >= row.startSec - EDGE_SEC && beat.timeSec < endSec - EDGE_SEC)
    .map((beat) => beat.timeSec);
  if (heads.length < 2) return { ok: false, reason: "7/8が2小節以上ある行だけまとめられます" };

  const pairs = Math.floor(heads.length / 2);
  const leftover = heads.length % 2;
  const mergedEnd = leftover ? heads[heads.length - 1] : endSec;
  for (const tempo of rows.tempoRows) {
    if (tempo.startSec > heads[0] + EDGE_SEC && tempo.startSec < mergedEnd - EDGE_SEC) {
      // a tempo row exactly at a pair boundary is fine; one inside a 14-eighth bar is not
      const onBoundary = heads.some((t, i) => i % 2 === 0 && Math.abs(t - tempo.startSec) < EDGE_SEC);
      if (!onBoundary) return { ok: false, reason: "テンポが変わる位置が、まとめる小節の途中にあります" };
    }
  }

  const next = rows.meterRows.map((r) => ({ ...r }));
  next[index] = { ...next[index], numerator: 7, denominator: 4 };
  if (leftover) next.splice(index + 1, 0, { startSec: round6(heads[heads.length - 1]), numerator: 7, denominator: 8 });
  return { ok: true, meterRows: next, sevenFour: pairs, leftover };
}
