import type {
  BeatMarker,
  FeatureEvent,
  RhythmAnalysis,
  TempoPoint,
  VerificationWindow,
} from "../domain/music";
import { secondsToSamples } from "../domain/music";

const WINDOW_SEC = 10;
const EVENT_MERGE_SEC = 0.08;
const PASS_MS = 5;
const REVIEW_MS = 20;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

/**
 * Collapse near-simultaneous onsets from every available source into a
 * consensus event. No single drum part can suppress the other instruments.
 */
export function consensusEvents(events: FeatureEvent[]): FeatureEvent[] {
  const sorted = [...events].sort((a, b) => a.timeSec - b.timeSec);
  const groups: FeatureEvent[][] = [];
  for (const event of sorted) {
    const group = groups[groups.length - 1];
    const last = group?.[group.length - 1];
    if (group && last && event.timeSec - last.timeSec <= EVENT_MERGE_SEC) group.push(event);
    else groups.push([event]);
  }
  return groups.map((group) => {
    const total = group.reduce((sum, event) => sum + Math.max(0.001, event.strength), 0);
    const weighted = group.reduce((sum, event) => sum + event.timeSec * Math.max(0.001, event.strength), 0) / total;
    const strongest = [...group].sort((a, b) => b.strength - a.strength)[0] ?? group[0];
    return {
      timeSec: weighted,
      sampleIndex: strongest ? Math.round(weighted * 48000) : 0,
      source: "full_mix",
      strength: Math.min(1, group.reduce((sum, event) => sum + event.strength, 0) / Math.max(1, group.length)),
    } satisfies FeatureEvent;
  });
}

export function buildBeatGrid(durationSec: number, bpm: number, sampleRate: number, meter = 4): BeatMarker[] {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const beatSec = 60 / safeBpm;
  const result: BeatMarker[] = [];
  for (let i = 0; i * beatSec <= durationSec + 1e-9; i += 1) {
    const timeSec = i * beatSec;
    result.push({
      timeSec,
      sampleIndex: secondsToSamples(timeSec, sampleRate),
      beatInBar: i % meter,
      bar: Math.floor(i / meter) + 1,
      confidence: 0.5,
    });
  }
  return result;
}

export function verifyTenSecondWindows(
  durationSec: number,
  beatGrid: BeatMarker[],
  featureEvents: FeatureEvent[],
): VerificationWindow[] {
  const consensus = consensusEvents(featureEvents);
  const windows: VerificationWindow[] = [];
  for (let start = 0; start < Math.max(durationSec, 0.001); start += WINDOW_SEC) {
    const end = Math.min(durationSec, start + WINDOW_SEC);
    const expected = beatGrid.filter((beat) => beat.timeSec >= start && beat.timeSec < end);
    const observed = consensus.filter((event) => event.timeSec >= start && event.timeSec < end);
    const deviations = expected.map((beat) => {
      let nearest = Number.POSITIVE_INFINITY;
      for (const event of observed) nearest = Math.min(nearest, Math.abs(event.timeSec - beat.timeSec) * 1000);
      return nearest;
    });
    const matched = deviations.filter((value) => Number.isFinite(value));
    const missingBeats = matched.filter((value) => value > REVIEW_MS).length;
    const med = median(matched);
    const p95 = percentile(matched, 0.95);
    const max = matched.length ? Math.max(...matched) : null;
    const status = expected.length === 0 || observed.length === 0
      ? "insufficient"
      : med !== null && (missingBeats > 0 || (max ?? 0) > REVIEW_MS)
        ? "review"
        : (p95 ?? 0) <= PASS_MS ? "pass" : "review";
    windows.push({ startSec: start, endSec: end, eventCount: observed.length, medianDeviationMs: med, p95DeviationMs: p95, maxDeviationMs: max, missingBeats, status });
  }
  return windows;
}

export function createDemoAnalysis(durationSec = 210, bpm = 128.437, sampleRate = 48000, meterNumerator = 4, meterDenominator = 4): RhythmAnalysis {
  const beatGrid = buildBeatGrid(durationSec, bpm, sampleRate, meterNumerator);
  const featureEvents: FeatureEvent[] = [];
  for (const beat of beatGrid) {
    // Demo data intentionally mixes full mix, bass, guitar and vocal cues.
    const sources: FeatureEvent["source"][] = beat.beatInBar === 0 ? ["drums", "bass", "full_mix"] : ["bass", "guitar", "full_mix"];
    for (const source of sources) featureEvents.push({ timeSec: beat.timeSec, sampleIndex: beat.sampleIndex, source, strength: source === "full_mix" ? 0.9 : 0.65 });
  }
  const windows = verifyTenSecondWindows(durationSec, beatGrid, featureEvents);
  const values = windows.flatMap((window) => window.medianDeviationMs === null ? [] : [window.medianDeviationMs]);
  const tempoMap: TempoPoint[] = [{ timeSec: 0, sampleIndex: 0, bpm, confidence: 0.94, source: "consensus" }];
  return {
    sampleRate,
    durationSec,
    timeResolutionSec: 1 / sampleRate,
    globalBpm: bpm,
    meter: { numerator: meterNumerator, denominator: meterDenominator },
    tempoMap,
    beatGrid,
    featureEvents,
    windows,
    overallMedianDeviationMs: median(values),
    overallMaxDeviationMs: windows.reduce<number | null>((max, window) => Math.max(max ?? 0, window.maxDeviationMs ?? 0), null),
    driftMs: null,
    status: "needs_review",
    note: "これはUI確認用のデモ解析です。実音源解析では全利用可能ステムと全体ミックスから特徴量を生成します。",
  };
}

export function formatTime(timeSec: number): string {
  const safe = Math.max(0, timeSec);
  const minutes = Math.floor(safe / 60);
  const seconds = safe - minutes * 60;
  return `${minutes}:${seconds.toFixed(3).padStart(6, "0")}`;
}

export function formatBpm(bpm: number): string {
  return bpm.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
