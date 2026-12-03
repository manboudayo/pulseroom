import type { AudioMetaSummary, ManualRhythmOverrides, StemAsset, TrackAsset } from "../domain/music";

// Production uses same-origin /api; Vite proxies that route to the local API in development.
export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export function apiHeaders(token: string | null, json = false): Record<string, string> {
  return {
    ...(json ? { "content-type": "application/json" } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

export function describeHttpError(status: number, body?: { error?: string; message?: string }): string {
  if (body?.message) return body.message;
  if (status === 401) return "認証の有効期限が切れています。再ログインしてください。";
  if (status === 404) return "対象の曲またはデータが見つかりませんでした。";
  if (status === 409) {
    if (body?.error === "no_audio_asset") return "解析前に音源ファイルまたはYouTube音源を取り込んでください。";
    if (body?.error === "job_not_failed") return "失敗状態のジョブのみ再試行できます。";
    return "現在の状態と競合したため処理を完了できませんでした。";
  }
  if (status === 413) return "ファイルサイズまたは保存容量の上限を超えました。";
  if (status === 429) return "リクエストが集中しています。少し時間を置いて再試行してください。";
  if (status === 503) return "サーバー側の外部取得機能が現在利用できません。";
  if (status >= 500) return "サーバーエラーが発生しました。時間をおいて再試行してください。";
  return "APIリクエストに失敗しました。";
}

export interface ServerSongRecord {
  id: string;
  clientProjectId?: string | null;
  title?: string;
  artist?: string;
  youtubeUrl?: string;
  durationSec?: number;
  assets?: TrackAsset[];
  stems?: StemAsset[];
  rhythm?: unknown;
  manualRhythmOverrides?: ManualRhythmOverrides | null;
  audioMeta?: AudioMetaSummary | null;
  analysisJobId?: string | null;
  confirmedStemParts?: string[];
  instrumentConfirmationStatus?: "pending" | "confirmed";
}

export async function fetchSongById(songId: string, token: string | null, signal?: AbortSignal): Promise<ServerSongRecord | null> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}`, {
    headers: apiHeaders(token),
    signal,
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { song?: ServerSongRecord };
  return body.song ?? null;
}

export async function fetchAssetSignedUrl(
  songId: string,
  assetId: string,
  token: string | null,
  signal?: AbortSignal,
): Promise<string | null> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/assets/${assetId}/url`, {
    headers: apiHeaders(token),
    signal,
  });
  if (!response.ok) return null;
  const body = (await response.json()) as { url?: string };
  return body.url ?? null;
}

export async function deleteAssetOnServer(
  songId: string,
  assetId: string,
  token: string | null,
): Promise<{ ok: boolean; error?: string }> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/assets/${assetId}`, {
    method: "DELETE",
    headers: apiHeaders(token),
  });
  if (response.ok) return { ok: true };
  const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
  return { ok: false, error: describeHttpError(response.status, body) };
}

export async function retryJobOnServer(
  jobId: string,
  token: string | null,
): Promise<{ ok: boolean; jobId?: string; error?: string }> {
  const response = await fetch(`${API_BASE_URL}/api/jobs/${jobId}/retry`, {
    method: "POST",
    headers: apiHeaders(token, true),
    body: "{}",
  });
  const body = (await response.json().catch(() => ({}))) as { job?: { id?: string }; error?: string; message?: string };
  if (!response.ok) return { ok: false, error: describeHttpError(response.status, body) };
  return { ok: true, jobId: body.job?.id ?? jobId };
}

export interface AlignLyricsResult {
  ok: boolean;
  lyricLines?: LyricLine[];
  matchedCount?: number;
  interpolatedCount?: number;
  sourceKind?: "vocal_stem" | "main_audio";
  error?: string;
}

export async function alignLyricsOnServer(
  songId: string,
  lyricLines: LyricLine[],
  lyricsText: string,
  token: string | null,
): Promise<AlignLyricsResult> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/lyrics/align`, {
    method: "POST",
    headers: apiHeaders(token, true),
    body: JSON.stringify({ lyricLines, lyricsText, apply: true }),
  });
  const body = (await response.json().catch(() => ({}))) as {
    lyricLines?: LyricLine[];
    matchedCount?: number;
    interpolatedCount?: number;
    sourceKind?: "vocal_stem" | "main_audio";
    error?: string;
    message?: string;
  };
  if (!response.ok || !Array.isArray(body.lyricLines)) {
    return { ok: false, error: describeHttpError(response.status, body) };
  }
  return {
    ok: true,
    lyricLines: body.lyricLines,
    matchedCount: body.matchedCount,
    interpolatedCount: body.interpolatedCount,
    sourceKind: body.sourceKind,
  };
}
import type { LyricLine } from "../domain/music";
