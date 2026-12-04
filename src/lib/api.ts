// [役割] サーバーAPIの呼び出し。画面からサーバーへの窓口はこのファイルだけ（署名付きファイルURLの取得を除く）
import type { AudioMetaSummary, AutoStem, ChordCandidates, LyricLine, ManualTimeline, ManualRhythmOverrides, SelectableStemPart, StemAsset, TrackAsset } from "../domain/music";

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
  autoStems?: AutoStem[];
  rhythm?: unknown;
  manualRhythmOverrides?: ManualRhythmOverrides | null;
  manualTimeline?: ManualTimeline | null;
  audioMeta?: AudioMetaSummary | null;
  chordCandidates?: ChordCandidates | null;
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

type ErrorBody = { error?: string; message?: string };

export async function fetchApiHealth(signal?: AbortSignal): Promise<{ auth?: string }> {
  const response = await fetch(`${API_BASE_URL}/api/health`, { signal });
  if (!response.ok) throw new Error("API unavailable");
  return (await response.json()) as { auth?: string };
}

export interface SongListResult {
  status: number;
  songs?: Array<{ id?: string; clientProjectId?: string | null }>;
}

export async function listSongsOnServer(token: string | null, signal?: AbortSignal): Promise<SongListResult> {
  const response = await fetch(`${API_BASE_URL}/api/songs`, { headers: apiHeaders(token), signal });
  if (!response.ok) return { status: response.status };
  const body = (await response.json()) as { songs?: SongListResult["songs"] };
  return { status: response.status, songs: body.songs };
}

export async function createSongOnServer(payload: unknown, token: string | null): Promise<string | null> {
  const response = await fetch(`${API_BASE_URL}/api/songs`, {
    method: "POST",
    headers: apiHeaders(token, true),
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error("API create failed");
  const created = (await response.json()) as { song?: { id?: string } };
  return created.song?.id ?? null;
}

/** Returns the HTTP status of the PATCH so callers can react to 401 / 404. */
export async function patchSongOnServer(
  songId: string,
  payload: unknown,
  token: string | null,
  signal?: AbortSignal,
): Promise<number> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}`, {
    method: "PATCH",
    headers: apiHeaders(token, true),
    body: JSON.stringify(payload),
    signal,
  });
  return response.status;
}

export interface ServerJob {
  status?: string;
  progress?: number;
  error?: string | null;
  stage?: string;
}

export async function fetchJobOnServer(jobId: string, token: string | null, signal?: AbortSignal): Promise<ServerJob | undefined> {
  const response = await fetch(`${API_BASE_URL}/api/jobs/${jobId}`, { headers: apiHeaders(token), signal });
  if (!response.ok) throw new Error("analysis job unavailable");
  const body = (await response.json()) as { job?: ServerJob };
  return body.job;
}

export type UploadedAsset = TrackAsset & { part?: SelectableStemPart };

export async function uploadAssetToServer(
  songId: string,
  item: { file: File; kind: TrackAsset["kind"]; part?: SelectableStemPart },
  token: string | null,
  signal?: AbortSignal,
): Promise<{ ok: true; asset?: UploadedAsset } | { ok: false; error: string }> {
  const headers = {
    ...apiHeaders(token),
    "content-type": item.file.type || "application/octet-stream",
    "x-asset-kind": item.kind,
    "x-file-name": encodeURIComponent(item.file.name),
    ...(item.part ? { "x-stem-part": item.part } : {}),
  };
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/assets`, {
    method: "POST",
    headers,
    body: item.file,
    signal,
  });
  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) as ErrorBody;
    return { ok: false, error: describeHttpError(response.status, errBody) };
  }
  const body = (await response.json()) as { asset?: UploadedAsset };
  return { ok: true, asset: body.asset };
}

/** Exchanges a still-valid session token for a fresh one. Returns null when the server rejects it (401). */
export async function refreshSessionOnServer(token: string): Promise<string | null | "offline"> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}/api/auth/refresh`, { method: "POST", headers: apiHeaders(token) });
  } catch {
    return "offline";
  }
  if (response.status === 401) return null;
  if (!response.ok) return "offline";
  const body = (await response.json().catch(() => ({}))) as { token?: string };
  return body.token ?? "offline";
}

export async function loginOnServer(email: string, code: string): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/api/auth/login`, {
    method: "POST",
    headers: apiHeaders(null, true),
    body: JSON.stringify({ email, code }),
  });
  const body = (await response.json()) as { token?: string; error?: string };
  if (!response.ok || !body.token) {
    throw new Error(
      body.error === "invalid_login"
        ? "メールアドレスまたはログインコードが違います。"
        : describeHttpError(response.status, body),
    );
  }
  return body.token;
}

export interface YouTubeImportResult {
  asset: TrackAsset;
  song?: { title?: string; artist?: string; youtubeUrl?: string; durationSec?: number };
}

export async function importYouTubeOnServer(songId: string, url: string, token: string | null): Promise<YouTubeImportResult> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/youtube`, {
    method: "POST",
    headers: apiHeaders(token, true),
    body: JSON.stringify({ url }),
  });
  const body = (await response.json()) as ErrorBody & Partial<YouTubeImportResult>;
  if (!response.ok || !body.asset?.id) {
    throw new Error(describeHttpError(response.status, body));
  }
  return { asset: body.asset, song: body.song };
}

/** Queues an analysis job. Network or JSON errors are thrown to the caller. */
export async function requestAnalysisOnServer(
  songId: string,
  token: string | null,
): Promise<{ ok: true; jobId: string } | { ok: false; error: string }> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/analysis`, {
    method: "POST",
    headers: apiHeaders(token, true),
    body: "{}",
  });
  const body = (await response.json()) as { job?: { id?: string } } & ErrorBody;
  if (response.ok && body.job?.id) return { ok: true, jobId: body.job.id };
  return { ok: false, error: describeHttpError(response.status, body) };
}
