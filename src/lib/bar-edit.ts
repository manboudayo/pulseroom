// [役割] 小節を1つずつ確認・直すための部品（小節の一覧を作る、分ける・つなぐ・3/4⇄6/8の読み替え、そして拍子の行に戻す）。拍の時刻は変えず、小節のまとめ方だけを変える
import { METER_OPTIONS } from "./meters";
import { buildTimelineGrid, type MeterRow, type TempoRow } from "./timeline-grid";

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
/** The other way to read the same bar length (3/4 ⇄ 6/8, 6/4 ⇄ 12/8, 5/4 ⇄ 10/8), or null when the timetable has no such meter. */
export function unitTwin(numerator: number, denominator: 4 | 8): { numerator: number; denominator: 4 | 8 } | null {
  const twin = denominator === 4 ? { numerator: numerator * 2, denominator: 8 as const } : numerator % 2 === 0 ? { numerator: numerator / 2, denominator: 4 as const } : null;
  return twin && (METER_OPTIONS as readonly string[]).includes(`${twin.numerator}/${twin.denominator}`) ? twin : null;
}

export interface BarInfo {
  /** Start of the bar (seconds). */
  startSec: number;
  numerator: number;
  denominator: 4 | 8;
  /** Times of the beats that exist in the bar (the last bar of the song may be cut short). */
  beatTimes: number[];
}

const fromZero = <T extends { startSec: number }>(list: T[]) => list.map((row, i) => (i === 0 ? { ...row, startSec: 0 } : row));

/** Every bar of the current timetable, in order. */
export function barsFromGrid(meterRows: readonly MeterRow[], tempoRows: readonly TempoRow[], firstDownbeatSec: number | null, durationSec: number): BarInfo[] {
  if (!meterRows.length || !tempoRows.length || !(durationSec > 0)) return [];
  const rows = fromZero([...meterRows]);
  const first = Math.max(0, firstDownbeatSec ?? meterRows[0]!.startSec);
  const beats = buildTimelineGrid(rows, fromZero([...tempoRows]), first, durationSec);
  const bars: BarInfo[] = [];
  let current = -1;
  for (const beat of beats) {
    if (beat.bar !== current) {
      current = beat.bar;
      let active = rows[0]!;
      for (const r of rows) if (r.startSec <= beat.timeSec + 1e-5) active = r;
      bars.push({ startSec: beat.timeSec, numerator: active.numerator, denominator: active.denominator as 4 | 8, beatTimes: [] });
    }
    bars[bars.length - 1]!.beatTimes.push(beat.timeSec);
  }
  return bars;
}

/** Back to timetable rows: consecutive bars with the same meter share one row. */
export function meterRowsFromBars(bars: readonly BarInfo[]): MeterRow[] {
  const rows: MeterRow[] = [];
  for (const bar of bars) {
    const last = rows[rows.length - 1];
    if (last && last.numerator === bar.numerator && last.denominator === bar.denominator) continue;
    rows.push({ startSec: round6(bar.startSec), numerator: bar.numerator, denominator: bar.denominator });
  }
  return rows;
}

/** Split bar `index` after `afterBeats` beats into two bars. Unchanged if that cannot be done. */
export function splitBar(bars: readonly BarInfo[], index: number, afterBeats: number): BarInfo[] {
  const bar = bars[index];
  if (!bar || !Number.isInteger(afterBeats) || afterBeats < 1 || afterBeats >= bar.numerator || bar.beatTimes.length <= afterBeats) return [...bars];
  const head: BarInfo = { startSec: bar.startSec, numerator: afterBeats, denominator: bar.denominator, beatTimes: bar.beatTimes.slice(0, afterBeats) };
  const tail: BarInfo = { startSec: bar.beatTimes[afterBeats]!, numerator: bar.numerator - afterBeats, denominator: bar.denominator, beatTimes: bar.beatTimes.slice(afterBeats) };
  return [...bars.slice(0, index), head, tail, ...bars.slice(index + 1)];
}

/** Join bar `index` with the next one (same note unit only). Unchanged if that cannot be done. */
export function mergeBars(bars: readonly BarInfo[], index: number): BarInfo[] {
  const a = bars[index];
  const b = bars[index + 1];
  if (!a || !b || a.denominator !== b.denominator || a.numerator + b.numerator > 24) return [...bars];
  const joined: BarInfo = { startSec: a.startSec, numerator: a.numerator + b.numerator, denominator: a.denominator, beatTimes: [...a.beatTimes, ...b.beatTimes] };
  return [...bars.slice(0, index), joined, ...bars.slice(index + 2)];
}

/** Read the same bar length the other way: 3/4 ⇄ 6/8, 6/4 ⇄ 12/8 (same duration, different beat count). Unchanged if the bar has no such twin. */
export function swapUnit(bars: readonly BarInfo[], index: number): BarInfo[] {
  const bar = bars[index];
  if (!bar) return [...bars];
  const twin = unitTwin(bar.numerator, bar.denominator);
  if (!twin) return [...bars];
  const { numerator, denominator } = twin;
  // the beats inside change (quarters ⇄ eighths), so the grid is rebuilt from the rows; keep the old times only as a placeholder
  return [...bars.slice(0, index), { ...bar, numerator, denominator }, ...bars.slice(index + 1)];
}
