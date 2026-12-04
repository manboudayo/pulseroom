// [役割] 曲データをブラウザに保存・復元する（壊れたデータは安全な初期値に戻す）
import type { AudioMetaSummary, ChordCandidates, ManualRhythmOverrides, ManualTimeline, RhythmAnalysis, SongProject, TrackAsset } from "./music";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function finite(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function persistableAsset(asset: TrackAsset): TrackAsset {
  const { localUrl: _localUrl, ...stored } = asset;
  return stored;
}

function assetList(value: unknown, fallback: TrackAsset[]): TrackAsset[] {
  return Array.isArray(value) ? value.filter(isRecord).map((asset) => ({
    ...asset,
    id: typeof asset.id === "string" ? asset.id : `asset-${Math.random().toString(36).slice(2)}`,
    name: typeof asset.name === "string" ? asset.name : "upload.bin",
    kind: typeof asset.kind === "string" ? asset.kind : "other",
    mimeType: typeof asset.mimeType === "string" ? asset.mimeType : "application/octet-stream",
    bytes: finite(asset.bytes, 0),
  } as TrackAsset)) : fallback;
}

function rhythmValue(value: unknown, fallback: RhythmAnalysis): RhythmAnalysis {
  if (!isRecord(value)) return fallback;
  return {
    ...fallback,
    ...value,
    sampleRate: finite(value.sampleRate, fallback.sampleRate),
    durationSec: finite(value.durationSec, fallback.durationSec),
    timeResolutionSec: finite(value.timeResolutionSec, fallback.timeResolutionSec),
    globalBpm: finite(value.globalBpm, fallback.globalBpm),
    meter: isRecord(value.meter) ? {
      numerator: finite(value.meter.numerator, fallback.meter.numerator),
      denominator: finite(value.meter.denominator, fallback.meter.denominator),
    } : fallback.meter,
    tempoMap: Array.isArray(value.tempoMap) ? value.tempoMap : fallback.tempoMap,
    beatGrid: Array.isArray(value.beatGrid) ? value.beatGrid : fallback.beatGrid,
    featureEvents: Array.isArray(value.featureEvents) ? value.featureEvents : fallback.featureEvents,
    windows: Array.isArray(value.windows) ? value.windows : fallback.windows,
  } as RhythmAnalysis;
}

function restoreManualOverrides(value: unknown): ManualRhythmOverrides | null {
  if (!isRecord(value)) return null;
  const bpmOverride = typeof value.bpmOverride === "number" && Number.isFinite(value.bpmOverride) ? value.bpmOverride : null;
  const beatOffsetMs = finite(value.beatOffsetMs, 0);
  const meterOverride = isRecord(value.meterOverride)
    ? {
        numerator: finite(value.meterOverride.numerator, 4),
        denominator: finite(value.meterOverride.denominator, 4),
      }
    : null;
  return {
    bpmOverride,
    beatOffsetMs,
    meterOverride,
    note: typeof value.note === "string" ? value.note : null,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date().toISOString(),
  };
}

export function toPersistableProject(project: SongProject): SongProject {
  return {
    ...project,
    assets: project.assets.map(persistableAsset),
    stems: project.stems.map(persistableAsset) as SongProject["stems"],
  };
}

export function restoreProject(value: unknown, fallback: SongProject): SongProject {
  if (!isRecord(value)) return fallback;
  return {
    ...fallback,
    ...value,
    title: typeof value.title === "string" ? value.title : fallback.title,
    artist: typeof value.artist === "string" ? value.artist : fallback.artist,
    youtubeUrl: typeof value.youtubeUrl === "string" ? value.youtubeUrl : fallback.youtubeUrl,
    durationSec: finite(value.durationSec, fallback.durationSec),
    sourceAssetId: typeof value.sourceAssetId === "string" ? value.sourceAssetId : null,
    assets: assetList(value.assets, fallback.assets),
    stems: assetList(value.stems, fallback.stems) as SongProject["stems"],
    lyricsText: typeof value.lyricsText === "string" ? value.lyricsText : fallback.lyricsText,
    lyricLines: Array.isArray(value.lyricLines) ? value.lyricLines : fallback.lyricLines,
    sections: Array.isArray(value.sections) ? value.sections : fallback.sections,
    rhythm: rhythmValue(value.rhythm, fallback.rhythm),
    manualRhythmOverrides: restoreManualOverrides(value.manualRhythmOverrides),
    manualTimeline: isRecord(value.manualTimeline) && Array.isArray(value.manualTimeline.meterRows) && Array.isArray(value.manualTimeline.tempoRows)
      ? (value.manualTimeline as unknown as ManualTimeline)
      : null,
    audioMeta: isRecord(value.audioMeta) ? (value.audioMeta as unknown as AudioMetaSummary) : null,
    futureCodes: Array.isArray(value.futureCodes) ? value.futureCodes : fallback.futureCodes,
    chordCandidates: isRecord(value.chordCandidates) && Array.isArray(value.chordCandidates.chords) ? (value.chordCandidates as unknown as ChordCandidates) : null,
    analysisJobId: typeof value.analysisJobId === "string" ? value.analysisJobId : null,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : fallback.updatedAt,
  };
}
