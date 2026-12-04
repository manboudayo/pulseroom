// [役割] 曲データの型（曲・音源・リズム・歌詞・コード）。サーバーとやり取りする形もここで決まる
export type AssetKind = "audio" | "image" | "lyrics" | "analysis" | "other";
export type AnalysisStatus = "idle" | "queued" | "analyzing" | "ready" | "needs_review" | "failed";
export type StemPart = "mix" | "vocal" | "drums" | "bass" | "guitar" | "piano" | "synth" | "strings" | "other";
export type SelectableStemPart = Exclude<StemPart, "mix">;

export interface TrackAsset {
  id: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  bytes: number;
  source?: string;
  sourceUrl?: string;
  localUrl?: string;
  storageKey?: string;
  createdAt?: string;
}

export interface StemAsset extends TrackAsset {
  kind: "audio";
  part: StemPart;
}

export interface TempoCandidate {
  bpm: number;
  score: number;
  lagFrames?: number;
  relation?: "primary" | "double" | "half" | "alternate";
}

export interface TempoPoint {
  timeSec: number;
  sampleIndex: number;
  bpm: number;
  confidence: number;
  source: "consensus" | "manual" | "interpolated";
}

export interface BeatMarker {
  timeSec: number;
  sampleIndex: number;
  beatInBar: number;
  bar: number;
  confidence: number;
}

export interface FeatureEvent {
  timeSec: number;
  sampleIndex: number;
  source: StemPart | "full_mix" | "low_band" | "mid_band" | "high_band";
  strength: number;
}

export interface VerificationWindow {
  startSec: number;
  endSec: number;
  eventCount: number;
  /** Deviation after removing the window's consistent shift (feel). ms, 3 decimals. */
  medianDeviationMs: number | null;
  p95DeviationMs: number | null;
  maxDeviationMs: number | null;
  missingBeats: number;
  status: "pass" | "review" | "insufficient";
  beatCount?: number;
  matchedBeats?: number;
  /** The window's consistent offset from the grid: + behind (後のり), - ahead (前のり). */
  shiftMs?: number | null;
  signedMedianMs?: number | null;
  /** Deviation before removing the shift, for reference. */
  rawMedianDeviationMs?: number | null;
}

/** One source's feel against the grid, measured by the server. */
export interface SourceFeel {
  label: string;
  feelMs: number | null;
  spreadMs: number | null;
  matchedOnsets: number;
  coverage: number;
  feel: "ahead" | "behind" | "on_beat" | "unknown";
}

export interface TimingSummary {
  /** Source whose onsets define the grid (steadiest timing). */
  anchor: string;
  passP95Ms: number;
  passMaxMs: number;
  sources: SourceFeel[];
  anchorOnsets?: number[];
}

export interface RhythmAnalysis {
  sampleRate: number;
  durationSec: number;
  timeResolutionSec: number;
  globalBpm: number;
  meter: { numerator: number; denominator: number };
  tempoMap: TempoPoint[];
  beatGrid: BeatMarker[];
  featureEvents: FeatureEvent[];
  windows: VerificationWindow[];
  overallMedianDeviationMs: number | null;
  overallMaxDeviationMs: number | null;
  driftMs: number | null;
  status: AnalysisStatus;
  note: string;
  phaseOffsetSec?: number;
  candidates?: TempoCandidate[];
  sourceLabels?: string[];
  algorithmVersion?: string;
  timing?: TimingSummary | null;
  meterMap?: MeterMapSummary | null;
  tempoTimeline?: (TimelineTempoRow & { endSec: number })[] | null;
  /** Tempo-following click grid from a variable tempo map. A candidate: used only when the user turns it on. */
  variableBeatGrid?: BeatMarker[] | null;
}

export interface TimelineMeterRow { startSec: number; numerator: number; denominator: number }
export interface TimelineTempoRow { startSec: number; bpm: number; bpmEnd: number | null }

/** Meter timetable estimated by the server (a candidate). */
export interface MeterMapSummary {
  firstDownbeatSec: number | null;
  segments: { startSec: number; endSec: number; numerator: number; denominator: number; bars: number; startBar: number }[];
}

export interface AutoStem { id: string; part: string; model?: string; sourceAssetId?: string }

/** The user's corrected meter / tempo timetable; the click follows it when present. */
export interface ManualTimeline {
  meterRows: TimelineMeterRow[];
  tempoRows: TimelineTempoRow[];
  firstDownbeatSec?: number | null;
}

/** User manual corrections kept strictly separate from raw server analysis output. */
export interface ManualRhythmOverrides {
  bpmOverride: number | null;
  beatOffsetMs: number;
  meterOverride: { numerator: number; denominator: number } | null;
  note: string | null;
  updatedAt: string;
}

export interface AudioStreamMeta {
  assetId?: string;
  formatName: string | null;
  codec: string | null;
  sampleRate: number | null;
  channels: number | null;
  channelLayout: string | null;
  bitRate: number | null;
  durationSec: number | null;
  durationDeltaSec?: number | null;
}

export interface AudioMetaSummary {
  sourceAssetId: string;
  probedAt: string;
  main: AudioStreamMeta;
  stems: Record<string, AudioStreamMeta>;
  warnings: string[];
}

export interface LyricLine {
  id: string;
  text: string;
  startSec: number | null;
  endSec: number | null;
  startSample: number | null;
  endSample: number | null;
  confidence: number | null;
  alignmentSource?: "aligned" | "interpolated" | "unmatched" | "manual";
}

export interface Section {
  id: string;
  name: string;
  startSec: number;
  endSec: number;
  kind: "intro" | "verse" | "prechorus" | "chorus" | "bridge" | "interlude" | "outro" | "unknown";
  lyricLineIds: string[];
}

// Reserved for the future code feature. It is intentionally separate from lyrics/rhythm.
export interface FutureCodeEvent {
  id: string;
  name: string;
  startSec: number | null;
  endSec: number | null;
  confidence: number | null;
  source: "user" | "image_ocr" | "audio_model";
}

/** One chord suggested by the analysis job (chroma + templates). A candidate, not a transcription. */
export interface ChordCandidate {
  name: string;
  startSec: number;
  endSec: number;
  confidence: number;
}

export interface ChordCandidates {
  version: number;
  status: "candidate";
  method: string;
  sourceAssetId?: string;
  beatAligned: boolean;
  generatedAt: string;
  chords: ChordCandidate[];
}

export interface SongProject {
  id: string;
  title: string;
  artist: string;
  youtubeUrl: string;
  durationSec: number;
  sourceAssetId: string | null;
  assets: TrackAsset[];
  stems: StemAsset[];
  /** Stems split automatically on the server (Demucs). Used when no uploaded stem has that part. */
  autoStems?: AutoStem[];
  lyricsText: string;
  lyricLines: LyricLine[];
  sections: Section[];
  rhythm: RhythmAnalysis;
  manualRhythmOverrides?: ManualRhythmOverrides | null;
  manualTimeline?: ManualTimeline | null;
  audioMeta?: AudioMetaSummary | null;
  futureCodes: FutureCodeEvent[];
  chordCandidates?: ChordCandidates | null;
  analysisJobId: string | null;
  confirmedStemParts?: StemPart[];
  instrumentConfirmationStatus?: "pending" | "confirmed";
  updatedAt: string;
}

export function samplesToSeconds(sampleIndex: number, sampleRate: number): number {
  return sampleRate > 0 ? sampleIndex / sampleRate : 0;
}

export function secondsToSamples(timeSec: number, sampleRate: number): number {
  return Math.max(0, Math.round(timeSec * sampleRate));
}
