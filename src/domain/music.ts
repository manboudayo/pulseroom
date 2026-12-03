export type AssetKind = "audio" | "image" | "lyrics" | "analysis" | "other";
export type AnalysisStatus = "idle" | "queued" | "analyzing" | "ready" | "needs_review" | "failed";
export type StemPart = "mix" | "vocal" | "drums" | "bass" | "guitar" | "piano" | "synth" | "strings" | "other";

export interface TrackAsset {
  id: string;
  name: string;
  kind: AssetKind;
  mimeType: string;
  bytes: number;
  localUrl?: string;
  storageKey?: string;
}

export interface StemAsset extends TrackAsset {
  kind: "audio";
  part: StemPart;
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
  medianDeviationMs: number | null;
  p95DeviationMs: number | null;
  maxDeviationMs: number | null;
  missingBeats: number;
  status: "pass" | "review" | "insufficient";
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
}

export interface LyricLine {
  id: string;
  text: string;
  startSec: number | null;
  endSec: number | null;
  startSample: number | null;
  endSample: number | null;
  confidence: number | null;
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

export interface SongProject {
  id: string;
  title: string;
  artist: string;
  youtubeUrl: string;
  durationSec: number;
  sourceAssetId: string | null;
  assets: TrackAsset[];
  stems: StemAsset[];
  lyricsText: string;
  lyricLines: LyricLine[];
  sections: Section[];
  rhythm: RhythmAnalysis;
  futureCodes: FutureCodeEvent[];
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
