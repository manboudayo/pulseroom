import type {
  FutureCodeEvent,
  LyricLine,
  RhythmAnalysis,
  Section,
  SongProject,
  StemAsset,
  StemPart,
  TrackAsset,
} from "../domain/music";

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8787";
export const AUTH_TOKEN_KEY = "pulseroom:auth-token";

export type ApiStatus = "offline" | "connected" | "auth-required";

// localUrl is a browser-only blob URL and must never be sent to the API.
function withoutLocalUrl<T extends { localUrl?: string }>(item: T): Omit<T, "localUrl"> {
  const { localUrl: _localUrl, ...rest } = item;
  return rest;
}

export function apiHeaders(token: string | null, json = false): Record<string, string> {
  return { ...(json ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

export type SongPayload = {
  title: string;
  artist: string;
  youtubeUrl: string;
  durationSec: number;
  lyricsText: string;
  sections: Section[];
  lyricLines: LyricLine[];
  futureCodes: FutureCodeEvent[];
  rhythm: RhythmAnalysis;
  confirmedStemParts: StemPart[];
  instrumentConfirmationStatus: "pending" | "confirmed";
  assets: Omit<TrackAsset, "localUrl">[];
  stems: Omit<StemAsset, "localUrl">[];
};

export function toSongPayload(project: SongProject): SongPayload {
  return {
    title: project.title,
    artist: project.artist,
    youtubeUrl: project.youtubeUrl,
    durationSec: project.durationSec,
    lyricsText: project.lyricsText,
    sections: project.sections,
    lyricLines: project.lyricLines,
    futureCodes: project.futureCodes,
    rhythm: project.rhythm,
    confirmedStemParts: project.confirmedStemParts ?? [],
    instrumentConfirmationStatus: project.instrumentConfirmationStatus ?? "pending",
    assets: project.assets.map(withoutLocalUrl),
    stems: project.stems.map(withoutLocalUrl),
  };
}

export async function fetchHealth(): Promise<{ auth?: string }> {
  const healthResponse = await fetch(`${API_BASE_URL}/api/health`);
  if (!healthResponse.ok) throw new Error("API unavailable");
  return healthResponse.json() as Promise<{ auth?: string }>;
}

export async function createSong(payload: SongPayload, token: string | null): Promise<string | null> {
  const createdResponse = await fetch(`${API_BASE_URL}/api/songs`, { method: "POST", headers: apiHeaders(token, true), body: JSON.stringify(payload) });
  if (!createdResponse.ok) throw new Error("API create failed");
  const created = await createdResponse.json() as { song?: { id?: string } };
  return created.song?.id ?? null;
}

export async function updateSong(songId: string, payload: SongPayload, token: string | null): Promise<void> {
  const patchResponse = await fetch(`${API_BASE_URL}/api/songs/${songId}`, { method: "PATCH", headers: apiHeaders(token, true), body: JSON.stringify(payload) });
  if (!patchResponse.ok) throw new Error("API sync failed");
}

export async function loginWithCode(email: string, code: string): Promise<string> {
  const response = await fetch(`${API_BASE_URL}/api/auth/login`, { method: "POST", headers: apiHeaders(null, true), body: JSON.stringify({ email, code }) });
  const body = await response.json() as { token?: string; error?: string };
  if (!response.ok || !body.token) throw new Error(body.error === "invalid_login" ? "メールアドレスまたはログインコードが違います。" : "ログインAPIに接続できません。");
  return body.token;
}

export async function requestAnalysisJob(
  songId: string,
  token: string | null,
  confirmedStemParts: StemPart[],
): Promise<{ id?: string; status?: string } | undefined> {
  const response = await fetch(`${API_BASE_URL}/api/songs/${songId}/analysis`, { method: "POST", headers: apiHeaders(token, true), body: JSON.stringify({ source: "full-mix-and-confirmed-stems", confirmedStemParts }) });
  if (!response.ok) throw new Error("analysis job request failed");
  const body = await response.json() as { job?: { id?: string; status?: string } };
  return body.job;
}
