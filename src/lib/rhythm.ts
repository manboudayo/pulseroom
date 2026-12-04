// [役割] リズム結果の変換（サーバー形式 → 画面形式）、手動補正の適用、拍グリッドの作成
import type {
  AnalysisStatus,
  BeatMarker,
  FeatureEvent,
  ManualRhythmOverrides,
  RhythmAnalysis,
  TempoCandidate,
  TempoPoint,
  VerificationWindow,
} from "../domain/music";
import { secondsToSamples } from "../domain/music";
import type { MeterMapSummary, SourceFeel, TimingSummary } from "../domain/music";
import { TIMING_PASS_MAX_MS, TIMING_PASS_P95_MS, validateTimingWindows } from "./timing-windows";

const WINDOW_SEC = 10;
const EVENT_MERGE_SEC = 0.08;

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
    : (sorted[mid] ?? 0);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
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

export function buildBeatGrid(
  durationSec: number,
  bpm: number,
  sampleRate: number,
  meter = 4,
  offsetSec = 0,
): BeatMarker[] {
  const safeBpm = Number.isFinite(bpm) && bpm > 0 ? bpm : 120;
  const beatSec = 60 / safeBpm;
  const safeOffset = Number.isFinite(offsetSec) ? offsetSec : 0;
  const startIdx = safeOffset < 0 ? Math.ceil(-safeOffset / beatSec) : 0;
  const result: BeatMarker[] = [];
  for (let i = startIdx; safeOffset + i * beatSec <= durationSec + 1e-9; i += 1) {
    const timeSec = safeOffset + i * beatSec;
    if (timeSec < 0) continue;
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

/**
 * Strict 10-second verification (feel removed, ms to 3 decimals). Uses the server's anchor
 * onsets when available; otherwise the consensus of all detected events.
 */
export function verifyTenSecondWindows(
  durationSec: number,
  beatGrid: BeatMarker[],
  featureEvents: FeatureEvent[],
  anchorOnsets?: number[] | null,
): VerificationWindow[] {
  const onsetTimes = anchorOnsets && anchorOnsets.length > 0 ? anchorOnsets : consensusEvents(featureEvents).map((event) => event.timeSec);
  const periodSec = beatGrid.length >= 2 ? beatGrid[1].timeSec - beatGrid[0].timeSec : 0.5;
  return validateTimingWindows(beatGrid, onsetTimes, durationSec, periodSec, WINDOW_SEC);
}

/** Server `timing` block → TimingSummary (null when absent or malformed). */
export function parseTimingSummary(raw: unknown): TimingSummary | null {
  if (!isRecord(raw) || typeof raw.anchor !== "string") return null;
  const sources = Array.isArray(raw.sources)
    ? raw.sources.filter((s): s is SourceFeel => isRecord(s) && typeof s.label === "string")
    : [];
  const anchorOnsets = Array.isArray(raw.anchorOnsets) ? raw.anchorOnsets.filter((t): t is number => typeof t === "number" && Number.isFinite(t)) : undefined;
  return {
    anchor: raw.anchor,
    passP95Ms: typeof raw.passP95Ms === "number" ? raw.passP95Ms : TIMING_PASS_P95_MS,
    passMaxMs: typeof raw.passMaxMs === "number" ? raw.passMaxMs : TIMING_PASS_MAX_MS,
    sources,
    anchorOnsets,
  };
}

/**
 * Safely adapt server worker rhythm payloads (schema v1/v2) OR already-normalized
 * client RhythmAnalysis objects into a guaranteed valid RhythmAnalysis so the UI never crashes.
 */
/** Converts server tempo-map segments into TempoPoints (segment start = tempo change point). */
function parseServerTempoSegments(value: unknown, sampleRate: number): TempoPoint[] {
  if (!Array.isArray(value)) return [];
  const points: TempoPoint[] = [];
  for (const segment of value) {
    if (!isRecord(segment)) continue;
    const startSec = Number(segment.startSec);
    const bpm = Number(segment.bpm);
    const confidence = Number(segment.confidence);
    if (!Number.isFinite(startSec) || startSec < 0 || !Number.isFinite(bpm) || bpm <= 0) continue;
    points.push({
      timeSec: startSec,
      sampleIndex: secondsToSamples(startSec, sampleRate),
      bpm,
      confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
      source: "consensus",
    });
  }
  return points.sort((a, b) => a.timeSec - b.timeSec);
}

/** Server `variableBeatGrid: { status, beats }` → BeatMarker[]; bars are counted with the client meter. */
export function parseVariableBeatGrid(raw: unknown, sampleRate: number, beatsPerBar: number): BeatMarker[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.beats)) return null;
  const perBar = Math.max(1, Math.floor(beatsPerBar));
  const beats = raw.beats.filter(
    (beat): beat is { timeSec: number; confidence?: unknown } =>
      isRecord(beat) && typeof beat.timeSec === "number" && Number.isFinite(beat.timeSec),
  );
  if (beats.length < 2) return null;
  return beats.map((beat, index) => ({
    timeSec: beat.timeSec,
    sampleIndex: Math.round(beat.timeSec * sampleRate),
    beatInBar: index % perBar,
    bar: Math.floor(index / perBar),
    confidence: typeof beat.confidence === "number" ? beat.confidence : 0.5,
  }));
}

