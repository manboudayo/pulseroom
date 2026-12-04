// [役割] 自動推定の拍子・テンポ表と、手で直した表のどちらを使うかを決め、クリック用の拍（BeatMarker）に変える
import type { BeatMarker, ManualTimeline, RhythmAnalysis } from "../domain/music";
import { buildTimelineGrid, type MeterRow, type TempoRow } from "./timeline-grid";

export interface TimelineRows {
  meterRows: MeterRow[];
  tempoRows: TempoRow[];
  firstDownbeatSec: number | null;
}

/** Rows from the server's automatic estimate (empty when the analysis has none). */
export function timelineFromAnalysis(rhythm: RhythmAnalysis): TimelineRows {
  const segments = rhythm.meterMap?.segments ?? [];
  const tempo = rhythm.tempoTimeline ?? [];
  return {
    meterRows: segments.map((s) => ({ startSec: s.startSec, numerator: s.numerator, denominator: s.denominator })),
    tempoRows: tempo.map((t) => ({ startSec: t.startSec, bpm: t.bpm, bpmEnd: t.bpmEnd ?? null })),
    firstDownbeatSec: rhythm.meterMap?.firstDownbeatSec ?? segments[0]?.startSec ?? null,
  };
}

/** The user's corrected table wins; otherwise the automatic one. */
export function activeTimeline(manual: ManualTimeline | null | undefined, auto: TimelineRows): TimelineRows & { manual: boolean } {
  if (manual && manual.meterRows.length > 0 && manual.tempoRows.length > 0) {
    return { meterRows: manual.meterRows, tempoRows: manual.tempoRows, firstDownbeatSec: manual.firstDownbeatSec ?? auto.firstDownbeatSec ?? manual.meterRows[0].startSec, manual: true };
  }
  return { ...auto, manual: false };
}

/**
 * Click beats from a timetable. The grid builder needs rows that start at or before the first
 * downbeat, so the first row of each table is moved to 0 (it covers the intro).
 */
export function timelineBeats(rows: TimelineRows, durationSec: number, sampleRate: number): BeatMarker[] {
  if (!rows.meterRows.length || !rows.tempoRows.length || !(durationSec > 0)) return [];
  const fromZero = <T extends { startSec: number }>(list: T[]) => list.map((row, i) => (i === 0 ? { ...row, startSec: 0 } : row));
  const first = Math.max(0, rows.firstDownbeatSec ?? 0);
  return buildTimelineGrid(fromZero(rows.meterRows), fromZero(rows.tempoRows), first, durationSec).map((beat) => ({
    timeSec: beat.timeSec,
    sampleIndex: Math.round(beat.timeSec * sampleRate),
    beatInBar: beat.beatInBar - 1,
    bar: beat.bar,
    confidence: 1,
  }));
}
