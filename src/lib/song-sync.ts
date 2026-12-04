// [役割] サーバーから来た曲・ジョブの内容を、画面の曲データに反映する（純粋関数）
// Pure helpers that fold server song / job payloads into the local SongProject.
// Kept free of React so the merge rules can be read (and tested) in one place.
import type { AutoStem, SongProject, StemAsset, TrackAsset } from "../domain/music";
import type { ServerJob, ServerSongRecord } from "./api";
import { jobStatusToRhythmStatus, normalizeServerRhythm } from "./rhythm";

export type RestoredUrls = {
  mainAudioId: string | undefined;
  mainSignedUrl: string | null;
  stemUrls: Record<string, string>;
  previewUrls: Record<string, string>;
};

const positiveOr = (value: unknown, fallback: number) => (typeof value === "number" && value > 0 ? value : fallback);

/** Merge a song restored from the server (after reload) into the current project. */
export function mergeRestoredSong(current: SongProject, serverSong: ServerSongRecord, urls: RestoredUrls): SongProject {
  const serverAssets = Array.isArray(serverSong.assets) ? serverSong.assets : [];
  const serverStems = Array.isArray(serverSong.stems) ? serverSong.stems : [];
  const durationSec = positiveOr(serverSong.durationSec, current.durationSec);
  const assets: TrackAsset[] = serverAssets.length > 0
    ? serverAssets.map((asset) => ({
        ...asset,
        localUrl: asset.id === urls.mainAudioId ? (urls.mainSignedUrl ?? undefined) : urls.previewUrls[asset.id],
      }))
    : current.assets;
  const stems: StemAsset[] = serverStems.length > 0
    ? serverStems.map((stem) => ({ ...stem, localUrl: urls.stemUrls[stem.part] }))
    : current.stems;
  return {
    ...current,
    durationSec,
    sourceAssetId: urls.mainAudioId ?? current.sourceAssetId,
    assets,
    stems,
    rhythm: serverSong.rhythm ? normalizeServerRhythm(serverSong.rhythm, current.rhythm, durationSec) : current.rhythm,
    audioMeta: serverSong.audioMeta ?? current.audioMeta ?? null,
    chordCandidates: serverSong.chordCandidates ?? current.chordCandidates ?? null,
    manualRhythmOverrides: serverSong.manualRhythmOverrides ?? current.manualRhythmOverrides ?? null,
    manualTimeline: serverSong.manualTimeline ?? current.manualTimeline ?? null,
    autoStems: Array.isArray(serverSong.autoStems) ? serverSong.autoStems : current.autoStems,
    analysisJobId: serverSong.analysisJobId ?? current.analysisJobId,
    updatedAt: new Date().toISOString(),
  };
}

export type JobSnapshot = ServerJob | null | undefined;

/** Reflect a polled analysis job's status in the rhythm note/status. */
export function applyJobStatus(current: SongProject, job: JobSnapshot): SongProject {
  const status = job?.status;
  const rhythmStatus = jobStatusToRhythmStatus(status);
  return {
    ...current,
    rhythm: rhythmStatus
      ? {
          ...current.rhythm,
          status: rhythmStatus,
          note:
            status === "failed"
              ? `解析に失敗しました: ${job?.error ?? "unknown_error"}`
              : `API解析ジョブ ${job?.progress ?? 0}% (${job?.stage ?? status ?? ""})`,
        }
      : current.rhythm,
    updatedAt: new Date().toISOString(),
  };
}

/** Take the analysis results from the song once its job has succeeded. */
export function applyAnalyzedSong(current: SongProject, song: ServerSongRecord): SongProject {
  const durationSec = positiveOr(song.durationSec, current.durationSec);
  return {
    ...current,
    durationSec,
    audioMeta: song.audioMeta ?? current.audioMeta ?? null,
    chordCandidates: song.chordCandidates ?? current.chordCandidates ?? null,
    rhythm: song.rhythm ? normalizeServerRhythm(song.rhythm, current.rhythm, durationSec) : current.rhythm,
    autoStems: Array.isArray(song.autoStems) ? song.autoStems : current.autoStems,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Separated stems worth loading: made from the current main audio, for parts the user has not
 * uploaded themselves (an uploaded stem always wins).
 */
/**
 * Swap in a new set of separated-stem URLs. Parts that were separated before but are not any
 * more (the main audio changed, or a stem was deleted) are dropped, except parts the user
 * uploaded (`keep`), whose URL belongs to the upload.
 */
export function replaceAutoStemUrls(prev: Record<string, string>, nextAuto: Record<string, string>, oldAutoParts: Iterable<string>, keep: Iterable<string> = []): Record<string, string> {
  const kept = new Set(keep);
  const out = { ...prev };
  for (const part of oldAutoParts) if (!(part in nextAuto) && !kept.has(part)) delete out[part];
  return { ...out, ...nextAuto };
}

export function usableAutoStems(song: ServerSongRecord, mainAudioId: string | undefined): AutoStem[] {
  const uploaded = new Set<string>((Array.isArray(song.stems) ? song.stems : []).map((stem) => stem.part));
  return (Array.isArray(song.autoStems) ? song.autoStems : []).filter((stem) => stem.sourceAssetId === mainAudioId && !uploaded.has(stem.part));
}
