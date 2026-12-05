// [役割] テンポの行を「曲全体で一定のBPM」にまとめる（キメや揺れに引っ張られた細かいテンポ変化を、まとめて消す手直し。拍子の行は触らない）
import type { TempoRow } from "./timeline-grid";

/** One tempo row from the first row's start: the time-weighted mean of the rows' tempos (a ramp counts as its middle). */
export function lockTempo(tempoRows: readonly TempoRow[], durationSec: number): TempoRow[] {
  if (tempoRows.length === 0) return [];
  let weighted = 0;
  let total = 0;
  tempoRows.forEach((row, i) => {
    const end = i + 1 < tempoRows.length ? tempoRows[i + 1].startSec : Math.max(durationSec, row.startSec);
    const span = Math.max(0, end - row.startSec);
    const bpm = row.bpmEnd == null ? row.bpm : (row.bpm + row.bpmEnd) / 2;
    weighted += bpm * span;
    total += span;
  });
  const bpm = total > 0 ? weighted / total : tempoRows[0].bpm;
  return [{ startSec: tempoRows[0].startSec, bpm: Math.round(bpm * 1e6) / 1e6, bpmEnd: null }];
}