export function normalizeServerRhythm(raw: unknown, fallback: RhythmAnalysis, durationOverride?: number): RhythmAnalysis {
  if (!isRecord(raw)) return fallback;

  // Already in client RhythmAnalysis shape
  if (typeof raw.globalBpm === "number" && Array.isArray(raw.beatGrid)) {
    return {
      ...fallback,
      ...(raw as unknown as RhythmAnalysis),
      meter: isRecord(raw.meter)
        ? {
            numerator: typeof raw.meter.numerator === "number" ? raw.meter.numerator : fallback.meter.numerator,
            denominator: typeof raw.meter.denominator === "number" ? raw.meter.denominator : fallback.meter.denominator,
          }
        : fallback.meter,
      windows: Array.isArray(raw.windows) ? (raw.windows as VerificationWindow[]) : fallback.windows,
    };
  }

  // Server worker payload shape (schemaVersion 1 or 2)
  const tempoObj = isRecord(raw.tempo) ? raw.tempo : null;
  const timing = parseTimingSummary(raw.timing);
  const serverBpm = typeof tempoObj?.bpm === "number" && Number.isFinite(tempoObj.bpm) && tempoObj.bpm > 0
    ? tempoObj.bpm
    : fallback.globalBpm;
  const sampleRate = typeof raw.sampleRate === "number" && raw.sampleRate > 0 ? raw.sampleRate : fallback.sampleRate;
  const durationSec = typeof durationOverride === "number" && durationOverride > 0
    ? durationOverride
    : typeof raw.durationSec === "number" && raw.durationSec > 0
      ? raw.durationSec
      : fallback.durationSec;
  const phaseOffsetSec = typeof raw.phaseOffsetSec === "number" && Number.isFinite(raw.phaseOffsetSec) ? raw.phaseOffsetSec : 0;
  const meter = fallback.meter;
  const beatGrid = buildBeatGrid(durationSec, serverBpm, sampleRate, meter.numerator, phaseOffsetSec);
  const featureEvents = Array.isArray(raw.featureEvents) ? (raw.featureEvents as FeatureEvent[]) : [];
  const tenSecondWindows = Array.isArray(raw.tenSecondWindows) && raw.tenSecondWindows.length > 0
    ? (raw.tenSecondWindows as VerificationWindow[])
    : verifyTenSecondWindows(durationSec, beatGrid, featureEvents, timing?.anchorOnsets);
  const candidates = Array.isArray(tempoObj?.candidates) ? (tempoObj.candidates as TempoCandidate[]) : [];
  const overallMedian = typeof raw.overallMedianDeviationMs === "number"
    ? raw.overallMedianDeviationMs
    : median(tenSecondWindows.flatMap((w) => (w.medianDeviationMs === null ? [] : [w.medianDeviationMs])));
  const overallMax = typeof raw.overallMaxDeviationMs === "number"
    ? raw.overallMaxDeviationMs
    : tenSecondWindows.reduce<number | null>((max, w) => (w.maxDeviationMs === null ? max : Math.max(max ?? 0, w.maxDeviationMs)), null);
  const driftMs = typeof raw.driftMs === "number" ? raw.driftMs : null;
  const quality = isRecord(raw.quality) ? raw.quality : null;
  const sourceLabels = Array.isArray(raw.sourceLabels) ? raw.sourceLabels.filter((s): s is string => typeof s === "string") : [];
  const algo = typeof raw.algorithmVersion === "string" ? raw.algorithmVersion : "server-analysis";
  const reason = typeof quality?.reason === "string" ? quality.reason : "";
  const tempoMapObj = isRecord(raw.tempoMap) ? raw.tempoMap : null;
  const serverTempoPoints = parseServerTempoSegments(tempoMapObj?.segments, sampleRate);
  const tempoChangeNote = tempoMapObj?.isVariable === true && serverTempoPoints.length >= 2
    ? ` テンポ変化の候補あり（${serverTempoPoints.map((p) => `${formatTime(p.timeSec)}〜 ${formatBpm(p.bpm)}`).join(" → ")} BPM）。練習プレイヤーの「テンポ追従」をONにすると、クリックがこの変化に合わせます（候補なので区間ごとに確認してください）。`
    : "";

  return {
    sampleRate,
    durationSec,
    timeResolutionSec: 1 / sampleRate,
    globalBpm: serverBpm,
    meter,
    tempoMap: serverTempoPoints.length > 0
      ? serverTempoPoints
      : [{ timeSec: 0, sampleIndex: 0, bpm: serverBpm, confidence: candidates[0]?.score ?? 0.5, source: "consensus" }],
    beatGrid,
    variableBeatGrid: parseVariableBeatGrid(raw.variableBeatGrid, sampleRate, meter.numerator),
    timing,
    meterMap: isRecord(raw.meterMap) && Array.isArray(raw.meterMap.segments)
      ? { firstDownbeatSec: typeof raw.meterMap.firstDownbeatSec === "number" ? raw.meterMap.firstDownbeatSec : null, segments: raw.meterMap.segments as MeterMapSummary["segments"] }
      : null,
    tempoTimeline: Array.isArray(raw.tempoTimeline) ? (raw.tempoTimeline as RhythmAnalysis["tempoTimeline"]) : null,
    featureEvents,
    windows: tenSecondWindows,
    overallMedianDeviationMs: overallMedian,
    overallMaxDeviationMs: overallMax,
    driftMs,
    status: "needs_review",
    note: quality?.overall === "insufficient_evidence"
      ? `サーバー解析完了（証拠不足: ${reason || "オンセット不足"}）。手動BPM補正で確定できます。`
      : `サーバー実音源解析（${algo} / ソース: ${sourceLabels.join(", ") || "main"}）。暫定候補のため10秒窓を確認し必要なら手動補正してください。${tempoChangeNote}`,
    phaseOffsetSec,
    candidates,
    sourceLabels,
    algorithmVersion: algo,
  };
}

/**
 * Apply manual user overrides (BPM, beat offset ms, meter) non-destructively on top of
 * the raw analysis result so original server values are never lost.
 */
export function applyManualRhythmOverrides(
  raw: RhythmAnalysis,
  overrides: ManualRhythmOverrides | null | undefined,
): RhythmAnalysis {
  if (!overrides) return raw;
  const hasBpm = typeof overrides.bpmOverride === "number" && Number.isFinite(overrides.bpmOverride) && overrides.bpmOverride > 0;
  const hasOffset = typeof overrides.beatOffsetMs === "number" && Number.isFinite(overrides.beatOffsetMs) && overrides.beatOffsetMs !== 0;
  const hasMeter = overrides.meterOverride !== null && overrides.meterOverride !== undefined;
  if (!hasBpm && !hasOffset && !hasMeter) return raw;

  const effectiveBpm = hasBpm ? (overrides.bpmOverride as number) : raw.globalBpm;
  const effectiveMeter = hasMeter && overrides.meterOverride ? overrides.meterOverride : raw.meter;
  const baseOffset = raw.phaseOffsetSec ?? 0;
  const effectiveOffsetSec = baseOffset + (overrides.beatOffsetMs || 0) / 1000;
  const beatGrid = buildBeatGrid(raw.durationSec, effectiveBpm, raw.sampleRate, effectiveMeter.numerator, effectiveOffsetSec);
  const canReverify = raw.featureEvents.length > 0 || Boolean(raw.timing?.anchorOnsets?.length);
  const windows = canReverify
    ? verifyTenSecondWindows(raw.durationSec, beatGrid, raw.featureEvents, raw.timing?.anchorOnsets)
    : raw.windows;
  const medians = windows.flatMap((w) => (w.medianDeviationMs === null ? [] : [w.medianDeviationMs]));

  return {
    ...raw,
    globalBpm: effectiveBpm,
    meter: effectiveMeter,
    beatGrid,
    // A manual BPM / offset / meter means the user chose a constant grid.
    variableBeatGrid: null,
    windows,
    overallMedianDeviationMs: canReverify ? median(medians) : raw.overallMedianDeviationMs,
    overallMaxDeviationMs: canReverify
      ? windows.reduce<number | null>((max, w) => (w.maxDeviationMs === null ? max : Math.max(max ?? 0, w.maxDeviationMs)), null)
      : raw.overallMaxDeviationMs,
    phaseOffsetSec: effectiveOffsetSec,
    tempoMap: [{ timeSec: 0, sampleIndex: 0, bpm: effectiveBpm, confidence: 1, source: "manual" }],
  };
}

export function createDemoAnalysis(durationSec = 210, bpm = 128.437, sampleRate = 48000, meterNumerator = 4, meterDenominator = 4): RhythmAnalysis {
  const beatGrid = buildBeatGrid(durationSec, bpm, sampleRate, meterNumerator);
  const featureEvents: FeatureEvent[] = [];
  for (const beat of beatGrid) {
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
  if (!Number.isFinite(bpm)) return "—";
  return bpm.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Maps a server job status to the rhythm status shown in the UI (null = leave unchanged). */
export function jobStatusToRhythmStatus(status: string | undefined): Extract<AnalysisStatus, "queued" | "analyzing" | "needs_review" | "failed"> | null {
  if (status === "queued") return "queued";
  if (status === "running") return "analyzing";
  if (status === "succeeded") return "needs_review";
  if (status === "failed" || status === "superseded") return "failed";
  return null;
}
